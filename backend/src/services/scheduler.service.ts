import {
  tokenRefreshQueue,
  recommendationQueue,
  ruleEvaluationQueue,
  reportSyncQueue,
  campaignSyncQueue,
  targetingSyncQueue,
  bidSyncQueue,
  negativeSyncQueue,
  daypartingExecutionQueue,
  keywordHarvestingQueue,
  seederQueue,
  firstAnalysisEmailQueue,
  lifecycleEmailQueue,
  logRetentionQueue,
  autopilotQueue,
  salesSnapshotQueue,
  QUEUE_NAMES,
} from '../lib/queue.js';
import { emailSequenceQueue } from '../queues/email-sequence.queue.js';
import { userRepository } from '../repositories/user.repository.js';
import { eventSeederService } from './event-seeder.service.js';
import { salesSnapshotService } from './sales-snapshot.service.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { makeJobId, makeMarketplaceJobId } from '../utils/job-id.util.js';
import { logger } from '../utils/logger.js';
import { enabledLifecycleFlows } from '../config/lifecycle-flows.js';
import type { RowDataPacket } from 'mysql2/promise';
import type { RecommendationJobData } from '../types/advertising.types.js';
import type { JobsOptions, Queue } from 'bullmq';

async function getActiveMarketplaces(
  _userId: string,
  dbName: string,
): Promise<Array<{ marketplace_id: string }>> {
  const pool = getTenantPool(dbName);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT DISTINCT marketplace_id FROM user_credentials WHERE status = 1 AND marketplace_id IS NOT NULL`,
  ).catch(() => [[] as RowDataPacket[], null]);
  return (rows as RowDataPacket[]).map((r) => ({ marketplace_id: String(r['marketplace_id'] ?? '') }));
}

// Deterministic jitter: spreads jobs across [0,59] minutes based on userId+marketplaceId hash
export function jitterMinute(seed: string, offset = 0): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (Math.imul(31, h) + seed.charCodeAt(i)) | 0;
  return ((Math.abs(h) + offset) % 60);
}

/**
 * Day of the week (0 = Sunday … 6 = Saturday) for a weekly job, spread deterministically.
 *
 * Autopilot used to put EVERY account on Monday 07:xx, so the whole platform's planning ran
 * inside one hour: 103 accounts against a worker with concurrency 1 already overran that
 * window, and anything that makes a single plan slower multiplies across all of them at
 * once. Spreading over seven days divides that peak by seven for the cost of one hash.
 *
 * The salt matters. Reusing jitterMinute's hash directly would tie the day to the minute,
 * so every account landing on Tuesday would also cluster in the same few minutes. Salting
 * makes the two choices independent.
 *
 * Deterministic on purpose: the same account must land on the same day across restarts and
 * redeploys, or its schedule would move every time the scheduler ran and the churn guard
 * would see a different cadence each week.
 */
export function jitterDay(seed: string): number {
  let h = 0;
  const salted = `day:${seed}`;
  for (let i = 0; i < salted.length; i++) h = (Math.imul(131, h) + salted.charCodeAt(i)) | 0;
  return Math.abs(h) % 7;
}

// Phase 6 (scheduler staggering): "Group A" — targeting-sync (per-user, every 4h) and
// bid-sync (per-user × marketplace, daily 5 AM) share this per-user minute so their gap
// between ticks (targeting-sync's most recent tick → bid-sync's daily tick) never
// compresses, regardless of which minute a given user hashes to. Independent jitter on
// this pair could otherwise shrink that gap toward zero in the worst case for an unlucky
// tenant — sharing the seed makes the relative offset between the two queues identical to
// today's (unjittered) gap, for every tenant, by construction. Keyed by userId only,
// matching targeting-sync's own per-user (not per-marketplace) execution granularity.
export function targetingBidSyncMinute(userId: string): number {
  return jitterMinute(userId);
}

// Phase 6: "Group B" — campaign-sync (09:00), report-sync (11:00), rule-evaluation (12:00)
// share this per-user+marketplace minute so their documented freshness margins stay exactly
// as wide as today, just shifted together by the same per-tenant offset for every queue in
// the chain.
export function campaignReportRuleMinute(userId: string, marketplaceId: string): number {
  return jitterMinute(`${userId}:${marketplaceId}`);
}

// Phase 6: removes every existing repeatable ("Job Scheduler") entry for a queue before
// jobs with a changed `repeat.pattern` are (re-)added under the same jobId. Required
// whenever a pattern changes: BullMQ does not replace an existing repeatable just because
// a later `.add()` call under the same jobId carries a different pattern — the old cadence
// keeps firing indefinitely alongside the new one until purged (this is the exact issue
// the token-refresh purge in start() and scheduleEventSeeding's stale-purge step
// already exist to prevent — see their inline comments — generalized here so every jittered
// queue in this file gets the same protection).
// BullMQ identifies a scheduler by `key`, never by `id`: getJobSchedulers() builds its rows via
// transformSchedulerData(), which sets { key, name, next, ... } and no `id` field at all. The
// previous `stale.filter(j => j.id != null)` therefore discarded EVERY row, making all six purge
// call sites in this file silent no-ops — while still logging `stale.length` as if they had worked.
// Combined with date-stamped repeatable jobIds (see makeMarketplaceJobId use below), that let one
// extra scheduler per queue per user+marketplace pile up in Redis every calendar day: ~15.6k live
// schedulers, up to 40 duplicates of a single daily job, each firing independently. Count real
// removals (queue.removeJobScheduler resolves true only when it actually removed one) so a
// regression can never report success again.
async function purgeStaleRepeatables(queue: Queue<any>, label: string): Promise<void> {
  const stale = await queue.getJobSchedulers().catch(() => []);
  const results = await Promise.all(
    stale
      .filter((j) => j.key != null)
      .map((j) => queue.removeJobScheduler(j.key).catch(() => false)),
  );
  const removed = results.filter(Boolean).length;
  if (stale.length) {
    logger.info(`scheduler: removed ${removed}/${stale.length} stale ${label} repeat jobs`);
    if (removed < stale.length) {
      logger.warn(`scheduler: ${stale.length - removed} ${label} repeat jobs survived the purge`);
    }
  }
}

// ---------------------------------------------------------------------------
// Shared startup data — fetched ONCE per server start, reused by all
// scheduling functions below. This prevents N×5 tenant-DB connections
// during startup (5 parallel functions × N users each calling
// getActiveMarketplaces) that would exhaust MySQL max_connections.
// ---------------------------------------------------------------------------
type UserWithMarketplaces = {
  id: string;
  db_name: string;
  email: string;
  name: string;
  marketplaces: Array<{ marketplace_id: string }>;
};

async function fetchAllUsersWithMarketplaces(): Promise<UserWithMarketplaces[]> {
  const users = await userRepository.findActiveWithDb().catch(() => []);

  // One DB query per tenant — sequential to avoid burst-opening many connections
  // simultaneously.  This is startup work (runs once); a small sequential delay
  // is acceptable and keeps total open connections to ≤ N (one per tenant).
  const result: UserWithMarketplaces[] = [];
  for (const user of users) {
    const uid = String(user.id);
    const marketplaces = await getActiveMarketplaces(uid, user.db_name);
    result.push({ id: uid, db_name: user.db_name, email: user.email ?? '', name: user.name ?? '', marketplaces });
  }
  return result;
}

/**
 * The weekly Autopilot slot for one account, as a cron pattern.
 *
 * Monday 07:xx used to be the slot for everyone; now jittered over the week (see jitterDay).
 * After the 06:00 harvest and before the 09:00 campaign sync, so a plan is built against data
 * that has already settled.
 */
export function autopilotCronPattern(seed: string): string {
  return `${jitterMinute(seed)} 7 * * ${jitterDay(seed)}`;
}

/**
 * The daily budget-pacer slot: 08:xx UTC, after the overnight reports have landed so
 * "spent so far this month" includes yesterday.
 */
export function budgetPacerCronPattern(seed: string): string {
  return `${jitterMinute(seed)} 8 * * *`;
}

/** One job the scheduler adds for a tenant: exactly the arguments of `queue.add`. */
export type JobSpec = {
  queue: Queue<any>;
  name: string;
  data: object;
  opts: JobsOptions;
  /** Names the job in the failure log, e.g. `report-sync (SP)`. */
  label: string;
  /** Whose job it is, for the failure log: `userId=42` or `userId=42 marketplace=ATVPDKIKX0DER`. */
  owner: string;
};

/**
 * Which one-off jobs ride along with the repeatables:
 *  - `boot`: start()'s once-a-day `_init_` refreshes (jobId carries today's date, so a restart
 *    re-runs them at most once a day), so data is never stale after a cold start or Redis outage.
 *  - `onboard`: registerForUser()'s `_onboard_` jobs, so a tenant connected after boot sees its
 *    data without waiting for the first scheduled tick.
 */
export type JobSpecMode = 'boot' | 'onboard';

export type JobSpecUser = {
  id: string;
  dbName: string;
  /** Carried on the recommendation job: the worker sends no alert email without userEmail. */
  contact?: { email: string; name: string };
};

const REPORT_AD_TYPES = ['SP', 'SB', 'SD', 'ST'] as const;

/**
 * Every job one tenant gets, in the order registerForUser() adds them. THE one definition of
 * each per-user / per-marketplace job: start() (boot, every tenant) and registerForUser()
 * (a tenant connected after boot) both enqueue this list. They used to carry the specs twice,
 * and any drift between the two (jobId, name, pattern, data) left a tenant registered after
 * boot with a second scheduler in Redis (BullMQ keys a scheduler on name + jobId + pattern).
 *
 * A repeatable's jobId MUST be stable for the lifetime of the schedule. BullMQ derives the
 * scheduler key from md5(`${name}:${jobId}:${endDate}:${tz}:${pattern}`), so a jobId carrying
 * today's date (the old makeDailyJobId) minted a brand-new scheduler every calendar day while
 * the previous day's kept firing forever. Date-stamped ids belong only on the one-shot
 * `_init_` jobs, never on anything with `repeat`.
 *
 * Pure: no I/O. `today` only feeds the boot `_init_` jobIds.
 */
export function jobSpecsFor(
  user: JobSpecUser,
  marketplaces: ReadonlyArray<{ marketplace_id: string }>,
  mode: JobSpecMode,
  today: string = new Date().toISOString().slice(0, 10),
): JobSpec[] {
  const { id: userId, dbName, contact } = user;
  const boot = mode === 'boot';
  const userOwner = `userId=${userId}`;
  const specs: JobSpec[] = [];

  // Every 4 hours, per user (not per marketplace). Keeps all_targeting_list fresh after
  // ts_pipeline downloads new reports: data reaches sp_targeting_report within ~2 hours, so a
  // 4-hour cadence catches it promptly. Phase 6 Group A: shares targetingBidSyncMinute with
  // bid-sync so their gap (this tick → bid-sync's daily tick) stays as wide for every tenant.
  const targetingData = { userId, dbName };
  specs.push({
    queue: targetingSyncQueue, name: 'sync-targeting', data: targetingData, label: 'targeting-sync', owner: userOwner,
    opts: {
      jobId: makeJobId(QUEUE_NAMES.TARGETING_SYNC, userId, 'repeat'),
      repeat: { pattern: `${targetingBidSyncMinute(userId)} */4 * * *` },
    },
  });
  if (boot) {
    specs.push({
      queue: targetingSyncQueue, name: 'sync-targeting', data: targetingData, label: 'immediate targeting-sync', owner: userOwner,
      opts: { jobId: `${QUEUE_NAMES.TARGETING_SYNC}_init_${userId}_${today}` },
    });
  }

  for (const { marketplace_id } of marketplaces) {
    const owner = `userId=${userId} marketplace=${marketplace_id}`;
    const add = (spec: Omit<JobSpec, 'owner'>): void => { specs.push({ ...spec, owner }); };
    const base = { userId, dbName, marketplaceId: marketplace_id };
    const seed = `${userId}:${marketplace_id}`;
    // Leaf queues (no cross-queue dependency): the full 0-59 window, independent per tenant.
    const leafMinute = jitterMinute(seed);
    // Phase 6 Group B: one minute shared by campaign-sync (09:00), report-sync (11:00) and
    // rule-evaluation (12:00), so their freshness margins stay exactly as wide for every tenant.
    const groupBMinute = campaignReportRuleMinute(userId, marketplace_id);

    // Hourly LWA refresh; the Advertising-API one 30 minutes off the SP-API one so they never collide.
    add({
      queue: tokenRefreshQueue, name: 'refresh-sp-api', label: 'token-refresh SP-API',
      data: { ...base, credentialType: 'SP-API' as const },
      opts: {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.TOKEN_REFRESH, userId, marketplace_id, 'sp-api'),
        repeat: { pattern: `${jitterMinute(seed, 0)} * * * *` },
      },
    });
    add({
      queue: tokenRefreshQueue, name: 'refresh-ad-api', label: 'token-refresh AD-API',
      data: { ...base, credentialType: 'Advertising-API' as const },
      opts: {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.TOKEN_REFRESH, userId, marketplace_id, 'ad-api'),
        repeat: { pattern: `${jitterMinute(seed, 30)} * * * *` },
      },
    });

    // Daily at 04:xx (leaf queue).
    const recommendationData: RecommendationJobData = contact
      ? { ...base, userEmail: contact.email, userName: contact.name }
      : { ...base };
    add({
      queue: recommendationQueue, name: 'generate-recommendations', data: recommendationData, label: 'recommendation',
      opts: {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.RECOMMENDATION, userId, marketplace_id, 'daily'),
        repeat: { pattern: `${leafMinute} 4 * * *` },
      },
    });
    if (boot) {
      // So alerts are never stale after a cold start or Redis outage.
      add({
        queue: recommendationQueue, name: 'generate-recommendations', data: recommendationData, label: 'immediate recommendation',
        opts: { jobId: `${QUEUE_NAMES.RECOMMENDATION}_init_v9_${userId}_${marketplace_id}_${today}` },
      });
    }

    // Noon, AFTER campaign-sync (09:00) and report-sync (11:00) land, so budget/campaign-state
    // rules read fresh all_campaign_list instead of ~22h-stale data.
    add({
      queue: ruleEvaluationQueue, name: 'evaluate-rules', label: 'rule-evaluation',
      data: { ...base, mode: 'live' as const },
      opts: {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.RULE_EVALUATION, userId, marketplace_id, 'daily'),
        repeat: { pattern: `${groupBMinute} 12 * * *` },
      },
    });

    // Daily at 09:xx, plus a one-shot so all_campaign_list is fresh without waiting for it.
    add({
      queue: campaignSyncQueue, name: 'sync-campaigns', data: base, label: 'campaign-sync',
      opts: {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.CAMPAIGN_SYNC, userId, marketplace_id, 'daily'),
        repeat: { pattern: `${groupBMinute} 9 * * *` },
      },
    });
    add({
      queue: campaignSyncQueue, name: 'sync-campaigns', data: base, label: 'immediate campaign-sync',
      opts: {
        jobId: boot
          ? `${QUEUE_NAMES.CAMPAIGN_SYNC}_init_${userId}_${marketplace_id}_${today}`
          : `${QUEUE_NAMES.CAMPAIGN_SYNC}_onboard_${userId}_${marketplace_id}`,
      },
    });

    if (!boot) {
      // So a new tenant sees recommendation alerts without waiting until 04:00. Without the
      // contact fields, as it always has been: a one-shot sends no alert email.
      add({
        queue: recommendationQueue, name: 'generate-recommendations', data: base, label: 'immediate recommendation',
        opts: { jobId: `${QUEUE_NAMES.RECOMMENDATION}_onboard_${userId}_${marketplace_id}` },
      });
      // Immediate targeting list rebuild, and a follow-up 2 hours later: ts_pipeline needs
      // ~1-2 hours to request and download the reports into sp_targeting_report. Per
      // marketplace but with a per-user jobId, so BullMQ keeps one of each.
      add({
        queue: targetingSyncQueue, name: 'sync-targeting', data: targetingData, label: 'immediate targeting-sync',
        opts: { jobId: `${QUEUE_NAMES.TARGETING_SYNC}_onboard_${userId}` },
      });
      add({
        queue: targetingSyncQueue, name: 'sync-targeting', data: targetingData, label: 'follow-up targeting-sync',
        opts: { jobId: `${QUEUE_NAMES.TARGETING_SYNC}_onboard_followup_${userId}`, delay: 2 * 60 * 60 * 1000 },
      });
    }

    // report-sync normalises the report rows ts_pipeline has written: daily at 11:xx, two hours
    // after the pipeline starts. One job per ad type so each can fail and retry on its own.
    for (const adType of REPORT_AD_TYPES) {
      add({
        queue: reportSyncQueue, name: 'sync-report', label: `report-sync (${adType})`,
        // reportDate is resolved at job-execution time (yesterday's date)
        data: { ...base, adType, reportDate: '' },
        opts: {
          jobId: makeMarketplaceJobId(QUEUE_NAMES.REPORT_SYNC, userId, marketplace_id, adType),
          repeat: { pattern: `${groupBMinute} 11 * * *` },
        },
      });
    }

    // Daily at 05:xx, after targeting-sync, so real bids overwrite the 0s from Amazon reports.
    // Phase 6 Group A: the per-USER minute, shared with targeting-sync, for every marketplace.
    add({
      queue: bidSyncQueue, name: 'sync-bids', data: { ...base }, label: 'bid-sync',
      opts: {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.BID_SYNC, userId, marketplace_id, 'daily'),
        repeat: { pattern: `${targetingBidSyncMinute(userId)} 5 * * *` },
      },
    });
    if (!boot) {
      add({
        queue: bidSyncQueue, name: 'sync-bids', data: { ...base }, label: 'immediate bid-sync',
        opts: { jobId: `${QUEUE_NAMES.BID_SYNC}_onboard_${userId}_${marketplace_id}` },
      });
    }

    // Daily at 08:xx, an hour before campaign-sync, so the manage-negatives list's name joins
    // resolve against a list at most a day stale. The list is empty until this has run once
    // (negatives exist only on Amazon), hence the onboarding one-shot.
    add({
      queue: negativeSyncQueue, name: 'sync-negatives', data: { ...base }, label: 'negative-sync',
      opts: {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.NEGATIVE_SYNC, userId, marketplace_id, 'daily'),
        repeat: { pattern: `${leafMinute} 8 * * *` },
      },
    });
    if (!boot) {
      add({
        queue: negativeSyncQueue, name: 'sync-negatives', data: { ...base }, label: 'immediate negative-sync',
        opts: { jobId: `${QUEUE_NAMES.NEGATIVE_SYNC}_onboard_${userId}_${marketplace_id}` },
      });
    }

    // Daily at 06:xx, after the search-term reports land (pipeline finishes ~3-5 AM).
    // GATED FOR TESTING PHASE: scheduled harvest runs in dry_run (logs suggestions to the
    // Action Log, applies nothing) so deploying on the real DB never auto-changes accounts
    // unsupervised. Deliberate validation uses the manual "Run" button (live).
    add({
      queue: keywordHarvestingQueue, name: 'harvest-keywords', label: 'keyword-harvesting',
      data: { ...base, mode: 'dry_run' },
      opts: {
        jobId: `${QUEUE_NAMES.KEYWORD_HARVESTING}:${userId}:${marketplace_id}`,
        repeat: { pattern: `${leafMinute} 6 * * *` },
      },
    });

    // Once an hour at this tenant's minute: day-parting windows are hour-aligned.
    add({
      queue: daypartingExecutionQueue, name: 'execute-dayparting', data: { ...base }, label: 'dayparting',
      opts: {
        jobId: `${QUEUE_NAMES.DAYPARTING_EXECUTION}:${userId}:${marketplace_id}`,
        repeat: { pattern: `${leafMinute} * * * *` },
      },
    });

    // Autopilot weekly planner and daily monthly-budget pacer. Registered for EVERY tenant, not
    // only those who enabled Autopilot (the worker's shouldSkip() makes the tick free for
    // everyone else; the pacer is a no-op without a cap). No one-shot: enabling Autopilot
    // enqueues its own first plan, and one here would plan for an account that has not
    // configured the feature.
    const autopilotData = { ...base, trigger: 'weekly' as const };
    add({
      queue: autopilotQueue, name: 'weekly-plan', data: autopilotData, label: 'autopilot',
      opts: {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.AUTOPILOT, userId, marketplace_id, 'weekly'),
        repeat: { pattern: autopilotCronPattern(seed) },
      },
    });
    add({
      queue: autopilotQueue, name: 'budget-pace', data: { ...autopilotData, task: 'pace' as const }, label: 'budget pacer',
      opts: {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.AUTOPILOT, userId, marketplace_id, 'pace'),
        repeat: { pattern: budgetPacerCronPattern(seed) },
      },
    });
  }

  // Weekly performance email, every Monday at 08:xx (leaf queue, per user only).
  specs.push({
    queue: emailSequenceQueue, name: 'weekly-performance', label: 'weekly-email', owner: userOwner,
    data: { type: 'weekly-performance', userId, email: '', name: '', dbName },
    opts: { jobId: `email-weekly-${userId}`, repeat: { pattern: `${jitterMinute(userId)} 8 * * 1` } },
  });

  return specs;
}

/** Adds one job. Never rejects: a failure is logged with the job and its tenant, and the rest go on. */
async function addJob(spec: JobSpec): Promise<void> {
  try {
    await spec.queue.add(spec.name, spec.data, spec.opts);
  } catch (err) {
    logger.warn(
      `scheduler: failed to add ${spec.label} job for ${spec.owner}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** Adds the specs of one queue, one after another, in list order. */
async function addQueueJobs(specs: JobSpec[], queue: Queue<any>): Promise<void> {
  for (const spec of specs) {
    if (spec.queue === queue) await addJob(spec);
  }
}

/**
 * The per-user queues start() schedules, each with the label of the stale-repeatable purge it
 * runs first. Rule evaluation is not here: start() purges it once before the fan-out, and the
 * hourly self-heal re-adds its jobs WITHOUT purging (a purge from the boot snapshot would delete
 * the schedulers of every tenant registered after boot).
 */
// A function, not a module-level array: reading the queue exports at import time breaks every
// test that imports this module (transitively) with a partial mock of lib/queue.js.
function purgedPerUserQueues(): ReadonlyArray<[Queue<any>, string]> {
  return [
    [tokenRefreshQueue,        'token-refresh'],
    [recommendationQueue,      'recommendation-generation'],
    [campaignSyncQueue,        'campaign-sync'],
    [reportSyncQueue,          'report-sync'],
    [targetingSyncQueue,       'targeting-sync'],
    [bidSyncQueue,             'bid-sync'],
    [negativeSyncQueue,        'negative-sync'],
    [daypartingExecutionQueue, 'dayparting-execution'],
    [keywordHarvestingQueue,   'keyword-harvesting'],
    [autopilotQueue,           'autopilot'],
    // Purges EVERY repeatable on the email-sequence queue, so the team emails on that queue
    // are registered strictly after this (see start()).
    [emailSequenceQueue,       'weekly-performance-email'],
  ];
}

/** Purge a queue's stale repeatables, then add its jobs. */
async function purgeAndAdd(queue: Queue<any>, label: string, specs: JobSpec[]): Promise<void> {
  await purgeStaleRepeatables(queue, label);
  await addQueueJobs(specs, queue);
}


/**
 * Register the recurring job that seeds `system_event_processes` rows from each
 * user's `user_data_scheduler` config.
 *
 * HOURLY, not once a day at 01:00 UTC. A single UTC run cannot suit every
 * marketplace: 01:00 UTC is 18:00 Pacific, so a US profile's "yesterday" was
 * fetched six hours before it ended and the dashboard's latest day read short
 * for a whole day. The seeder now picks each profile's day by its own clock
 * (seedClock in event-seeder.service.ts) and is idempotent within a seeding
 * day, so running it every hour simply lets each marketplace's new day be
 * seeded soon after it settles. Override with EVENT_SEEDER_CRON.
 *
 * Stale repeat entries are purged first so an old schedule never fires
 * alongside the new one after a server restart.
 */
async function scheduleEventSeeding(): Promise<void> {
  await purgeStaleRepeatables(seederQueue, 'event-seeder');

  await seederQueue
    .add(
      'seed-events',
      {},
      {
        jobId:  'daily-event-seeder',
        repeat: { pattern: process.env['EVENT_SEEDER_CRON'] || '5 * * * *' }, // hourly at :05
      },
    )
    .catch((err: Error) =>
      logger.warn(`scheduler: failed to register event-seeder job: ${err.message}`),
    );
}

/**
 * Register the recurring "first analysis ready" email check. Every 15 minutes it
 * sweeps users who haven't been emailed yet and, once their first fetch has settled,
 * sends the ready (or reconnect) email exactly once. Stale repeat entries are purged
 * first so a changed cadence never double-fires after a restart.
 */
async function scheduleFirstAnalysisEmailCheck(): Promise<void> {
  await purgeStaleRepeatables(firstAnalysisEmailQueue, 'first-analysis-email');

  await firstAnalysisEmailQueue
    .add(
      'first-analysis-check',
      {},
      {
        jobId:  'first-analysis-email-check',
        repeat: { pattern: '*/15 * * * *' }, // every 15 minutes
      },
    )
    .catch((err: Error) =>
      logger.warn(`scheduler: failed to register first-analysis-email job: ${err.message}`),
    );
}

/**
 * Register the lifecycle email sweep (config/lifecycle-flows.ts), every 15 minutes.
 * Only while at least one flow is on (all are, unless LIFECYCLE_FLOWS says otherwise). The purge runs
 * either way, so switching every flow off and restarting also stops the sweep.
 */
async function scheduleLifecycleEmailSweep(): Promise<void> {
  await purgeStaleRepeatables(lifecycleEmailQueue, 'lifecycle-email');
  if (!enabledLifecycleFlows().size) return;

  await lifecycleEmailQueue
    .add(
      'sweep',
      {},
      {
        jobId:  'lifecycle-email-sweep',
        repeat: { pattern: '*/15 * * * *' },
      },
    )
    .catch((err: Error) =>
      logger.warn(`scheduler: failed to register lifecycle-email sweep: ${err.message}`),
    );
}

/**
 * Register the nightly rule-log trim.
 *
 * 03:30 UTC: after the daily rule sweeps have finished writing and well before the
 * working day, since this deletes from a table those sweeps write to.
 */
async function scheduleLogRetention(): Promise<void> {
  await purgeStaleRepeatables(logRetentionQueue, 'log-retention');

  await logRetentionQueue
    .add(
      'purge-old-rule-logs',
      {},
      {
        jobId:  'daily-log-retention',
        repeat: { pattern: '30 3 * * *' },
      },
    )
    .catch((err: Error) =>
      logger.warn(`scheduler: failed to register log-retention job: ${err.message}`),
    );
}

/**
 * Register the admin list's Sales (30d) / Products refresh: every 6 hours by default
 * (SALES_SNAPSHOT_CRON), well inside the once-a-day cadence the order and product
 * reports themselves arrive at.
 *
 * Also sweeps once right away when no account has a snapshot yet — the first deploy —
 * so the column fills in minutes rather than at the next scheduled run.
 */
async function scheduleSalesSnapshot(): Promise<void> {
  await purgeStaleRepeatables(salesSnapshotQueue, 'sales-snapshot');

  const pattern = process.env['SALES_SNAPSHOT_CRON'] ?? '20 */6 * * *';
  await salesSnapshotQueue
    .add('refresh', {}, { jobId: 'sales-snapshot', repeat: { pattern } })
    .catch((err: Error) =>
      logger.warn(`scheduler: failed to register sales-snapshot job: ${err.message}`),
    );

  // The Manage Users Autopilot flag, filled for every account at boot (see syncAutopilotFlags).
  void salesSnapshotService.syncAutopilotFlags()
    .catch((err: Error) => logger.warn(`scheduler: autopilot flag sync failed: ${err.message}`));

  const seeded = await salesSnapshotService.hasAnySnapshot().catch(() => true);
  if (!seeded) {
    await salesSnapshotQueue
      .add('initial-refresh', {}, { jobId: `sales-snapshot-initial-${Date.now()}` })
      .catch((err: Error) =>
        logger.warn(`scheduler: failed to enqueue initial sales-snapshot: ${err.message}`),
      );
  }
}

/**
 * Register the end-of-day team digest: one email listing every recent signup
 * that has not connected Amazon and every one with no card on file.
 *
 * 23:59 Asia/Kolkata by default — the end of the working day for the team that
 * calls these accounts. Override with OPS_DIGEST_CRON / OPS_DIGEST_TZ.
 *
 * No purge of its own: start() already purges every repeatable on
 * the email-sequence queue, and this runs strictly after that (see start()), so
 * a changed pattern cannot leave the old cadence firing alongside the new one.
 */
/**
 * The daily AI health alert to the team (problems only, plus one line when all is well).
 * 09:30 IST by default, after the 08:xx UTC pacer and with the day's reports in; override
 * with AI_HEALTH_CRON / AI_HEALTH_TZ. Registered after the weekly purge, like the digest.
 */
async function scheduleAiHealthAlert(): Promise<void> {
  const pattern = process.env['AI_HEALTH_CRON'] ?? '30 9 * * *';
  const tz      = process.env['AI_HEALTH_TZ']   ?? 'Asia/Kolkata';
  await emailSequenceQueue
    .add(
      'ai-health-alert',
      { type: 'ai-health-alert', userId: '0', email: '', name: '' },
      { jobId: 'ai-health-alert', repeat: { pattern, tz } },
    )
    .then(() => logger.info(`scheduler: AI health alert registered (${pattern} ${tz})`))
    .catch((err: Error) => logger.warn(`scheduler: failed to register AI health alert: ${err.message}`));
}

/**
 * The weekly AI progress report to the team (PDF of the last 7 days). Monday 10:00 IST by
 * default; override with AI_PROGRESS_CRON / AI_PROGRESS_TZ. Fixed jobId (no date): a
 * repeatable's id must stay the same across restarts. Registered after the weekly purge.
 */
export async function scheduleAiWeeklyProgress(): Promise<void> {
  const pattern = process.env['AI_PROGRESS_CRON'] ?? '0 10 * * 1';
  const tz      = process.env['AI_PROGRESS_TZ']   ?? 'Asia/Kolkata';
  await emailSequenceQueue
    .add(
      'ai-weekly-progress',
      { type: 'ai-weekly-progress', userId: '0', email: '', name: '' },
      { jobId: 'ai-weekly-progress', repeat: { pattern, tz } },
    )
    .then(() => logger.info(`scheduler: AI weekly progress report registered (${pattern} ${tz})`))
    .catch((err: Error) => logger.warn(`scheduler: failed to register AI weekly progress report: ${err.message}`));
}

async function scheduleOpsDigest(): Promise<void> {
  const pattern = process.env['OPS_DIGEST_CRON'] ?? '59 23 * * *';
  const tz      = process.env['OPS_DIGEST_TZ']   ?? 'Asia/Kolkata';

  await emailSequenceQueue
    .add(
      'ops-daily-digest',
      { type: 'ops-daily-digest', userId: '0', email: '', name: '' },
      { jobId: 'ops-daily-digest', repeat: { pattern, tz } },
    )
    .then(() => logger.info(`scheduler: ops digest registered (${pattern} ${tz})`))
    .catch((err: Error) =>
      logger.warn(`scheduler: failed to register ops-digest job: ${err.message}`),
    );
}

// Reconciliation: surface tenants that are active but got NO rule-eval job while having
// ACTIVE advertising rules — otherwise their automation silently never runs. The common cause
// is an inactive/disconnected advertising credential (getActiveMarketplaces returns nothing)
// or the tenant being filtered out by migration_status. We only pay a DB round-trip for the
// anomaly (tenants with zero scheduled marketplaces), so this is cheap.
async function reconcileRuleScheduling(users: UserWithMarketplaces[]): Promise<void> {
  for (const user of users) {
    if (user.marketplaces.length > 0) continue; // scheduled normally
    try {
      const pool = getTenantPool(user.db_name);
      const [rows] = await pool.query<RowDataPacket[]>(
        // Exclude marketplace_id='ALL' rows — those are agency broadcast templates,
        // not real rules tied to a specific marketplace credential.
        `SELECT COUNT(*) AS c FROM master_rule_data
         WHERE rule_status = 'ACTIVE' AND deleted_at IS NULL AND marketplace_id != 'ALL'`,
      ).catch(() => [[{ c: 0 }] as unknown as RowDataPacket[], null]);
      const n = Number((rows as RowDataPacket[])[0]?.['c'] ?? 0);
      if (n > 0) {
        logger.error(
          `scheduler: tenant ${user.email} (db=${user.db_name}) has ${n} ACTIVE advertising rule(s) but NO ` +
          `active advertising marketplace, rule-eval will NOT run for it. Check user_credentials.status.`,
        );
      }
    } catch (e) {
      logger.warn(`scheduler: reconcile check failed for ${user.email}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

// Detects scheduler bloat in production. Duplicate repeatables accumulated silently for weeks
// because nothing ever compared what is in Redis against what the tenant set implies; by the time
// it surfaced it was 40 copies of a daily job and a client inbox full of digests. Each queue's
// scheduler count is a known function of the tenant snapshot, so an excess is unambiguous.
// Purely observational — never throws, never mutates.
async function warnOnSchedulerBloat(users: UserWithMarketplaces[]): Promise<void> {
  const pairs = users.reduce((n, u) => n + u.marketplaces.length, 0);
  const expected: Array<[Queue<any>, string, number]> = [
    [recommendationQueue,   QUEUE_NAMES.RECOMMENDATION,  pairs],
    [ruleEvaluationQueue,   QUEUE_NAMES.RULE_EVALUATION, pairs],
    [campaignSyncQueue,     QUEUE_NAMES.CAMPAIGN_SYNC,   pairs],
    [reportSyncQueue,       QUEUE_NAMES.REPORT_SYNC,     pairs * 4],  // one per ad type
    [bidSyncQueue,          QUEUE_NAMES.BID_SYNC,        pairs],
    [negativeSyncQueue,     QUEUE_NAMES.NEGATIVE_SYNC,   pairs],
    [tokenRefreshQueue,     QUEUE_NAMES.TOKEN_REFRESH,   pairs * 2],  // SP-API + Advertising-API
    [targetingSyncQueue,    QUEUE_NAMES.TARGETING_SYNC,  users.length], // per-user, not per-marketplace
    [autopilotQueue,        QUEUE_NAMES.AUTOPILOT,       pairs],
  ];

  for (const [queue, label, want] of expected) {
    const actual = await queue.getJobSchedulersCount().catch(() => -1);
    if (actual < 0) continue;
    if (actual > want) {
      logger.error(
        `scheduler: ${label} has ${actual} schedulers but only ${want} are expected ` +
        `(${actual - want} excess), duplicate repeatables are accumulating. Check that jobIds are ` +
        `stable and that purgeStaleRepeatables is actually removing entries.`,
      );
    } else {
      logger.info(`scheduler: ${label} scheduler count ok (${actual}/${want})`);
    }
  }
}

export const schedulerService = {
  async start(): Promise<void> {
    logger.info('scheduler: initialising recurring jobs...');

    // Fetch every user's marketplaces ONCE — sequentially, one tenant-DB
    // connection at a time — then reuse the result for every queue below.
    // Previously each scheduling function queried every tenant DB
    // independently, opening up to 5×N connections simultaneously and
    // exhausting MySQL max_connections before the first token-refresh fired.
    const users = await fetchAllUsersWithMarketplaces();

    // Abort before any purge if the tenant snapshot came back empty. fetchAllUsersWithMarketplaces
    // swallows DB errors (findActiveWithDb().catch(() => [])), so a transient main-DB failure at
    // boot yields an empty list. That was harmless only while the purges below were silently
    // no-ops; now that they actually remove schedulers, purging on an empty snapshot would wipe
    // every tenant's recurring jobs and re-add nothing, stopping all automation until the next
    // successful restart. Bailing out leaves the existing schedulers untouched and running.
    if (!users.length) {
      logger.error(
        'scheduler: tenant snapshot is empty, skipping all scheduling and purges to avoid ' +
        'destroying existing schedules. Check main-DB connectivity, then restart.',
      );
      return;
    }

    const specs = users.flatMap((user) => jobSpecsFor(
      { id: user.id, dbName: user.db_name, contact: { email: user.email, name: user.name } },
      user.marketplaces,
      'boot',
    ));

    // One-time migration purge for rule-evaluation: run exactly once here, before the fan-out,
    // using this fresh/complete snapshot — so any pre-existing repeatable whose pattern format
    // changed (e.g. the Phase 6 jitter change) gets correctly rebuilt below. Its jobs are
    // otherwise added without a purge (see purgedPerUserQueues) so the hourly self-heal call
    // can never delete a scheduler created by registerForUser() after this boot.
    await purgeStaleRepeatables(ruleEvaluationQueue, 'rule-evaluation');

    await Promise.allSettled([
      addQueueJobs(specs, ruleEvaluationQueue),
      ...purgedPerUserQueues().map(([queue, label]) => purgeAndAdd(queue, label, specs)),
      scheduleEventSeeding(),
      scheduleFirstAnalysisEmailCheck(),
      scheduleLifecycleEmailSweep(),
      scheduleLogRetention(),
      scheduleSalesSnapshot(),
    ]);

    // Sequential, after the fan-out: the email-sequence purge above removes every
    // repeatable on that queue, so registering the digest concurrently would race
    // that purge and lose it until the next restart.
    await scheduleOpsDigest();
    await scheduleAiHealthAlert();
    await scheduleAiWeeklyProgress();

    logger.info('scheduler: all recurring jobs registered');

    // C6: flag any active tenant that has rules but received no rule-eval job.
    await reconcileRuleScheduling(users).catch((e) =>
      logger.warn(`scheduler: reconciliation pass failed: ${e instanceof Error ? e.message : String(e)}`));

    // Surface duplicate-repeatable accumulation immediately instead of weeks later via user reports.
    await warnOnSchedulerBloat(users).catch((e) =>
      logger.warn(`scheduler: bloat check failed: ${e instanceof Error ? e.message : String(e)}`));

    // C7: self-heal — periodically re-ensure rule-eval repeatables exist. A transient Redis
    // failure during boot can drop a marketplace's repeatable until the next full restart;
    // re-adding is idempotent (BullMQ dedupes by jobId), so this is a cheap safety net.
    // Uses the boot-time snapshot (newly onboarded users are covered by registerForUser).
    // Add-only, never a purge: see purgedPerUserQueues.
    setInterval(() => {
      void addQueueJobs(specs, ruleEvaluationQueue)
        .then(() => logger.info('scheduler: rule-eval repeatables re-ensured (self-heal tick)'))
        .catch((e) => logger.warn(`scheduler: self-heal tick failed: ${e instanceof Error ? e.message : String(e)}`));
    }, 60 * 60 * 1000).unref();
  },

  /** Re-register jobs for a single user (called after user onboarding). */
  async registerForUser(userId: string, dbName: string): Promise<void> {
    const marketplaces = await getActiveMarketplaces(userId, dbName);

    // The recommendation worker sends its alert email only when the job carries userEmail,
    // so load it here exactly as start() does. A failed lookup must not stop the
    // registration: the job is then added without the email fields, as before.
    let contact: { email: string; name: string } | undefined;
    try {
      const user = await userRepository.findById(userId);
      if (user) contact = { email: user.email ?? '', name: user.name ?? '' };
      else logger.warn(`scheduler: user ${userId} not found, recommendation job added without email`);
    } catch (err) {
      logger.warn(
        `scheduler: user lookup failed for userId=${userId}, recommendation job added without email: ` +
        `${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // The same repeatables start() creates (one definition, jobSpecsFor), plus the onboarding
    // one-shots. All added together; addJob logs each failure and never rejects.
    const specs = jobSpecsFor({ id: userId, dbName, contact }, marketplaces, 'onboard');
    await Promise.all(specs.map(addJob));
    logger.debug(
      `scheduler: registered ${specs.length} jobs for userId=${userId} (${marketplaces.length} marketplace(s))`,
    );

    // Seed initial system_event_processes rows immediately so the first report
    // fetch does not wait for the next hourly seeder tick.
    // Non-fatal — the hourly job is the safety net.
    await eventSeederService.seedForUser(userId, dbName).catch((err: Error) =>
      logger.warn(`scheduler: seedForUser failed for userId=${userId}: ${err.message}`),
    );
  },
};
