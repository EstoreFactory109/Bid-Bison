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
import type { Queue } from 'bullmq';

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
// scheduleTokenRefreshForAll's stale-purge step and scheduleEventSeeding's stale-purge step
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

async function scheduleTokenRefreshForAll(
  users: UserWithMarketplaces[],
): Promise<void> {
  // Purge every repeat entry that already exists in Redis for this queue.
  // Without this, old hourly entries (added before the jitter change) keep firing
  // indefinitely alongside the new ones, causing burst errors on every server restart.
  await purgeStaleRepeatables(tokenRefreshQueue, 'token-refresh');

  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
      const baseData = { userId: user.id, dbName: user.db_name, marketplaceId: marketplace_id };
      const seed = `${user.id}:${marketplace_id}`;
      const spMinute  = jitterMinute(seed, 0);
      const adMinute  = jitterMinute(seed, 30);  // offset so SP and AD don't collide

      await tokenRefreshQueue.add(
        'refresh-sp-api',
        { ...baseData, credentialType: 'SP-API' as const },
        {
          jobId: makeMarketplaceJobId(QUEUE_NAMES.TOKEN_REFRESH, user.id, marketplace_id, 'sp-api'),
          repeat: { pattern: `${spMinute} * * * *` },
        },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add token-refresh SP-API job: ${err.message}`));

      await tokenRefreshQueue.add(
        'refresh-ad-api',
        { ...baseData, credentialType: 'Advertising-API' as const },
        {
          jobId: makeMarketplaceJobId(QUEUE_NAMES.TOKEN_REFRESH, user.id, marketplace_id, 'ad-api'),
          repeat: { pattern: `${adMinute} * * * *` },
        },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add token-refresh AD-API job: ${err.message}`));
    }
  }
}

/**
 * The daily recommendation repeatable for one user+marketplace. ONE definition, used by both
 * start() and registerForUser(): the job data must carry userEmail/userName (the worker sends
 * no alert email without them), and the jobId/pattern must be identical in both places or a
 * tenant registered after boot would get a second scheduler.
 */
function recommendationJobData(
  userId: string,
  dbName: string,
  marketplaceId: string,
  contact?: { email: string; name: string },
): RecommendationJobData {
  return contact
    ? { userId, dbName, marketplaceId, userEmail: contact.email, userName: contact.name }
    : { userId, dbName, marketplaceId };
}

function addRecommendationRepeat(data: RecommendationJobData): Promise<unknown> {
  // Phase 6: leaf queue, no cross-queue dependency — full 0-59 window, independent per tenant.
  const minute = jitterMinute(`${data.userId}:${data.marketplaceId}`);
  return recommendationQueue.add(
    'generate-recommendations',
    data,
    {
      // A repeatable's jobId MUST be stable for the lifetime of the schedule. BullMQ derives
      // the scheduler key from md5(`${name}:${jobId}:${endDate}:${tz}:${pattern}`), so a jobId
      // carrying today's date (the old makeDailyJobId) minted a brand-new scheduler every
      // calendar day while the previous day's kept firing forever — 26 concurrent copies of
      // this job per user+marketplace in production, each sending its own alert digest on the
      // Mon/Thu gate in recommendation.worker.ts. Date-stamped ids belong only on the
      // one-shot `_init_`/`_onboard_` jobs, never on anything with `repeat`.
      jobId: makeMarketplaceJobId(QUEUE_NAMES.RECOMMENDATION, data.userId, data.marketplaceId, 'daily'),
      repeat: { pattern: `${minute} 4 * * *` }, // daily at 4 AM, jittered per user+marketplace
    },
  );
}

