/**
 * autopilot.worker.ts
 *
 * Weekly planner, plus the one-shots fired when a seller enables Autopilot and when a new
 * account's first data settles.
 *
 * Deliberately thin: it decides whether to run at all, then hands off to the service.
 * Everything worth testing lives either in the service or in the two pure helpers exported
 * below — processJob itself is untested here, matching the convention in
 * keyword-harvesting.worker.ts and rule-evaluation.worker.ts.
 *
 * On concurrency: no lock is taken. utils/worker-lock.util.ts exists but has zero call
 * sites anywhere in the backend; exclusivity in this codebase comes from `concurrency: 1`
 * plus deterministic jobIds, and a lone user of a dead utility would be a worse precedent
 * than following the established one.
 */

import { Worker } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import { redisConnection } from '../queues/redis.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { autopilotService } from '../services/autopilot.service.js';
import { daypartingAutopilotService } from '../services/dayparting-autopilot.service.js';
import { budgetPacerService } from '../services/budget-pacer.service.js';
import { autopilotApprovalService } from '../services/autopilot-approval.service.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { logger } from '../utils/logger.js';
import { subscriptionPauseGate } from '../services/subscription-pause-gate.service.js';
import { dataFetchGate } from '../services/data-fetch-gate.service.js';
import type { AutopilotJobData, AutopilotSettings } from '../types/autopilot.types.js';

const SECONDS_PER_DAY = 86_400;

/** The trailing window a plan is built from, ending yesterday. Pure, so it is testable. */
export function snapshotWindow(now: number, days = 30): { start: string; end: string } {
  const end = new Date((now - SECONDS_PER_DAY) * 1000);
  const start = new Date(end.getTime() - (days - 1) * SECONDS_PER_DAY * 1000);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return { start: fmt(start), end: fmt(end) };
}

/**
 * Whether this tick should do nothing.
 *
 * The schedule is registered for EVERY user, exactly as hourly day-parting is, rather than
 * being created and destroyed as sellers toggle the feature — that second code path would
 * be deleted by purgeStaleRepeatables on the next boot. This early return is what makes
 * the weekly sweep free for the large majority who never switch Autopilot on.
 */
export function shouldSkip(s: AutopilotSettings | null): { skip: boolean; reason: string } {
  if (!s) return { skip: true, reason: 'not configured' };
  if (s.mode === 'off') return { skip: true, reason: 'mode=off' };
  if (s.paused_at != null) return { skip: true, reason: `paused: ${s.paused_reason ?? 'no reason recorded'}` };
  return { skip: false, reason: '' };
}

