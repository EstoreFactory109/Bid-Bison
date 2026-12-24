/**
 * autopilot-approval.util.ts — what an "Ask me first" seller has waiting for their OK, and the
 * words we use to tell them. Pure: the reads live in services/autopilot-approval.service.ts.
 *
 * Until Dec 2026 a staged plan only wrote a diary line, so a seller who never opened the
 * Autopilot page never learnt that Autopilot was waiting for them (Yings, Sameera: plans staged
 * for weeks, nothing running). One rule decides "waiting" for every surface: the page banner
 * (statusOf), the header pill and corner panel (ai-activity summary), the emails and the
 * weekly summary.
 *
 * While a plan waits Autopilot is not idle (Dec 2026): it cuts wasted spend (the waste guard,
 * blocking wasted search terms) and keeps the monthly budget, and raises nothing. The words
 * below say only what is really switched on (whileWaitingText).
 */
import type { AutopilotNotice } from '../queues/email-sequence.queue.js';

/**
 * Each new plan is emailed while the seller's run of unapproved plans is younger than this.
 * After it the emails stop; the weekly AI summary keeps reminding them, with what the waste
 * cuts did.
 */
export const APPROVAL_EMAIL_STOP_DAYS = 14;

export interface PlanWaiting {
  id: number;
  /** Campaigns the plan would change; null when the plan's JSON could not be read. */
  campaigns: number | null;
  /** Unix seconds the plan was staged (created when the staged time is missing). */
  since: number;
}

export interface ApprovalWaiting {
  plan: PlanWaiting;
}

/** What Autopilot does on its own while a plan waits; each part only when it is switched on. */
export interface WhileWaiting {
  /** Campaigns the waste guard cuts wasted spend on. */
  guarded: number;
  /** Search terms that waste money are blocked (the seller's "block" switch). */
  blocks: boolean;
  /** A monthly budget is set, so it is kept. */
  cap: boolean;
}

/** The plan banner's rule: Autopilot on "Ask me first", not paused, newest plan staged. */
export function planAwaitsApproval(
  settings: { mode: string; paused_at: number | null } | null | undefined,
  plan: { status: string } | null | undefined,
): boolean {
  return !!settings && settings.mode === 'suggest' && settings.paused_at == null && plan?.status === 'staged';
}

/** A new plan is emailed while the waiting run started under APPROVAL_EMAIL_STOP_DAYS ago (unknown start = now). */
export function approvalEmailDue(streakSince: number | null, nowSec: number): boolean {
  return streakSince == null || nowSec - streakSince < APPROVAL_EMAIL_STOP_DAYS * 86_400;
}

const campaignsText = (n: number | null): string =>
  n == null ? 'your campaigns' : `${n.toLocaleString('en-US')} campaign${n === 1 ? '' : 's'}`;

/**
 * One sentence: what Autopilot does until the seller approves. Shared by the email, the weekly
 * summary box and the page banner, so they never disagree.
 */
export function whileWaitingText(w: WhileWaiting | null): string {
  const parts: string[] = [];
  if (w?.guarded) parts.push(`lowers bids on keywords that get clicks but no sales (${campaignsText(w.guarded)})`);
  if (w?.blocks) parts.push('blocks search terms that waste money');
  if (w?.cap) parts.push('keeps your monthly budget');
  if (!parts.length) return 'Nothing changes on Amazon until you approve it.';
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `Until you approve it, Autopilot only ${list}. It raises no bids.`;
}

/** The email sent when a plan is staged. */
export function planApprovalNotice(campaigns: number | null, marketplaceName: string, w: WhileWaiting | null): AutopilotNotice {
  return {
    logAs: 'Autopilot plan, approval needed',
    subject: `Your Autopilot plan for ${marketplaceName} is ready: approve it to start`,
    heading: 'Your Autopilot plan is ready',
    paragraphs: [
      `Autopilot has a plan for ${campaignsText(campaigns)} on ${marketplaceName}. You chose "Ask me first", so it waits for your OK.`,
      whileWaitingText(w),
      'Open the Autopilot page to review the plan, then approve or discard it. If you would rather Autopilot acted without asking, switch it to "Do it for me" in Change settings.',
    ],
  };
}
