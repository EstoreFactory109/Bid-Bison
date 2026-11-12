import { Worker } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import { redisConnection } from '../queues/redis.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { salesSnapshotService } from '../services/sales-snapshot.service.js';
import { logger } from '../utils/logger.js';

/**
 * Refreshes the admin Manage Users "Sales (30d)" / "Products" figures on every
 * users row. Concurrency 1: the service already fans out across tenants itself,
 * and two overlapping sweeps would only do the same work twice.
 */
const salesSnapshotWorker = registerWorker(new Worker(
  QUEUE_NAMES.SALES_SNAPSHOT,
  async (job) => {
    logger.info(`sales-snapshot: sweep starting jobId=${job.id}`);
    await salesSnapshotService.run();
  },
  { connection: redisConnection, concurrency: 1, autorun: false },
));

salesSnapshotWorker.on('failed', (job, err) => {
  logger.error(`sales-snapshot: sweep failed jobId=${job?.id}: ${err.message}`);
});

salesSnapshotWorker.on('error', (err) => {
  logger.error(`sales-snapshot: worker error: ${err.message}`);
});

void salesSnapshotWorker.run().catch((err: Error) => {
  logger.error(`sales-snapshot worker failed to start: ${err.message}`);
});

export { salesSnapshotWorker };