async function scheduleRecommendationGeneration(
  users: UserWithMarketplaces[],
): Promise<void> {
  await purgeStaleRepeatables(recommendationQueue, 'recommendation-generation');

  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
      const jobData = recommendationJobData(
        user.id, user.db_name, marketplace_id, { email: user.email, name: user.name },
      );

      await addRecommendationRepeat(jobData)
        .catch((err: Error) => logger.warn(`scheduler: failed to add recommendation job: ${err.message}`));

      // Immediate one-shot on every startup so alerts are never stale after a cold
      // start or Redis outage. jobId includes date to allow one re-run per day.
      const today = new Date().toISOString().slice(0, 10);
      await recommendationQueue.add(
        'generate-recommendations',
        jobData,
        {
          jobId: `${QUEUE_NAMES.RECOMMENDATION}_init_v9_${user.id}_${marketplace_id}_${today}`,
        },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add immediate recommendation job: ${err.message}`));
    }
  }
}

// NOTE: intentionally add-only — this function is called both once at boot (with a fresh
// tenant snapshot) and every hour by the self-heal interval in schedulerService.start()
// (with that same snapshot, now stale). It must never purge: purging here would delete
// schedulers for any tenant who ran registerForUser() after boot (new signup, admin/agency-
// created client, credential reconnect) since they aren't in the stale snapshot and would
// never be re-added. The one-time pattern-migration purge this queue needs on a jitter/pattern
// change lives in schedulerService.start(), run once, before this function is ever called.
async function scheduleRuleEvaluation(
  users: UserWithMarketplaces[],
): Promise<void> {
  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
      // Phase 6 Group B: shares campaignReportRuleMinute with campaign-sync/report-sync so
      // this stays exactly 3 hours after campaign-sync for every tenant, regardless of jitter.
      const minute = campaignReportRuleMinute(user.id, marketplace_id);
      await ruleEvaluationQueue.add(
        'evaluate-rules',
        {
          userId: user.id,
          dbName: user.db_name,
          marketplaceId: marketplace_id,
          mode: 'live' as const,
        },
        {
          jobId: makeMarketplaceJobId(QUEUE_NAMES.RULE_EVALUATION, user.id, marketplace_id, 'daily'),
          // Noon, AFTER campaign-sync (09:00) and report-sync (11:00) land, so budget/
          // campaign-state rules read fresh all_campaign_list instead of ~22h-stale data.
          repeat: { pattern: `${minute} 12 * * *` },
        },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add rule-evaluation job: ${err.message}`));
    }
  }
}

async function scheduleCampaignSync(
  users: UserWithMarketplaces[],
): Promise<void> {
  await purgeStaleRepeatables(campaignSyncQueue, 'campaign-sync');

  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
      const jobData = { userId: user.id, dbName: user.db_name, marketplaceId: marketplace_id };
      // Phase 6 Group B: shared minute with report-sync/rule-evaluation — see campaignReportRuleMinute.
      const minute = campaignReportRuleMinute(user.id, marketplace_id);

      // Daily cron at 9 AM, jittered per user+marketplace
      await campaignSyncQueue.add('sync-campaigns', jobData, {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.CAMPAIGN_SYNC, user.id, marketplace_id, 'daily'),
        repeat: { pattern: `${minute} 9 * * *` },
      }).catch((err: Error) => logger.warn(`scheduler: failed to add campaign-sync job: ${err.message}`));

      // Immediate one-shot on every startup so all_campaign_list is never stale
      // after a cold start or Redis outage. jobId includes date to allow one re-run per day.
      const today = new Date().toISOString().slice(0, 10);
      await campaignSyncQueue.add('sync-campaigns', jobData, {
        jobId: `${QUEUE_NAMES.CAMPAIGN_SYNC}_init_${user.id}_${marketplace_id}_${today}`,
      }).catch((err: Error) => logger.warn(`scheduler: failed to add immediate campaign-sync job: ${err.message}`));
    }
  }
}

/**
 * Wire the previously-dormant report-sync worker by enqueuing daily jobs for
 * every active user × marketplace × ad-type combination.
 *
 * The worker (`report-sync.worker.ts`) reads raw SP/SB/SD report rows already
 * written to the tenant DB by the Python Lambda, normalises them, and marks
 * the associated `system_event_processes` row as DONE.  Running this at 11 AM
 * gives the Python Lambda pipeline (which starts at 9 AM) two hours to land
 * data before the Node normalisation pass runs.
 *
 * Jobs are idempotent — BullMQ deduplicates by `jobId` so re-registering on
 * server restart never double-queues.
 */
