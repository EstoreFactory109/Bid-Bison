import { Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { firstAnalysisEmailService } from '../services/first-analysis-email.service.js';
import { logger } from '../utils/logger.js';

const firstAnalysisEmailWorker = new Worker(
  QUEUE_NAMES.FIRST_ANALYSIS_EMAIL,
  async (job) => {
    logger.info(`first-analysis-email: sweep starting jobId=${job.id}`);
    await firstAnalysisEmailService.run();
    logger.info(`first-analysis-email: sweep done jobId=${job.id}`);
  },
  { connection: redisConnection, concurrency: 1, autorun: false },
);

firstAnalysisEmailWorker.on('failed', (job, err) => {
  logger.error(`first-analysis-email: sweep failed jobId=${job?.id}: ${err.message}`);
});

firstAnalysisEmailWorker.on('error', (err) => {
  logger.error(`first-analysis-email: worker error: ${err.message}`);
});

void firstAnalysisEmailWorker.run().catch((err: Error) => {
  logger.error(`first-analysis-email worker failed to start: ${err.message}`);
});

export { firstAnalysisEmailWorker };
