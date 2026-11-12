import { Worker } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import { redisConnection } from '../queues/redis.js';
import { userRepository } from '../repositories/user.repository.js';
import { userDbMigrationService } from '../services/user-db-migration.service.js';
import { userManagementRepository } from '../repositories/user-management.repository.js';
import { agencyBroadcastService } from '../services/agency-broadcast.service.js';
import type { UserDbMigrationJobData } from '../queues/user-db-migration.queue.js';
import { logger } from '../utils/logger.js';

/**
 * If this newly migrated user is a client of an agency, replay that agency's existing
 * broadcast rules/AI-strategies/day-parting configs onto them. A brand-new client has no
 * campaigns yet, so this typically just records `no_campaigns` — the real effect happens
 * once campaign-sync.worker.ts detects their first successful sync and re-triggers this.
 * Best-effort and never allowed to affect migration-status bookkeeping above.
 */
async function autoApplyAgencyRulesIfClient(userId: string): Promise<void> {
  try {
    const agencyIds = await userManagementRepository.getAgencyIdsForSeller(userId);
    for (const agencyId of agencyIds) {
      const summary = await agencyBroadcastService.applyAgencyRulesToClient(String(agencyId), Number(userId));
      logger.info(`autoApplyAgencyRulesIfClient: agency ${agencyId} -> new client ${userId}`, summary);
    }
  } catch (err) {
    logger.warn(`autoApplyAgencyRulesIfClient: failed for userId=${userId}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

let lastWorkerError = '';

const userDbMigrationWorker = registerWorker(new Worker<UserDbMigrationJobData>(
  'user-db-migration',
  async (job) => {
    const userId = job.data.userId;
    const dbName = job.data.dbName;

    try {
      // First attempt runs against a database created moments ago, so the tables
      // cannot pre-exist and the existence probes can be skipped. A retry makes no
      // such assumption — by then an earlier attempt may have built part of the
      // schema, possibly under an older deploy — so it takes the idempotent path.
      await userDbMigrationService.migrateDatabase(dbName, {
        fresh: job.attemptsMade === 0,
        skipCore: true,
      });
      await userRepository.updateMigrationStatus(userId, 1);
    } catch (error) {
      // Swallow status-reset errors so the original migration error is what
      // BullMQ sees and logs — not a secondary UPDATE failure.
      await userRepository.updateMigrationStatus(userId, 0).catch(() => {});
      throw error;
    }
  },
  {
    connection: redisConnection,
    concurrency: 4,
    autorun: false,
  }
));

userDbMigrationWorker.on('completed', (job) => {
  logger.info(`User DB migration completed for userId=${job.data.userId}`);
  void autoApplyAgencyRulesIfClient(job.data.userId);
});

userDbMigrationWorker.on('failed', (job, err) => {
  logger.error(
    `User DB migration failed for userId=${job?.data.userId ?? 'unknown'} attempt=${job?.attemptsMade ?? 0} error=${err.message}`
  );
  // Mark permanently failed only after all retry attempts are exhausted.
  //
  // This marks migration_status, never core_migration_status — the user is already
  // through onboarding and must not be thrown back to the setup screen because
  // their report tables are late. What it costs them is data, not access: the
  // scheduler skips this tenant (findActiveWithDb keys on migration_status = 1)
  // until the startup sweep re-drives it or someone intervenes.
  const maxAttempts = job?.opts?.attempts ?? 5;
  if (job && job.attemptsMade >= maxAttempts) {
    userRepository
      .updateMigrationStatus(job.data.userId, 2)
      .catch((e: unknown) =>
        logger.error(`Failed to mark migration_status=2 for userId=${job.data.userId}: ${String(e)}`)
      );
  }
});

userDbMigrationWorker.on('error', (err) => {
  const errorText = err.message?.trim() ? err.message : String(err);
  if (errorText === lastWorkerError) return;
  lastWorkerError = errorText;
  logger.error(`User DB migration worker error: ${errorText}`);
});

void userDbMigrationWorker.run().catch((err) => {
  logger.error(`User DB migration worker failed to start: ${err.message}`);
});

export { userDbMigrationWorker };