async function scheduleReportSync(
  users: UserWithMarketplaces[],
): Promise<void> {
  await purgeStaleRepeatables(reportSyncQueue, 'report-sync');

  const adTypes = ['SP', 'SB', 'SD', 'ST'] as const;

  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
      // Phase 6 Group B: same minute reused across all 4 ad-types for this user+marketplace,
      // and shared with campaign-sync/rule-evaluation — see campaignReportRuleMinute.
      const minute = campaignReportRuleMinute(user.id, marketplace_id);
      for (const adType of adTypes) {
        await reportSyncQueue.add(
          'sync-report',
          {
            userId:        user.id,
            dbName:        user.db_name,
            marketplaceId: marketplace_id,
            adType,
            // reportDate is resolved at job-execution time (yesterday's date)
            reportDate:    '',
          },
          {
            jobId: makeMarketplaceJobId(QUEUE_NAMES.REPORT_SYNC, user.id, marketplace_id, adType),
            repeat: { pattern: `${minute} 11 * * *` }, // daily at 11 AM, after Lambda pipeline
          },
        ).catch((err: Error) =>
          logger.warn(`scheduler: failed to add report-sync job (${adType}): ${err.message}`),
        );
      }
    }
  }
}

async function scheduleKeywordHarvesting(
  users: UserWithMarketplaces[],
): Promise<void> {
  await purgeStaleRepeatables(keywordHarvestingQueue, 'keyword-harvesting');

  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
      // GATED FOR TESTING PHASE: scheduled harvest runs in dry_run (logs suggestions to the
      // Action Log, applies nothing) so deploying on the real DB never auto-changes accounts
      // unsupervised. Deliberate validation uses the manual "Run" button (live). Flip back to
      // 'live' for production launch once validated. See also the onboarding enqueue below.
      const jobData = { userId: user.id, dbName: user.db_name, marketplaceId: marketplace_id, mode: 'dry_run' };
      // Phase 6: leaf queue, no cross-queue dependency — full 0-59 window, independent per tenant.
      const minute = jitterMinute(`${user.id}:${marketplace_id}`);

      // 06:00 AM daily, jittered — after fresh search-term report data lands (pipeline finishes ~3-5 AM)
      await keywordHarvestingQueue.add('harvest-keywords', jobData, {
        jobId: `${QUEUE_NAMES.KEYWORD_HARVESTING}:${user.id}:${marketplace_id}`,
        repeat: { pattern: `${minute} 6 * * *` },
      }).catch((err: Error) => logger.warn(`scheduler: failed to add keyword-harvesting job: ${err.message}`));
    }
  }
}

async function scheduleDayparting(
  users: UserWithMarketplaces[],
): Promise<void> {
  await purgeStaleRepeatables(daypartingExecutionQueue, 'dayparting-execution');

  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
      const jobData = { userId: user.id, dbName: user.db_name, marketplaceId: marketplace_id };
      // Phase 6: leaf queue, no cross-queue dependency — full 0-59 window, independent per
      // tenant. Still fires once per hour for every tenant, just not all at minute 0.
      const minute = jitterMinute(`${user.id}:${marketplace_id}`);

      // Once per hour, at this tenant's jittered minute — day-parting windows are hour-aligned
      await daypartingExecutionQueue.add('execute-dayparting', jobData, {
        jobId: `${QUEUE_NAMES.DAYPARTING_EXECUTION}:${user.id}:${marketplace_id}`,
        repeat: { pattern: `${minute} * * * *` },
      }).catch((err: Error) => logger.warn(`scheduler: failed to add dayparting job: ${err.message}`));
    }
  }
}

