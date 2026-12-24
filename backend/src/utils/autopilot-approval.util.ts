/**
 * autopilot-approval.util.ts — what an "Ask me first" seller has waiting for their OK, and the
 * words we use to tell them. Pure: the reads live in services/autopilot-approval.service.ts.
 *
 * Until Dec 2026 a staged plan only wrote a diary line, so a seller who never opened the
 * Autopilot page never learnt that Autopilot was waiting for them (Yings, Sameera: plans staged
 * for weeks, nothing running). One rule decides "waiting" for every surface: the page banner
 * (statusOf), the header pill and corner panel (ai-activity summary), the emails and the
 * weekly summary.
 */
import type { AutopilotNotice } from '../queues/email-sequence.queue.js';

/** A staged plan nobody has looked at gets one reminder email this many days after it was staged. */
export const REMIND_AFTER_DAYS = 3;

/** Diary kind written when the reminder is sent: the latch that keeps it to one per plan. */
export const APPROVAL_REMINDER_KIND = 'approval_reminder';

export type PacerAction = 'pace' | 'floor' | 'pause';

export interface PlanWaiting {
  id: number;
  /** Campaigns the plan would change; null when the plan's JSON could not be read. */
  campaigns: number | null;
  /** Unix seconds the plan was staged (created when the staged time is missing). */
  since: number;
}

export interface BudgetWaiting {
  action: PacerAction;
  message: string;
}

export interface ApprovalWaiting {
  plan: PlanWaiting | null;
  budget: BudgetWaiting | null;
}

/** The plan banner's rule: Autopilot on "Ask me first", not paused, newest plan staged. */
export function planAwaitsApproval(
  settings: { mode: string; paused_at: number | null } | null | undefined,
  plan: { status: string } | null | undefined,
): boolean {
  return !!settings && settings.mode === 'suggest' && settings.paused_at == null && plan?.status === 'staged';
}

/**
 * The monthly budget pacer's open question, read from its last diary line: only while the
 * pacer asks ("Ask me first" and live), the line asked something, and it is this month's.
 */
export function budgetWaitingOf(
  asks: boolean,
  lastDetail: { message?: string; asks?: boolean; action?: PacerAction; month?: string } | null,
  month: string,
): BudgetWaiting | null {
  return asks && lastDetail?.asks && lastDetail.action && lastDetail.month === month
    ? { action: lastDetail.action, message: lastDetail.message ?? '' }
    : null;
}

/** Nothing waiting is null, so a caller can test the whole thing at once. */
export function approvalOf(plan: PlanWaiting | null, budget: BudgetWaiting | null): ApprovalWaiting | null {
  return plan || budget ? { plan, budget } : null;
}

/** The reminder is due once, REMIND_AFTER_DAYS after staging. */
export function reminderDue(plan: PlanWaiting, nowSec: number, alreadyReminded: boolean): boolean {
  return !alreadyReminded && nowSec - plan.since >= REMIND_AFTER_DAYS * 86_400;
}

const campaignsText = (n: number | null): string =>
  n == null ? 'your campaigns' : `${n.toLocaleString('en-US')} campaign${n === 1 ? '' : 's'}`;

/** The email sent when a plan is staged ('ready') and the one reminder after it ('reminder'). */
export function planApprovalNotice(
  kind: 'ready' | 'reminder', campaigns: number | null, marketplaceName: string, nowSec: number, since: number,
): AutopilotNotice {
  const days = Math.max(1, Math.floor((nowSec - since) / 86_400));
  const where = campaignsText(campaigns);
  return kind === 'ready'
    ? {
      logAs: 'Autopilot plan, approval needed',
      subject: `Your Autopilot plan for ${marketplaceName} is ready: approve it to start`,
      heading: 'Your Autopilot plan is ready',
      paragraphs: [
        `Autopilot has a plan for ${where} on ${marketplaceName}.`,
        'You chose "Ask me first", so nothing changes on Amazon until you approve it. Until then Autopilot is not managing these campaigns.',
        'Open the Autopilot page to review the plan, then approve or discard it.',
      ],
    }
    : {
      logAs: 'Autopilot plan, approval reminder',
      subject: `Reminder: your Autopilot plan for ${marketplaceName} is still waiting`,
      heading: 'Your Autopilot plan is still waiting',
      paragraphs: [
        `The plan Autopilot made for ${where} on ${marketplaceName} has been waiting for your approval for ${days} day${days === 1 ? '' : 's'}.`,
        'Nothing has changed on Amazon, and Autopilot is not managing these campaigns until you approve it.',
        'Open the Autopilot page to review it. If you would rather Autopilot acted without asking, switch it to "Do it for me" in Change settings.',
      ],
    };
}