async function runAutopilot(data: AutopilotJobData): Promise<void> {
  const { userId, dbName, marketplaceId, trigger } = data;

  // The monthly budget pacer rides the same queue. It runs even when Autopilot is off or
  // paused: that is exactly when it must hand budgets back.
  if (data.task === 'topup') {
    if (!(await appSettingsRepository.getAutopilotEnabled())) return;
    const outcome = await budgetPacerService.topUp(userId, dbName, marketplaceId);
    logger.info(`autopilot: budget top-up ${outcome} userId=${userId} mkt=${marketplaceId}`);
    return;
  }
  if (data.task === 'pace') {
    if (!(await appSettingsRepository.getAutopilotEnabled())) return;
    const outcome = await budgetPacerService.run(userId, dbName, marketplaceId);
    logger.info(`autopilot: budget pacer ${outcome} userId=${userId} mkt=${marketplaceId}`);
    // The same daily tick runs the spend safety check: starts, keeps or ends a raises stop or
    // a breaker pause (autopilotService.safetyCheck).
    const safety = await autopilotService.safetyCheck(userId, dbName, marketplaceId)
      .catch((err: Error) => { logger.warn(`autopilot: safety check failed userId=${userId} mkt=${marketplaceId}: ${err.message}`); return 'failed'; });
    if (safety !== 'none' && safety !== 'off') logger.info(`autopilot: safety check ${safety} userId=${userId} mkt=${marketplaceId}`);
    // And the one reminder email for a plan still waiting for the seller's OK (Ask me first). Not for
    // an account whose data fetch is cut off: its plan was made from numbers that stopped coming.
    const reminded = !(await dataFetchGate.shouldSkip(userId, 'autopilot-approval-reminder')) && await autopilotApprovalService.remindIfWaiting(userId, dbName, marketplaceId)
      .catch((err: Error) => { logger.warn(`autopilot: approval reminder failed userId=${userId} mkt=${marketplaceId}: ${err.message}`); return false; });
    if (reminded) logger.info(`autopilot: approval reminder sent userId=${userId} mkt=${marketplaceId}`);
    return;
  }

  // Checked here as well as inside generatePlan, and for a different reason: generatePlan
  // THROWS when the platform switch is off, which is right for a direct API call but wrong
  // for a scheduled sweep. Left to throw, every tenant who enabled Autopilot during beta
  // would produce a failed job every week, burn both retries, and bury real failures in
  // the admin queue dashboard. A disabled platform is an expected state, not an error.
  if (!(await appSettingsRepository.getAutopilotEnabled())) {
    logger.info(`autopilot: skipping userId=${userId} mkt=${marketplaceId}, disabled platform-wide`);
    return;
  }

  // Pilot allowlist. The schedule is registered for every user, so this is what keeps a
  // weekly tick from planning for an account nobody intended — including from a developer
  // machine, which points at the same database as production.
  // No live subscription past the no-card window: the reports stopped, so a plan would be
  // made from stale numbers and replace the strategies every week for nothing (account audit,
  // Nov 2026: weekly plans for three weeks after the data stopped). The pacer above still
  // runs, since that is how budgets are handed back.
  if (await dataFetchGate.shouldSkip(userId, 'autopilot-plan')) return;

  const settings = await autopilotRepository.getSettings(dbName, marketplaceId);
  const verdict = shouldSkip(settings);
  if (verdict.skip) {
    logger.info(`autopilot: skipping userId=${userId} mkt=${marketplaceId} - ${verdict.reason}`);
    return;
  }

  // Strategy plan and day-parting plan are independent: one failing must not cost the other
  // its weekly run. A strategy failure is still re-thrown afterwards so the job reports it.
  let strategyError: unknown = null;
  try {
    const result = await autopilotService.generatePlan(userId, dbName, marketplaceId, trigger, data.attempt ?? 0);
    logger.info(
      `autopilot: plan=${result.planId} status=${result.status} source=${result.source} ` +
      `rejections=${result.rejections.length} userId=${userId} mkt=${marketplaceId}`,
    );
  } catch (err) {
    strategyError = err;
  }

  if (settings!.dayparting_enabled && trigger === 'weekly') {
    try {
      const dp = await daypartingAutopilotService.generatePlan(userId, dbName, marketplaceId, 'weekly');
      logger.info(`autopilot: day-parting plan=${dp.planId ?? '-'} status=${dp.status} campaigns=${dp.campaigns} userId=${userId} mkt=${marketplaceId}`);
    } catch (err) {
      // "Not enough hourly data yet" is the normal state for the first two weeks.
      logger.info(`autopilot: day-parting plan skipped userId=${userId} mkt=${marketplaceId}: ${(err as Error).message}`);
    }
  }

  if (strategyError) throw strategyError;
}

let lastError = '';

const autopilotWorker = registerWorker(new Worker<AutopilotJobData>(
  QUEUE_NAMES.AUTOPILOT,
  async (job) => {
    if (await subscriptionPauseGate.shouldSkip(job.data.userId, 'autopilot')) return;
    await runAutopilot(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 1,
    autorun: false,
  },
));

autopilotWorker.on('completed', (job) => {
  logger.info(`autopilot completed jobId=${job.id} userId=${job.data.userId}`);
});

autopilotWorker.on('failed', (job, err) => {
  logger.error(`autopilot failed jobId=${job?.id} userId=${job?.data.userId}: ${err.message}`);
});

autopilotWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`autopilot worker error: ${text}`);
});

void autopilotWorker.run().catch((err) => {
  logger.error(`autopilot worker failed to start: ${String(err)}`);
});

export { autopilotWorker };
