import {
  tokenRefreshQueue,
  recommendationQueue,
  ruleEvaluationQueue,
  reportSyncQueue,
  campaignSyncQueue,
  targetingSyncQueue,
  bidSyncQueue,
  daypartingExecutionQueue,
  keywordHarvestingQueue,
  seederQueue,
  firstAnalysisEmailQueue,
  QUEUE_NAMES,
} from '../lib/queue.js';
import { emailSequenceQueue } from '../queues/email-sequence.queue.js';
import { userRepository } from '../repositories/user.repository.js';
import { eventSeederService } from './event-seeder.service.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { makeDailyJobId, makeMarketplaceJobId } from '../utils/job-id.util.js';
import { logger } from '../utils/logger.js';
import type { RowDataPacket } from 'mysql2/promise';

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
function jitterMinute(seed: string, offset = 0): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (Math.imul(31, h) + seed.charCodeAt(i)) | 0;
  return ((Math.abs(h) + offset) % 60);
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
  const stale = await tokenRefreshQueue.getJobSchedulers().catch(() => []);
  await Promise.all(stale.filter(j => j.id != null).map(j => tokenRefreshQueue.removeJobScheduler(j.id!).catch(() => {})));
  if (stale.length) logger.info(`scheduler: removed ${stale.length} stale token-refresh repeat jobs`);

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

async function scheduleRecommendationGeneration(
  users: UserWithMarketplaces[],
): Promise<void> {
  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
      const jobData = {
        userId: user.id,
        dbName: user.db_name,
        marketplaceId: marketplace_id,
        userEmail: user.email,
        userName: user.name,
      };

      await recommendationQueue.add(
        'generate-recommendations',
        jobData,
        {
          jobId: makeDailyJobId(QUEUE_NAMES.RECOMMENDATION, user.id, marketplace_id),
          repeat: { pattern: '0 4 * * *' }, // daily at 4 AM
        },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add recommendation job: ${err.message}`));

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

async function scheduleRuleEvaluation(
  users: UserWithMarketplaces[],
): Promise<void> {
  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
      await ruleEvaluationQueue.add(
        'evaluate-rules',
        {
          userId: user.id,
          dbName: user.db_name,
          marketplaceId: marketplace_id,
          mode: 'live' as const,
        },
        {
          jobId: makeDailyJobId(QUEUE_NAMES.RULE_EVALUATION, user.id, marketplace_id),
          // Noon, AFTER campaign-sync (09:00) and report-sync (11:00) land, so budget/
          // campaign-state rules read fresh all_campaign_list instead of ~22h-stale data.
          repeat: { pattern: '0 12 * * *' },
        },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add rule-evaluation job: ${err.message}`));
    }
  }
}

async function scheduleCampaignSync(
  users: UserWithMarketplaces[],
): Promise<void> {
  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
      const jobData = { userId: user.id, dbName: user.db_name, marketplaceId: marketplace_id };

      // Daily cron at 9 AM
      await campaignSyncQueue.add('sync-campaigns', jobData, {
        jobId: makeDailyJobId(QUEUE_NAMES.CAMPAIGN_SYNC, user.id, marketplace_id),
        repeat: { pattern: '0 9 * * *' },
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
  const adTypes = ['SP', 'SB', 'SD', 'ST'] as const;

  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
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
            jobId: makeDailyJobId(QUEUE_NAMES.REPORT_SYNC, user.id, `${marketplace_id}-${adType}`),
            repeat: { pattern: '0 11 * * *' }, // daily at 11 AM — after Lambda pipeline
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
  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
      // GATED FOR TESTING PHASE: scheduled harvest runs in dry_run (logs suggestions to the
      // Action Log, applies nothing) so deploying on the real DB never auto-changes accounts
      // unsupervised. Deliberate validation uses the manual "Run" button (live). Flip back to
      // 'live' for production launch once validated. See also the onboarding enqueue below.
      const jobData = { userId: user.id, dbName: user.db_name, marketplaceId: marketplace_id, mode: 'dry_run' };

      // 06:00 AM daily — after fresh search-term report data lands (pipeline finishes ~3-5 AM)
      await keywordHarvestingQueue.add('harvest-keywords', jobData, {
        jobId: `${QUEUE_NAMES.KEYWORD_HARVESTING}:${user.id}:${marketplace_id}`,
        repeat: { pattern: '0 6 * * *' },
      }).catch((err: Error) => logger.warn(`scheduler: failed to add keyword-harvesting job: ${err.message}`));
    }
  }
}

