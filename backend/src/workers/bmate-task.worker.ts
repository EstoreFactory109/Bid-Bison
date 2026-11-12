import { Worker } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import { redisConnection } from '../queues/redis.js';
import { QUEUE_NAMES, type BmateTaskJobData } from '../lib/queue.js';
import { bmateTaskService } from '../services/bmate-task.service.js';
// Registers the analysis task's compute step, so this worker can run it.
import '../services/bmate-analysis-task.service.js';
import '../services/bmate-keyword-task.service.js';
import { logger } from '../utils/logger.js';

/**
 * Runs B Mate background tasks. The job holds only { taskId, userId }; the task and its steps
 * are read from the database, which decides what is left to do. A duplicate or redelivered
 * job is harmless: steps are claimed atomically and a finished task is left alone. On the
 * last attempt an unexpected error fails the task (runJob), so it never stays "running".
 * Concurrency 2: tasks are a few DB reads each, and they share the tenant pools.
 */
const bmateTaskWorker = registerWorker(new Worker<BmateTaskJobData>(
  QUEUE_NAMES.BMATE_TASK,
  async (job) => {
    const last = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    const status = await bmateTaskService.runJob(job.data, last);
    logger.info(`bmate-task: job ${job.id} task=${job.data.taskId} -> ${status}`);
  },
  { connection: redisConnection, concurrency: 2, autorun: false },
));

bmateTaskWorker.on('failed', (job, err) => {
  logger.error(`bmate-task: job ${job?.id} task=${job?.data?.taskId} failed (attempt ${job?.attemptsMade}): ${err.message}`);
});

bmateTaskWorker.on('error', (err) => {
  logger.error(`bmate-task: worker error: ${err.message}`);
});

void bmateTaskWorker.run().catch((err: Error) => {
  logger.error(`bmate-task worker failed to start: ${err.message}`);
});

export { bmateTaskWorker };
