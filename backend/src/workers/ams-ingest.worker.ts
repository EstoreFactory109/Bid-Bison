/**
 * ams-ingest.worker.ts — consumes the batches the SQS poller enqueues. All logic lives in
 * services/ams-ingest.service.ts.
 */
import { Worker, type Job } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import { redisConnection } from '../queues/redis.js';
import { QUEUE_NAMES, type AmsIngestJobData } from '../lib/queue.js';
import { processAmsBatch } from '../services/ams-ingest.service.js';
import { logger } from '../utils/logger.js';

let droppedUnrouted = 0;
let lastError = '';

const amsIngestWorker = registerWorker(new Worker<AmsIngestJobData>(
  QUEUE_NAMES.AMS_INGEST,
  async (job: Job<AmsIngestJobData>) => {
    const { dropped } = await processAmsBatch(job.data);
    if (dropped) {
      droppedUnrouted += dropped;
      // Expected briefly after subscribing (before the first campaign sync lands) — loud only if it persists.
      if (droppedUnrouted % 1000 < dropped) logger.warn(`ams-ingest: ${droppedUnrouted} record(s) dropped as unroutable so far`);
    }
  },
  { connection: redisConnection, concurrency: 5, autorun: false },
));

amsIngestWorker.on('failed', (job, err) => {
  const attempts = job?.attemptsMade ?? 0;
  const max = job?.opts.attempts ?? 1;
  const line = `ams-ingest jobId=${job?.id} attempt=${attempts}/${max}: ${err.message}`;
  if (attempts < max) logger.warn(line); else logger.error(line);
});

amsIngestWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`ams-ingest worker error: ${text}`);
});

void amsIngestWorker.run().catch((err) => {
  logger.error(`ams-ingest worker failed to start: ${String(err)}`);
});

export { amsIngestWorker };
