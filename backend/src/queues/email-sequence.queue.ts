import { Queue } from 'bullmq';
import { redisConnection } from './redis.js';
import { logger } from '../utils/logger.js';

export const EMAIL_SEQUENCE_QUEUE = 'email-sequence';

export type EmailJobData = {
  type: 'signup-check' | 'followup' | 'data-arrived' | 'first-analysis-failed' | 'weekly-performance' | 'alert' | 'otp-reminder';
  userId: string;
  email: string;
  name: string;
  dbName?: string;
  followupNumber?: 1 | 2 | 3;
  alertType?: string;
  alertMessage?: string;
};

export const emailSequenceQueue = new Queue<EmailJobData>(EMAIL_SEQUENCE_QUEUE, {
  connection: redisConnection,
  defaultJobOptions: {
    removeOnComplete: { count: 200 },
    removeOnFail:    { count: 200 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 60_000 },
  },
});

/**
 * Queue an alert email for a user. Call this from any worker/service when
 * an actionable alert is detected (rule triggered, budget exceeded, etc.).
 */
export async function queueAlertEmail(
  userId: string,
  email: string,
  name: string,
  alertType: string,
  alertMessage: string,
): Promise<void> {
  await emailSequenceQueue
    .add('alert', { type: 'alert', userId, email, name, alertType, alertMessage })
    .catch((err: Error) =>
      logger.warn(`queueAlertEmail: failed to enqueue for userId=${userId}: ${err.message}`),
    );
}
