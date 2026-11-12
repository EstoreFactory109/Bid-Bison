/**
 * event-seeder.worker.ts
 *
 * BullMQ worker that processes seed-events jobs from the event-seeder queue.
 *
 * A single hourly repeat job (EVENT_SEEDER_CRON, default :05 past the hour) is
 * registered in scheduler.service.ts.
 * Concurrency is set to 1 — only one seeding run executes at a time so we
 * don't create race conditions across multiple Node instances.
 *
 * The worker itself is stateless; all logic lives in eventSeederService.
 */

import { Worker } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import { redisConnection } from '../queues/redis.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { eventSeederService } from '../services/event-seeder.service.js';
import { logger } from '../utils/logger.js';

let lastError = '';

const eventSeederWorker = registerWorker(new Worker(
  QUEUE_NAMES.EVENT_SEEDER,
  async (job) => {
    logger.info(`event-seeder: starting seed run jobId=${job.id}`);
    const created = await eventSeederService.seedAll();
    logger.info(`event-seeder: seed run done - ${created} new events created jobId=${job.id}`);
  },
  {
    connection:  redisConnection,
    concurrency: 1,       // serialise, one seeding pass at a time
    autorun:     false,   // explicit .run() below
  },
));

eventSeederWorker.on('completed', (job) => {
  logger.info(`event-seeder worker: completed jobId=${job.id}`);
});

eventSeederWorker.on('failed', (job, err) => {
  logger.error(`event-seeder worker: failed jobId=${job?.id} - ${err.message}`);
});

eventSeederWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;   // deduplicate noise
  lastError = text;
  logger.error(`event-seeder worker: error - ${text}`);
});

void eventSeederWorker.run().catch((err) => {
  logger.error(`event-seeder worker: failed to start - ${String(err)}`);
});

export { eventSeederWorker };