/**
 * The 4-hourly targeting-sync repeatable for one user (per user, not per marketplace).
 * ONE definition, used by both start() and registerForUser(), so a tenant registered after
 * boot gets exactly the scheduler the next restart would create.
 *
 * Every 4 hours, jittered per user — keeps all_targeting_list fresh after ts_pipeline
 * downloads new reports. ts_pipeline requester runs every 30 min, Amazon takes ~30-60 min,
 * downloader every 5 min, so data appears in sp_targeting_report within ~2 hours; 4-hour
 * cadence catches it promptly.
 */
function addTargetingSyncRepeat(userId: string, dbName: string): Promise<unknown> {
  // Phase 6 Group A: shares targetingBidSyncMinute with bid-sync so their ~1-hour gap
  // (this tick → bid-sync's daily tick) stays exactly as wide as today for every tenant.
  const minute = targetingBidSyncMinute(userId);
  return targetingSyncQueue.add('sync-targeting', { userId, dbName }, {
    jobId: makeJobId(QUEUE_NAMES.TARGETING_SYNC, userId, 'repeat'),
    repeat: { pattern: `${minute} */4 * * *` },
  });
}

async function scheduleTargetingSync(
  users: UserWithMarketplaces[],
): Promise<void> {
  await purgeStaleRepeatables(targetingSyncQueue, 'targeting-sync');

  for (const user of users) {
    const jobData = { userId: user.id, dbName: user.db_name };

    await addTargetingSyncRepeat(user.id, user.db_name)
      .catch((err: Error) => logger.warn(`scheduler: failed to add targeting-sync job: ${err.message}`));

    // Immediate rebuild on startup (once per day)
    const today = new Date().toISOString().slice(0, 10);
    await targetingSyncQueue.add('sync-targeting', jobData, {
      jobId: `${QUEUE_NAMES.TARGETING_SYNC}_init_${user.id}_${today}`,
    }).catch((err: Error) => logger.warn(`scheduler: failed to add immediate targeting-sync job: ${err.message}`));
  }
}

async function scheduleBidSync(
  users: UserWithMarketplaces[],
): Promise<void> {
  await purgeStaleRepeatables(bidSyncQueue, 'bid-sync');

  for (const user of users) {
    // Phase 6 Group A: shared minute with targeting-sync — see targetingBidSyncMinute.
    // Computed once per user (not per marketplace) so every marketplace of this user's
    // bid-sync jobs land on the same minute, matching targeting-sync's own per-user grain.
    const minute = targetingBidSyncMinute(user.id);
    for (const { marketplace_id } of user.marketplaces) {
      const jobData = { userId: user.id, dbName: user.db_name, marketplaceId: marketplace_id };
      // Daily 5 AM, jittered — runs after targeting-sync so real bids overwrite the 0s from Amazon reports
      await bidSyncQueue.add('sync-bids', jobData, {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.BID_SYNC, user.id, marketplace_id, 'daily'),
        repeat: { pattern: `${minute} 5 * * *` },
      }).catch((err: Error) => logger.warn(`scheduler: failed to add bid-sync job: ${err.message}`));
    }
  }
}

async function scheduleNegativeSync(
  users: UserWithMarketplaces[],
): Promise<void> {
  await purgeStaleRepeatables(negativeSyncQueue, 'negative-sync');

  for (const user of users) {
    // Phase 6 leaf queue — independent per user+marketplace, full 0-59 window.
    for (const { marketplace_id } of user.marketplaces) {
      const jobData = { userId: user.id, dbName: user.db_name, marketplaceId: marketplace_id };
      // Daily 8 AM, jittered — an hour before campaign-sync, so the manage-negatives list's
      // campaign/ad-group name joins resolve against a list that is at most a day stale.
      await negativeSyncQueue.add('sync-negatives', jobData, {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.NEGATIVE_SYNC, user.id, marketplace_id, 'daily'),
        repeat: { pattern: `${jitterMinute(`${user.id}:${marketplace_id}`)} 8 * * *` },
      }).catch((err: Error) => logger.warn(`scheduler: failed to add negative-sync job: ${err.message}`));
    }
  }
}

