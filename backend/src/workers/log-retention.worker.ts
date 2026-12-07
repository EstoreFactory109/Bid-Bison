import { Worker } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import { redisConnection } from '../queues/redis.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { logRetentionService, LOG_RETENTION_DAYS } from '../services/log-retention.service.js';
import { emailLogService, EMAIL_LOG_RETENTION_DAYS } from '../services/email-log.service.js';
import { userActivityService, USER_ACTIVITY_RETENTION_DAYS } from '../services/user-activity.service.js';
import { logger } from '../utils/logger.js';

/**
 * Nightly trim of adv_applied_rule_logs across every tenant, and of the main-DB
 * email_logs table (admin Email Logs page) past EMAIL_LOG_RETENTION_DAYS.
 *
 * Concurrency 1 on purpose: this deletes from a table the rule workers write to, and
 * running several tenants' deletes at once would put avoidable pressure on the same
 * database for a job that has all night to finish.
 */
const logRetentionWorker = registerWorker(new Worker(
  QUEUE_NAMES.LOG_RETENTION,
  async (job) => {
    logger.info(`log-retention: sweep starting jobId=${job.id} (keeping ${LOG_RETENTION_DAYS} days)`);
    await logRetentionService.run();
    // Own try/catch: a failure here must not fail (and retry) the tenant sweep above.
    try {
      const removed = await emailLogService.purgeExpired();
      if (removed > 0) logger.info(`log-retention: removed ${removed} email logs older than ${EMAIL_LOG_RETENTION_DAYS}d`);
    } catch (err) {
      logger.error(`log-retention: email log purge failed - ${(err as Error).message}`);
    }
    // Admin User Activity page visits (main DB), same reason for its own try/catch.
    try {
      const removed = await userActivityService.purgeExpired();
      if (removed > 0) logger.info(`log-retention: removed ${removed} page visits older than ${USER_ACTIVITY_RETENTION_DAYS}d`);
    } catch (err) {
      logger.error(`log-retention: page visit purge failed - ${(err as Error).message}`);
    }
    logger.info(`log-retention: sweep done jobId=${job.id}`);
  },
  { connection: redisConnection, concurrency: 1, autorun: false },
));

logRetentionWorker.on('failed', (job, err) => {
  logger.error(`log-retention: sweep failed jobId=${job?.id}: ${err.message}`);
});

logRetentionWorker.on('error', (err) => {
  logger.error(`log-retention: worker error: ${err.message}`);
});

void logRetentionWorker.run().catch((err: Error) => {
  logger.error(`log-retention worker failed to start: ${err.message}`);
});

export { logRetentionWorker };
