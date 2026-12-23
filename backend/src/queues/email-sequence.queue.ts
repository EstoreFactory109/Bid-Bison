import { Queue } from 'bullmq';
import { trackQueue } from '../lib/bullmq-lifecycle.js';
import { redisConnection } from './redis.js';
import { logger } from '../utils/logger.js';

export const EMAIL_SEQUENCE_QUEUE = 'email-sequence';

// Unix-ms day constant shared by the enqueue site (auth.service.ts / user-setting.service.ts)
// and the worker's fire-time gating logic, so both sides agree on delay math.
export const DAY_MS = 24 * 60 * 60 * 1000;

export type EmailJobData = {
  type:
    // Legacy — never enqueued after this deploy, kept so any already-queued
    // (pre-deploy) delayed jobs still process correctly. Do not delete the
    // corresponding worker cases until confirmed drained (see worker file header).
    | 'signup-check'
    | 'followup'
    // Current lifecycle sequence (Stages 1-6 of the signup-to-activation spec)
    | 'email1-connect-nudge'
    | 'email2-trust-objection'
    | 'email3-live-call-offer'
    | 'email4-final-nudge'
    | 'email5-connected-insight'
    | 'email6-inactive-login'
    | 'data-arrived'
    | 'first-analysis-failed'
    | 'weekly-performance'
    | 'alert'
    | 'otp-reminder'
    // Billing: fired from the Stripe customer.subscription.trial_will_end webhook
    | 'trial-ending'
    // One-shot, to a seller on a trial, after the AI's first finished check.
    | 'ai-first-check'
    // Autopilot told the seller something it did by itself: the spend safety check started or
    // ended, or the monthly budget ran out (autopilot.service applySafety, budget-pacer).
    | 'autopilot-notice'
    // Sent to the user once the whole onboarding backfill has landed — the
    // follow-up to data-arrived for accounts too large to finish in one pass.
    | 'integration-complete'
    // ── Team-facing: delivered to NOTIFY_EMAILS, never to the user ───────────
    // One-shot, ~48h after signup, when there is still no card on file.
    | 'card-not-connected'
    // End-of-day roll-up of accounts to chase. Carries no user — the
    // userId/email/name fields below are unused (and empty) for this type.
    | 'ops-daily-digest'
    // Weekly AI progress report (PDF) to the team (services/ai-progress-report.service.ts). Carries no user.
    | 'ai-weekly-progress'
    // Hourly: sends the saved PPC audit reports that are due (services/scheduled-report.service.ts). Carries no user.
    | 'scheduled-reports-sweep';
  userId: string;
  email: string;
  name: string;
  dbName?: string;
  followupNumber?: 1 | 2 | 3;
  alertType?: string;
  alertMessage?: string;
  marketplaceId?: string;
  /** trial-ending: days between now and trial_end. */
  trialDaysLeft?: number;
  /** trial-ending: whether a card is already on file (changes the copy + subject). */
  hasPaymentMethod?: boolean;
  /** ai-first-check: counts from that first check, as the email states them. */
  aiCheck?: { seen: number; left_alone: number; adjusted: number; measuring: number };
  /** autopilot-notice: the words of the email, written by the service that acted. */
  autopilotNotice?: AutopilotNotice;
};

/** One Autopilot email to the seller: plain sentences, rendered by sendAutopilotNoticeEmail. */
export interface AutopilotNotice {
  /** Admin Email Logs name. */
  logAs: string;
  subject: string;
  heading: string;
  paragraphs: string[];
}

export const emailSequenceQueue = trackQueue(new Queue<EmailJobData>(EMAIL_SEQUENCE_QUEUE, {
  connection: redisConnection,
  defaultJobOptions: {
    removeOnComplete: { count: 200 },
    removeOnFail:    { count: 200 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 60_000 },
  },
}));

/**
 * Queue an Autopilot email to a seller (the worker reads their address and honours an
 * unsubscribe, like alert emails). `jobId` makes a repeat call a no-op. Best-effort: never throws.
 */
export async function queueAutopilotNotice(userId: string, notice: AutopilotNotice, jobId: string): Promise<void> {
  try {
    await emailSequenceQueue.add('autopilot-notice', { type: 'autopilot-notice', userId, email: '', name: '', autopilotNotice: notice }, { jobId });
  } catch (err) {
    logger.warn(`queueAutopilotNotice: failed to enqueue for userId=${userId}: ${(err as Error).message}`);
  }
}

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