async function scheduleDayparting(
  users: UserWithMarketplaces[],
): Promise<void> {
  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
      const jobData = { userId: user.id, dbName: user.db_name, marketplaceId: marketplace_id };

      // Run at the start of every hour — day-parting windows are hour-aligned
      await daypartingExecutionQueue.add('execute-dayparting', jobData, {
        jobId: `${QUEUE_NAMES.DAYPARTING_EXECUTION}:${user.id}:${marketplace_id}`,
        repeat: { pattern: '0 * * * *' },
      }).catch((err: Error) => logger.warn(`scheduler: failed to add dayparting job: ${err.message}`));
    }
  }
}

async function scheduleTargetingSync(
  users: UserWithMarketplaces[],
): Promise<void> {
  for (const user of users) {
    const jobData = { userId: user.id, dbName: user.db_name };

    // Every 4 hours — keeps all_targeting_list fresh after ts_pipeline downloads new reports.
    // ts_pipeline requester runs every 30 min, Amazon takes ~30-60 min, downloader every 5 min,
    // so data appears in sp_targeting_report within ~2 hours; 4-hour cadence catches it promptly.
    await targetingSyncQueue.add('sync-targeting', jobData, {
      jobId: makeDailyJobId(QUEUE_NAMES.TARGETING_SYNC, user.id, 'repeat'),
      repeat: { pattern: '0 */4 * * *' },
    }).catch((err: Error) => logger.warn(`scheduler: failed to add targeting-sync job: ${err.message}`));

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
  for (const user of users) {
    for (const { marketplace_id } of user.marketplaces) {
      const jobData = { userId: user.id, dbName: user.db_name, marketplaceId: marketplace_id };
      // Daily 5 AM — runs 2 hours after targeting-sync so real bids overwrite the 0s from Amazon reports
      await bidSyncQueue.add('sync-bids', jobData, {
        jobId: makeMarketplaceJobId(QUEUE_NAMES.BID_SYNC, user.id, marketplace_id, 'daily'),
        repeat: { pattern: '0 5 * * *' },
      }).catch((err: Error) => logger.warn(`scheduler: failed to add bid-sync job: ${err.message}`));
    }
  }
}

async function scheduleWeeklyEmails(
  users: UserWithMarketplaces[],
): Promise<void> {
  for (const user of users) {
    await emailSequenceQueue
      .add(
        'weekly-performance',
        { type: 'weekly-performance', userId: user.id, email: '', name: '', dbName: user.db_name },
        {
          jobId:  `email-weekly-${user.id}`,
          repeat: { pattern: '0 8 * * 1' }, // every Monday 08:00 AM
        },
      )
      .catch((err: Error) =>
        logger.warn(`scheduler: failed to add weekly-email job for userId=${user.id}: ${err.message}`),
      );
  }
}

/**
 * Register a daily 05:00 AM job that seeds `system_event_processes` rows
 * from each user's `user_data_scheduler` config.
 *
 * This replaces the PHP scheduler-seeder layer:
 *   user_data_scheduler config → PENDING events → Python scheduler → Lambda
 *
 * Stale repeat entries are purged first so an old schedule never fires
 * alongside the new one after a server restart.
 */
async function scheduleEventSeeding(): Promise<void> {
  const stale = await seederQueue.getJobSchedulers().catch(() => []);
  await Promise.all(
    stale
      .filter((j) => j.id != null)
      .map((j) => seederQueue.removeJobScheduler(j.id!).catch(() => {})),
  );
  if (stale.length) {
    logger.info(`scheduler: removed ${stale.length} stale event-seeder repeat jobs`);
  }

  await seederQueue
    .add(
      'seed-events',
      {},
      {
        jobId:  'daily-event-seeder',
        repeat: { pattern: '0 1 * * *' }, // 01:00 AM daily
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
  const stale = await firstAnalysisEmailQueue.getJobSchedulers().catch(() => []);
  await Promise.all(
    stale
      .filter((j) => j.id != null)
      .map((j) => firstAnalysisEmailQueue.removeJobScheduler(j.id!).catch(() => {})),
  );
  if (stale.length) {
    logger.info(`scheduler: removed ${stale.length} stale first-analysis-email repeat jobs`);
  }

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
          `active advertising marketplace — rule-eval will NOT run for it. Check user_credentials.status.`,
        );
      }
    } catch (e) {
      logger.warn(`scheduler: reconcile check failed for ${user.email}: ${e instanceof Error ? e.message : String(e)}`);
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

    await Promise.allSettled([
      scheduleTokenRefreshForAll(users),
      scheduleRecommendationGeneration(users),
      scheduleRuleEvaluation(users),
      scheduleCampaignSync(users),
      scheduleReportSync(users),
      scheduleTargetingSync(users),
      scheduleBidSync(users),
      scheduleDayparting(users),
      scheduleKeywordHarvesting(users),
      scheduleEventSeeding(),
      scheduleFirstAnalysisEmailCheck(),
      scheduleWeeklyEmails(users),
    ]);

    logger.info('scheduler: all recurring jobs registered');

    // C6: flag any active tenant that has rules but received no rule-eval job.
    await reconcileRuleScheduling(users).catch((e) =>
      logger.warn(`scheduler: reconciliation pass failed: ${e instanceof Error ? e.message : String(e)}`));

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

    for (const { marketplace_id } of marketplaces) {
      const base = { userId, dbName, marketplaceId: marketplace_id };

      const seed = `${userId}:${marketplace_id}`;
      const spMinute = jitterMinute(seed, 0);
      const adMinute = jitterMinute(seed, 30);

      await Promise.allSettled([
        tokenRefreshQueue.add('refresh-sp-api', { ...base, credentialType: 'SP-API' as const }, {
          jobId: makeMarketplaceJobId(QUEUE_NAMES.TOKEN_REFRESH, userId, marketplace_id, 'sp-api'),
          repeat: { pattern: `${spMinute} * * * *` },
        }),
        tokenRefreshQueue.add('refresh-ad-api', { ...base, credentialType: 'Advertising-API' as const }, {
          jobId: makeMarketplaceJobId(QUEUE_NAMES.TOKEN_REFRESH, userId, marketplace_id, 'ad-api'),
          repeat: { pattern: `${adMinute} * * * *` },
        }),
        recommendationQueue.add('generate-recommendations', base, {
          jobId: makeDailyJobId(QUEUE_NAMES.RECOMMENDATION, userId, marketplace_id),
          repeat: { pattern: '0 4 * * *' },
        }),
        ruleEvaluationQueue.add('evaluate-rules', { ...base, mode: 'live' as const }, {
          jobId: makeDailyJobId(QUEUE_NAMES.RULE_EVALUATION, userId, marketplace_id),
          repeat: { pattern: '0 12 * * *' }, // noon, after campaign-sync (09:00) + report-sync (11:00)
        }),
        // Daily 9 AM repeat
        campaignSyncQueue.add('sync-campaigns', base, {
          jobId: makeDailyJobId(QUEUE_NAMES.CAMPAIGN_SYNC, userId, marketplace_id),
          repeat: { pattern: '0 9 * * *' },
        }),
        // Immediate one-shot so new user sees campaign data without waiting until 9 AM
        campaignSyncQueue.add('sync-campaigns', base, {
          jobId: `${QUEUE_NAMES.CAMPAIGN_SYNC}_onboard_${userId}_${marketplace_id}`,
        }),
        // Immediate one-shot so new user sees recommendation alerts without waiting until 4 AM
        recommendationQueue.add('generate-recommendations', base, {
          jobId: `${QUEUE_NAMES.RECOMMENDATION}_onboard_${userId}_${marketplace_id}`,
        }),
        // Immediate targeting list rebuild for new user
        targetingSyncQueue.add('sync-targeting', { userId, dbName }, {
          jobId: `${QUEUE_NAMES.TARGETING_SYNC}_onboard_${userId}`,
        }),
        // Delayed follow-up 2 hours after onboarding — ts_pipeline needs ~1-2 hours
        // to request reports from Amazon and download them into sp_targeting_report.
        // This ensures all_targeting_list is populated once the pipeline finishes.
        targetingSyncQueue.add('sync-targeting', { userId, dbName }, {
          jobId: `${QUEUE_NAMES.TARGETING_SYNC}_onboard_followup_${userId}`,
          delay: 2 * 60 * 60 * 1000,
        }),
        // report-sync: one job per ad-type so each can fail/retry independently
        ...adTypes.map(adType =>
          reportSyncQueue.add(
            'sync-report',
            { ...base, adType, reportDate: '' },
            {
              jobId: makeDailyJobId(QUEUE_NAMES.REPORT_SYNC, userId, `${marketplace_id}-${adType}`),
              repeat: { pattern: '0 11 * * *' },
            },
          ),
        ),
      ]);

      // Bid sync: daily 5 AM — populates keyword_bid after targeting-sync (3 AM) zeros it out
      await bidSyncQueue.add('sync-bids',
        { userId, dbName, marketplaceId: marketplace_id },
        { jobId: makeMarketplaceJobId(QUEUE_NAMES.BID_SYNC, userId, marketplace_id, 'daily'), repeat: { pattern: '0 5 * * *' } },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add bid-sync job: ${err.message}`));

      // Also run immediately on onboarding so new user sees real bids right away
      await bidSyncQueue.add('sync-bids',
        { userId, dbName, marketplaceId: marketplace_id },
        { jobId: `${QUEUE_NAMES.BID_SYNC}_onboard_${userId}_${marketplace_id}` },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add immediate bid-sync job: ${err.message}`));

      // Keyword harvesting: daily 6AM. GATED FOR TESTING PHASE — dry_run (see scheduleKeywordHarvesting).
      await keywordHarvestingQueue.add('harvest-keywords',
        { userId, dbName, marketplaceId: marketplace_id, mode: 'dry_run' },
        { jobId: `${QUEUE_NAMES.KEYWORD_HARVESTING}:${userId}:${marketplace_id}`, repeat: { pattern: '0 6 * * *' } },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add keyword-harvesting job: ${err.message}`));

      // Day-parting: hourly execution for new user
      await daypartingExecutionQueue.add('execute-dayparting',
        { userId, dbName, marketplaceId: marketplace_id },
        { jobId: `${QUEUE_NAMES.DAYPARTING_EXECUTION}:${userId}:${marketplace_id}`, repeat: { pattern: '0 * * * *' } },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add dayparting job: ${err.message}`));

      logger.debug(`scheduler: registered jobs for userId=${userId} marketplace=${marketplace_id}`);
    }

    // Weekly performance email for new user
    await emailSequenceQueue
      .add(
        'weekly-performance',
        { type: 'weekly-performance', userId, email: '', name: '', dbName },
        { jobId: `email-weekly-${userId}`, repeat: { pattern: '0 8 * * 1' } },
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