/**
 * Autopilot weekly planner.
 *
 * Registered for EVERY user, not only those who enabled Autopilot — the same approach
 * hourly day-parting takes. The alternative (create the repeatable when a seller switches
 * Autopilot on) needs a second code path that purgeStaleRepeatables would delete on the
 * next boot anyway. The worker's shouldSkip() makes the tick free for everyone else.
 *
 * Monday 07:xx, jittered: after the 06:00 harvest and before the 09:00 campaign sync, so a
 * plan is built against data that has already settled for the week.
 */
/**
 * The weekly Autopilot slot for one account, as a cron pattern.
 *
 * ONE definition, used by both start() and registerForUser(). Those two used to carry the
 * pattern inline, and a change applied to only one of them would give an account signing up
 * between deploys a different slot from the one the next restart assigns — a schedule that
 * silently moves.
 */
export function autopilotCronPattern(seed: string): string {
  return `${jitterMinute(seed)} 7 * * ${jitterDay(seed)}`;
}

/**
 * The daily budget-pacer slot: 08:xx UTC, after the overnight reports have landed so
 * "spent so far this month" includes yesterday. Shared by start() and registerForUser()
 * for the same reason as autopilotCronPattern.
 */
export function budgetPacerCronPattern(seed: string): string {
  return `${jitterMinute(seed)} 8 * * *`;
}

async function scheduleAutopilot(
  users: UserWithMarketplaces[],
): Promise<void> {
  await purgeStaleRepeatables(autopilotQueue, 'autopilot');

  for (const user of users) {
    // Leaf queue — independent per user+marketplace, full 0-59 window.
    for (const { marketplace_id } of user.marketplaces) {
      const jobData = {
        userId: user.id,
        dbName: user.db_name,
        marketplaceId: marketplace_id,
        trigger: 'weekly' as const,
      };
      await autopilotQueue.add('weekly-plan', jobData, {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.AUTOPILOT, user.id, marketplace_id, 'weekly'),
        repeat: { pattern: autopilotCronPattern(`${user.id}:${marketplace_id}`) },
      }).catch((err: Error) => logger.warn(`scheduler: failed to add autopilot job: ${err.message}`));
      // Daily monthly-budget pacer. A no-op for every account without a cap.
      await autopilotQueue.add('budget-pace', { ...jobData, task: 'pace' as const }, {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.AUTOPILOT, user.id, marketplace_id, 'pace'),
        repeat: { pattern: budgetPacerCronPattern(`${user.id}:${marketplace_id}`) },
      }).catch((err: Error) => logger.warn(`scheduler: failed to add budget pacer job: ${err.message}`));
    }
  }
}

