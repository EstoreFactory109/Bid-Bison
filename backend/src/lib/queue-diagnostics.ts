import { Queue, Job } from 'bullmq';
import {
  tokenRefreshQueue,
  recommendationQueue,
  ruleEvaluationQueue,
  reportSyncQueue,
  campaignSyncQueue,
  campaignExecutionQueue,
  QUEUE_NAMES,
} from './queue.js';
import type { QueueStats, QueueHealth, ExecutionDiagnostic } from '../types/advertising.types.js';
import { logger } from '../utils/logger.js';

const ALL_QUEUES: Queue[] = [
  tokenRefreshQueue,
  recommendationQueue,
  ruleEvaluationQueue,
  reportSyncQueue,
  campaignSyncQueue,
  campaignExecutionQueue,
];

const QUEUE_BY_NAME = new Map<string, Queue>(
  ALL_QUEUES.map((q) => [q.name, q]),
);

export function getQueueByName(name: string): Queue | undefined {
  return QUEUE_BY_NAME.get(name);
}

export function getAllQueueNames(): string[] {
  return Object.values(QUEUE_NAMES);
}

export async function getQueueStats(queue: Queue): Promise<QueueStats> {
  const counts = await queue.getJobCounts(
    'wait', 'active', 'completed', 'failed', 'delayed', 'paused',
  );
  return {
    name:      queue.name,
    waiting:   counts['wait']      ?? 0,
    active:    counts['active']    ?? 0,
    completed: counts['completed'] ?? 0,
    failed:    counts['failed']    ?? 0,
    delayed:   counts['delayed']   ?? 0,
    paused:    counts['paused']    ?? 0,
  };
}

export async function getAllQueueStats(): Promise<QueueHealth> {
  const results = await Promise.allSettled(ALL_QUEUES.map(getQueueStats));
  const queues: QueueStats[] = [];
  let stalledJobs = 0;

  for (const r of results) {
    if (r.status === 'fulfilled') {
      queues.push(r.value);
    } else {
      logger.warn('queue-diagnostics: failed to get stats for a queue', { error: r.reason });
    }
  }

  // BullMQ marks jobs as stalled when a worker fails to heartbeat
  const stalledResults = await Promise.allSettled(
    ALL_QUEUES.map((q) =>
      q.getJobCounts('active').then(
        (c) => c['active'] ?? 0,
        () => 0,
      ),
    ),
  );
  for (const r of stalledResults) {
    if (r.status === 'fulfilled') stalledJobs += r.value;
  }

  return { queues, stalledJobs, checkedAt: new Date().toISOString() };
}

export async function getFailedJobs(
  queueName: string,
  start = 0,
  end = 49,
): Promise<ExecutionDiagnostic[]> {
  const queue = QUEUE_BY_NAME.get(queueName);
  if (!queue) throw new Error(`Unknown queue: ${queueName}`);

  const jobs = await queue.getFailed(start, end);
  return jobs.map(jobToDiagnostic);
}

export async function retryJob(queueName: string, jobId: string): Promise<void> {
  const queue = QUEUE_BY_NAME.get(queueName);
  if (!queue) throw new Error(`Unknown queue: ${queueName}`);

  const job = await Job.fromId(queue, jobId);
  if (!job) throw new Error(`Job ${jobId} not found in queue ${queueName}`);

  await job.retry('failed');
  logger.info('queue-diagnostics: retried job', { queue: queueName, jobId });
}

export async function drainQueue(queueName: string): Promise<void> {
  const queue = QUEUE_BY_NAME.get(queueName);
  if (!queue) throw new Error(`Unknown queue: ${queueName}`);
  await queue.drain();
  logger.warn('queue-diagnostics: drained queue', { queue: queueName });
}

export async function pauseQueue(queueName: string): Promise<void> {
  const queue = QUEUE_BY_NAME.get(queueName);
  if (!queue) throw new Error(`Unknown queue: ${queueName}`);
  await queue.pause();
  logger.warn('queue-diagnostics: paused queue', { queue: queueName });
}

export async function resumeQueue(queueName: string): Promise<void> {
  const queue = QUEUE_BY_NAME.get(queueName);
  if (!queue) throw new Error(`Unknown queue: ${queueName}`);
  await queue.resume();
  logger.info('queue-diagnostics: resumed queue', { queue: queueName });
}

export async function getJobDiagnostic(
  queueName: string,
  jobId: string,
): Promise<ExecutionDiagnostic> {
  const queue = QUEUE_BY_NAME.get(queueName);
  if (!queue) throw new Error(`Unknown queue: ${queueName}`);
  const job = await Job.fromId(queue, jobId);
  if (!job) throw new Error(`Job ${jobId} not found in queue ${queueName}`);
  return jobToDiagnostic(job);
}

function jobToDiagnostic(job: Job): ExecutionDiagnostic {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = job.data as any;
  return {
    jobId:         job.id ?? 'unknown',
    queue:         job.queueName,
    userId:        typeof data?.userId === 'number' ? data.userId : undefined,
    marketplaceId: typeof data?.marketplaceId === 'string' ? data.marketplaceId : undefined,
    state:         job.finishedOn ? (job.failedReason ? 'failed' : 'completed') : 'active',
    attempts:      job.attemptsMade,
    durationMs:    job.finishedOn && job.processedOn
      ? job.finishedOn - job.processedOn
      : undefined,
    failReason:    job.failedReason ?? undefined,
    createdAt:     job.timestamp,
    processedAt:   job.processedOn ?? undefined,
    finishedAt:    job.finishedOn  ?? undefined,
  };
}
