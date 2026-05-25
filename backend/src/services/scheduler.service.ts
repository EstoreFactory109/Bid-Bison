import {
  tokenRefreshQueue,
  recommendationQueue,
  ruleEvaluationQueue,
  reportSyncQueue,
  campaignSyncQueue,
  seederQueue,
  QUEUE_NAMES,
} from '../lib/queue.js';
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

async function scheduleTokenRefreshForAll(): Promise<void> {
  // Purge every repeat entry that already exists in Redis for this queue.
  // Without this, old hourly entries (added before the jitter change) keep firing
  // indefinitely alongside the new ones, causing burst errors on every server restart.
  const stale = await tokenRefreshQueue.getJobSchedulers().catch(() => []);
  await Promise.all(stale.filter(j => j.id != null).map(j => tokenRefreshQueue.removeJobScheduler(j.id!).catch(() => {})));
  if (stale.length) logger.info(`scheduler: removed ${stale.length} stale token-refresh repeat jobs`);

  const users = await userRepository.findActiveWithDb().catch(() => []);

  for (const user of users) {
    const uid = String(user.id);
    const marketplaces = await getActiveMarketplaces(uid, user.db_name);

    for (const { marketplace_id } of marketplaces) {
      const baseData = { userId: uid, dbName: user.db_name, marketplaceId: marketplace_id };
      const seed = `${uid}:${marketplace_id}`;
      const spMinute  = jitterMinute(seed, 0);
      const adMinute  = jitterMinute(seed, 30);  // offset so SP and AD don't collide

      await tokenRefreshQueue.add(
        'refresh-sp-api',
        { ...baseData, credentialType: 'SP-API' as const },
        {
          jobId: makeMarketplaceJobId(QUEUE_NAMES.TOKEN_REFRESH, uid, marketplace_id, 'sp-api'),
          repeat: { pattern: `${spMinute} * * * *` },
        },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add token-refresh SP-API job: ${err.message}`));

      await tokenRefreshQueue.add(
        'refresh-ad-api',
        { ...baseData, credentialType: 'Advertising-API' as const },
        {
          jobId: makeMarketplaceJobId(QUEUE_NAMES.TOKEN_REFRESH, uid, marketplace_id, 'ad-api'),
          repeat: { pattern: `${adMinute} * * * *` },
        },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add token-refresh AD-API job: ${err.message}`));
    }
  }
}

async function scheduleRecommendationGeneration(): Promise<void> {
  const users = await userRepository.findActiveWithDb().catch(() => []);

  for (const user of users) {
    const uid = String(user.id);
    const marketplaces = await getActiveMarketplaces(uid, user.db_name);

    for (const { marketplace_id } of marketplaces) {
      await recommendationQueue.add(
        'generate-recommendations',
        { userId: uid, dbName: user.db_name, marketplaceId: marketplace_id },
        {
          jobId: makeDailyJobId(QUEUE_NAMES.RECOMMENDATION, uid, marketplace_id),
          repeat: { pattern: '0 4 * * *' }, // daily at 4 AM
        },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add recommendation job: ${err.message}`));
    }
  }
}

async function scheduleRuleEvaluation(): Promise<void> {
  const users = await userRepository.findActiveWithDb().catch(() => []);

  for (const user of users) {
    const uid = String(user.id);
    const marketplaces = await getActiveMarketplaces(uid, user.db_name);

    for (const { marketplace_id } of marketplaces) {
      await ruleEvaluationQueue.add(
        'evaluate-rules',
        {
          userId: uid,
          dbName: user.db_name,
          marketplaceId: marketplace_id,
          mode: 'dry_run' as const,
        },
        {
          jobId: makeDailyJobId(QUEUE_NAMES.RULE_EVALUATION, uid, marketplace_id),
          repeat: { pattern: '0 5 * * *' }, // daily at 5 AM
        },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add rule-evaluation job: ${err.message}`));
    }
  }
}