async function scheduleWeeklyEmails(
  users: UserWithMarketplaces[],
): Promise<void> {
  await purgeStaleRepeatables(emailSequenceQueue, 'weekly-performance-email');

  for (const user of users) {
    // Phase 6: leaf queue, per-user only (no marketplace dimension) — full 0-59 window.
    const minute = jitterMinute(user.id);
    await emailSequenceQueue
      .add(
        'weekly-performance',
        { type: 'weekly-performance', userId: user.id, email: '', name: '', dbName: user.db_name },
        {
          jobId:  `email-weekly-${user.id}`,
          repeat: { pattern: `${minute} 8 * * 1` }, // every Monday, jittered per user
        },
      )
      .catch((err: Error) =>
        logger.warn(`scheduler: failed to add weekly-email job for userId=${user.id}: ${err.message}`),
      );
  }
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
 * No purge of its own: scheduleWeeklyEmails already purges every repeatable on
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
    // connection at a time — then reuse the result in all scheduling functions
    // below.  Previously each of the 5 parallel functions queried every tenant
    // DB independently, opening up to 5×N connections simultaneously and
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

    // One-time migration purge for rule-evaluation: run exactly once here, before the fan-out,
    // using this fresh/complete snapshot — so any pre-existing repeatable whose pattern format
    // changed (e.g. the Phase 6 jitter change) gets correctly rebuilt below. scheduleRuleEvaluation
    // itself is intentionally add-only (see its own comment) so the hourly self-heal call can
    // never delete a scheduler created by registerForUser() after this boot.
    await purgeStaleRepeatables(ruleEvaluationQueue, 'rule-evaluation');

    await Promise.allSettled([
      scheduleTokenRefreshForAll(users),
      scheduleRecommendationGeneration(users),
      scheduleRuleEvaluation(users),
      scheduleCampaignSync(users),
      scheduleReportSync(users),
      scheduleTargetingSync(users),
      scheduleBidSync(users),
      scheduleNegativeSync(users),
      scheduleDayparting(users),
      scheduleKeywordHarvesting(users),
      scheduleAutopilot(users),
      scheduleEventSeeding(),
      scheduleFirstAnalysisEmailCheck(),
      scheduleLifecycleEmailSweep(),
      scheduleLogRetention(),
      scheduleSalesSnapshot(),
      scheduleWeeklyEmails(users),
    ]);

    // Sequential, after the fan-out: scheduleWeeklyEmails purges every
    // repeatable on the email-sequence queue, so registering the digest
    // concurrently would race that purge and lose it until the next restart.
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
    // Uses the boot-time `users` snapshot (newly onboarded users are covered by registerForUser).
    setInterval(() => {
      void scheduleRuleEvaluation(users)
        .then(() => logger.info('scheduler: rule-eval repeatables re-ensured (self-heal tick)'))
        .catch((e) => logger.warn(`scheduler: self-heal tick failed: ${e instanceof Error ? e.message : String(e)}`));
    }, 60 * 60 * 1000).unref();
  },

  /** Re-register jobs for a single user (called after user onboarding). */
  async registerForUser(userId: string, dbName: string): Promise<void> {
    const marketplaces = await getActiveMarketplaces(userId, dbName);
    const adTypes = ['SP', 'SB', 'SD', 'ST'] as const;

    // Phase 6 Group A: computed once per user (not per marketplace) so every marketplace's
    // bid-sync job shares targeting-sync's per-user minute — see targetingBidSyncMinute.
    const groupAMinute = targetingBidSyncMinute(userId);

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

    // 4-hourly targeting-sync (per user): the same scheduler start() creates, so a tenant
    // registered after boot does not wait for the next restart to get it.
    await addTargetingSyncRepeat(userId, dbName)
      .catch((err: Error) => logger.warn(`scheduler: failed to add targeting-sync job: ${err.message}`));

    for (const { marketplace_id } of marketplaces) {
      const base = { userId, dbName, marketplaceId: marketplace_id };

      const seed = `${userId}:${marketplace_id}`;
      const spMinute = jitterMinute(seed, 0);
      const adMinute = jitterMinute(seed, 30);
      // Phase 6 Group B: shared minute for campaign-sync/report-sync/rule-evaluation.
      const groupBMinute = campaignReportRuleMinute(userId, marketplace_id);
      const firstBatch: Array<[string, Promise<unknown>]> = [
        ['token-refresh SP-API', tokenRefreshQueue.add('refresh-sp-api', { ...base, credentialType: 'SP-API' as const }, {
          jobId: makeMarketplaceJobId(QUEUE_NAMES.TOKEN_REFRESH, userId, marketplace_id, 'sp-api'),
          repeat: { pattern: `${spMinute} * * * *` },
        })],
        ['token-refresh AD-API', tokenRefreshQueue.add('refresh-ad-api', { ...base, credentialType: 'Advertising-API' as const }, {
          jobId: makeMarketplaceJobId(QUEUE_NAMES.TOKEN_REFRESH, userId, marketplace_id, 'ad-api'),
          repeat: { pattern: `${adMinute} * * * *` },
        })],
        // Same spec and data (with userEmail/userName) as start(): see addRecommendationRepeat.
        ['recommendation', addRecommendationRepeat(recommendationJobData(userId, dbName, marketplace_id, contact))],
        ['rule-evaluation', ruleEvaluationQueue.add('evaluate-rules', { ...base, mode: 'live' as const }, {
          jobId: makeMarketplaceJobId(QUEUE_NAMES.RULE_EVALUATION, userId, marketplace_id, 'daily'),
          repeat: { pattern: `${groupBMinute} 12 * * *` }, // noon, after campaign-sync (09:00) + report-sync (11:00)
        })],
        // Daily 9 AM repeat, jittered
        ['campaign-sync', campaignSyncQueue.add('sync-campaigns', base, {
          jobId: makeMarketplaceJobId(QUEUE_NAMES.CAMPAIGN_SYNC, userId, marketplace_id, 'daily'),
          repeat: { pattern: `${groupBMinute} 9 * * *` },
        })],
        // Immediate one-shot so new user sees campaign data without waiting until 9 AM
        ['immediate campaign-sync', campaignSyncQueue.add('sync-campaigns', base, {
          jobId: `${QUEUE_NAMES.CAMPAIGN_SYNC}_onboard_${userId}_${marketplace_id}`,
        })],
        // Immediate one-shot so new user sees recommendation alerts without waiting until 4 AM
        ['immediate recommendation', recommendationQueue.add('generate-recommendations', base, {
          jobId: `${QUEUE_NAMES.RECOMMENDATION}_onboard_${userId}_${marketplace_id}`,
        })],
        // Immediate targeting list rebuild for new user
        ['immediate targeting-sync', targetingSyncQueue.add('sync-targeting', { userId, dbName }, {
          jobId: `${QUEUE_NAMES.TARGETING_SYNC}_onboard_${userId}`,
        })],
        // Delayed follow-up 2 hours after onboarding — ts_pipeline needs ~1-2 hours
        // to request reports from Amazon and download them into sp_targeting_report.
        // This ensures all_targeting_list is populated once the pipeline finishes.
        ['follow-up targeting-sync', targetingSyncQueue.add('sync-targeting', { userId, dbName }, {
          jobId: `${QUEUE_NAMES.TARGETING_SYNC}_onboard_followup_${userId}`,
          delay: 2 * 60 * 60 * 1000,
        })],
        // report-sync: one job per ad-type so each can fail/retry independently, all sharing
        // groupBMinute (Phase 6 Group B)
        ...adTypes.map((adType): [string, Promise<unknown>] => [
          `report-sync (${adType})`,
          reportSyncQueue.add(
            'sync-report',
            { ...base, adType, reportDate: '' },
            {
              jobId: makeMarketplaceJobId(QUEUE_NAMES.REPORT_SYNC, userId, marketplace_id, adType),
              repeat: { pattern: `${groupBMinute} 11 * * *` },
            },
          ),
        ]),
      ];
      const settled = await Promise.allSettled(firstBatch.map(([, p]) => p));
      settled.forEach((r, i) => {
        if (r.status !== 'rejected') return;
        const reason = r.reason instanceof Error ? r.reason.message : String(r.reason);
        logger.warn(
          `scheduler: failed to add ${firstBatch[i]![0]} job for userId=${userId} marketplace=${marketplace_id}: ${reason}`,
        );
      });

      // Bid sync: daily 5 AM, jittered (Phase 6 Group A, shares groupAMinute with targeting-sync)
      // — populates keyword_bid after targeting-sync zeros it out
      await bidSyncQueue.add('sync-bids',
        { userId, dbName, marketplaceId: marketplace_id },
        { jobId: makeMarketplaceJobId(QUEUE_NAMES.BID_SYNC, userId, marketplace_id, 'daily'), repeat: { pattern: `${groupAMinute} 5 * * *` } },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add bid-sync job: ${err.message}`));

      // Also run immediately on onboarding so new user sees real bids right away
      await bidSyncQueue.add('sync-bids',
        { userId, dbName, marketplaceId: marketplace_id },
        { jobId: `${QUEUE_NAMES.BID_SYNC}_onboard_${userId}_${marketplace_id}` },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add immediate bid-sync job: ${err.message}`));

      // Negative sync: daily 8 AM, jittered — populates the manage-negatives list, which is
      // empty until this has run at least once (negatives exist only on Amazon).
      await negativeSyncQueue.add('sync-negatives',
        { userId, dbName, marketplaceId: marketplace_id },
        { jobId: makeMarketplaceJobId(QUEUE_NAMES.NEGATIVE_SYNC, userId, marketplace_id, 'daily'), repeat: { pattern: `${jitterMinute(seed)} 8 * * *` } },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add negative-sync job: ${err.message}`));

      // Immediate one-shot so a new user's existing negatives are listed without waiting for 8 AM
      await negativeSyncQueue.add('sync-negatives',
        { userId, dbName, marketplaceId: marketplace_id },
        { jobId: `${QUEUE_NAMES.NEGATIVE_SYNC}_onboard_${userId}_${marketplace_id}` },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add immediate negative-sync job: ${err.message}`));

      // Keyword harvesting: daily 6AM, jittered (Phase 6 leaf queue). GATED FOR TESTING PHASE
      // — dry_run (see scheduleKeywordHarvesting).
      await keywordHarvestingQueue.add('harvest-keywords',
        { userId, dbName, marketplaceId: marketplace_id, mode: 'dry_run' },
        { jobId: `${QUEUE_NAMES.KEYWORD_HARVESTING}:${userId}:${marketplace_id}`, repeat: { pattern: `${jitterMinute(seed)} 6 * * *` } },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add keyword-harvesting job: ${err.message}`));

      // Day-parting: hourly execution for new user, jittered (Phase 6 leaf queue)
      await daypartingExecutionQueue.add('execute-dayparting',
        { userId, dbName, marketplaceId: marketplace_id },
        { jobId: `${QUEUE_NAMES.DAYPARTING_EXECUTION}:${userId}:${marketplace_id}`, repeat: { pattern: `${jitterMinute(seed)} * * * *` } },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add dayparting job: ${err.message}`));

      // Autopilot: weekly planner, Monday 07:xx, jittered (leaf queue). The jobId MUST be
      // byte-identical to the one scheduleAutopilot() uses, or a user registered here would
      // end up with two schedulers — one of which the next boot's purge would not recognise.
      // No immediate one-shot: enabling Autopilot enqueues its own first plan, and firing
      // one here would plan for an account that has not configured the feature.
      await autopilotQueue.add('weekly-plan',
        { userId, dbName, marketplaceId: marketplace_id, trigger: 'weekly' as const },
        { jobId: makeMarketplaceJobId(QUEUE_NAMES.AUTOPILOT, userId, marketplace_id, 'weekly'), repeat: { pattern: autopilotCronPattern(seed) } },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add autopilot job: ${err.message}`));
      await autopilotQueue.add('budget-pace',
        { userId, dbName, marketplaceId: marketplace_id, trigger: 'weekly' as const, task: 'pace' as const },
        { jobId: makeMarketplaceJobId(QUEUE_NAMES.AUTOPILOT, userId, marketplace_id, 'pace'), repeat: { pattern: budgetPacerCronPattern(seed) } },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add budget pacer job: ${err.message}`));

      logger.debug(`scheduler: registered jobs for userId=${userId} marketplace=${marketplace_id}`);
    }

    // Weekly performance email for new user, jittered (Phase 6 leaf queue, per-user only)
    await emailSequenceQueue
      .add(
        'weekly-performance',
        { type: 'weekly-performance', userId, email: '', name: '', dbName },
        { jobId: `email-weekly-${userId}`, repeat: { pattern: `${jitterMinute(userId)} 8 * * 1` } },
      )
      .catch((err: Error) => logger.warn(`scheduler: failed to add weekly-email for userId=${userId}: ${err.message}`));

    // Seed initial system_event_processes rows immediately so the Python
    // scheduler doesn't have to wait until 01:00 AM for the first cycle.
    // Non-fatal — the daily job is the safety net.
    await eventSeederService.seedForUser(userId, dbName).catch((err: Error) =>
      logger.warn(`scheduler: seedForUser failed for userId=${userId}: ${err.message}`),
    );
  },
};
