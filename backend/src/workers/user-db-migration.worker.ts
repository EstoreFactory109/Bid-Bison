import { Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { userRepository } from '../repositories/user.repository.js';
import { userDbMigrationService } from '../services/user-db-migration.service.js';
import type { UserDbMigrationJobData } from '../queues/user-db-migration.queue.js';
import { logger } from '../utils/logger.js';

let lastWorkerError = '';

const userDbMigrationWorker = new Worker<UserDbMigrationJobData>(
  'user-db-migration',
  async (job) => {
    const userId = job.data.userId;
    const dbName = job.data.dbName;

    try {
      await userDbMigrationService.migrateDatabase(dbName);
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
);

userDbMigrationWorker.on('completed', (job) => {
  logger.info(`User DB migration completed for userId=${job.data.userId}`);
});

userDbMigrationWorker.on('failed', (job, err) => {
  logger.error(
    `User DB migration failed for userId=${job?.data.userId ?? 'unknown'} attempt=${job?.attemptsMade ?? 0} error=${err.message}`
  );
  // Mark permanently failed only after all retry attempts are exhausted.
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