async function scheduleCampaignSync(): Promise<void> {
  const users = await userRepository.findActiveWithDb().catch(() => []);

  for (const user of users) {
    const uid = String(user.id);
    const marketplaces = await getActiveMarketplaces(uid, user.db_name);

    for (const { marketplace_id } of marketplaces) {
      await campaignSyncQueue.add(
        'sync-campaigns',
        { userId: uid, dbName: user.db_name, marketplaceId: marketplace_id },
        {
          jobId: makeDailyJobId(QUEUE_NAMES.CAMPAIGN_SYNC, uid, marketplace_id),
          repeat: { pattern: '0 9 * * *' }, // daily at 9 AM (matches PHP schedule)
        },
      ).catch((err: Error) => logger.warn(`scheduler: failed to add campaign-sync job: ${err.message}`));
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
async function scheduleReportSync(): Promise<void> {
  const users = await userRepository.findActiveWithDb().catch(() => []);
  const adTypes = ['SP', 'SB', 'SD'] as const;

  for (const user of users) {
    const uid = String(user.id);
    const marketplaces = await getActiveMarketplaces(uid, user.db_name);

    for (const { marketplace_id } of marketplaces) {
      for (const adType of adTypes) {
        await reportSyncQueue.add(
          'sync-report',
          {
            userId:        uid,
            dbName:        user.db_name,
            marketplaceId: marketplace_id,
            adType,
            // reportDate is resolved at job-execution time (yesterday's date)
            reportDate:    '',
          },
          {
            jobId: makeDailyJobId(QUEUE_NAMES.REPORT_SYNC, uid, `${marketplace_id}-${adType}`),
            repeat: { pattern: '0 11 * * *' }, // daily at 11 AM — after Lambda pipeline
          },
        ).catch((err: Error) =>
          logger.warn(`scheduler: failed to add report-sync job (${adType}): ${err.message}`),
        );
      }
    }
  }
}

/**
 * Register a daily 01:00 AM job that seeds `system_event_processes` rows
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
        repeat: { pattern: '0 1 * * *' }, // 01:00 AM daily — before ADV scheduler picks up
      },
    )
    .catch((err: Error) =>
      logger.warn(`scheduler: failed to register event-seeder job: ${err.message}`),
    );
}

export const schedulerService = {
  async start(): Promise<void> {
    logger.info('scheduler: initialising recurring jobs...');

    await Promise.allSettled([
      scheduleTokenRefreshForAll(),
      scheduleRecommendationGeneration(),
      scheduleRuleEvaluation(),
      scheduleCampaignSync(),
      scheduleReportSync(),    // wire report-sync normalisation worker
      scheduleEventSeeding(),  // seed system_event_processes from user_data_scheduler
    ]);

    logger.info('scheduler: all recurring jobs registered');
  },

  /** Re-register jobs for a single user (called after user onboarding). */
  async registerForUser(userId: string, dbName: string): Promise<void> {
    const marketplaces = await getActiveMarketplaces(userId, dbName);
    const adTypes = ['SP', 'SB', 'SD'] as const;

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
        ruleEvaluationQueue.add('evaluate-rules', { ...base, mode: 'dry_run' as const }, {
          jobId: makeDailyJobId(QUEUE_NAMES.RULE_EVALUATION, userId, marketplace_id),
          repeat: { pattern: '0 5 * * *' },
        }),
        campaignSyncQueue.add('sync-campaigns', base, {
          jobId: makeDailyJobId(QUEUE_NAMES.CAMPAIGN_SYNC, userId, marketplace_id),
          repeat: { pattern: '0 9 * * *' },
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

      logger.debug(`scheduler: registered jobs for userId=${userId} marketplace=${marketplace_id}`);
    }

    // Seed initial system_event_processes rows immediately so the Python
    // scheduler doesn't have to wait until 01:00 AM for the first cycle.
    // Non-fatal — the daily job is the safety net.
    await eventSeederService.seedForUser(userId, dbName).catch((err: Error) =>
      logger.warn(`scheduler: seedForUser failed for userId=${userId}: ${err.message}`),
    );
  },
};
