import { Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { lifecycleSweepService } from '../services/lifecycle-sweep.service.js';
import { logger } from '../utils/logger.js';

// Concurrency 1: the per-day limit is a read-then-send, so one user's sweep and
// a one-off tick for the same user must not interleave.
const lifecycleEmailWorker = new Worker<{ userId?: number }>(
  QUEUE_NAMES.LIFECYCLE_EMAIL,
  async (job) => {
    if (job.name === 'user' && job.data.userId) {
      await lifecycleSweepService.runForUser(job.data.userId);
      return;
    }
    await lifecycleSweepService.run();
  },
  { connection: redisConnection, concurrency: 1, autorun: false },
);

lifecycleEmailWorker.on('failed', (job, err) => {
  logger.error(`lifecycle-email: job failed jobId=${job?.id}: ${err.message}`);
});

lifecycleEmailWorker.on('error', (err) => {
  logger.error(`lifecycle-email: worker error: ${err.message}`);
});

void lifecycleEmailWorker.run().catch((err: Error) => {
  logger.error(`lifecycle-email worker failed to start: ${err.message}`);
});

export { lifecycleEmailWorker };
