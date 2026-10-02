/**
 * Lifecycle email flows — the send schedule from "BidBison Lifecycle Emails:
 * Developer Spec". One entry per email: which template, when it is due, which
 * unsubscribe category it belongs to and who signs it.
 *
 * Off by default. LIFECYCLE_FLOWS lists the flows that are live, e.g. "1" or
 * "1,2". A flow that is not listed is completely inert: nobody enters it, the
 * sweep ignores it, and the emails it replaces keep sending exactly as before.
 *
 * Timing rules applied here (spec section 2):
 *  - every delay counts from the flow's entry event, never from the previous email;
 *  - day-based emails go at 09:00 in the user's time zone;
 *  - an email sent the moment its entry event happens does not count toward the
 *    one-lifecycle-email-per-day limit — otherwise "send immediately" and "+4
 *    hours" (flow 1 emails 01 and 02) could never both hold.
 */

import { hoursAfterOutsideQuiet, localTimeDaysAfter } from '../utils/lifecycle-time.util.js';

export type LifecycleCategory = 'marketing' | 'account' | 'transactional';
export type LifecycleSender = 'team' | 'jimi';
export type LifecycleEvent = 'signed_up' | 'apis_connected' | 'audit_ready' | 'card_added';

/**
 * Raw values an email's send condition is judged on (numbers before they are
 * formatted into merge fields). A value of null means unknown — the email is
 * then held for its missing field rather than skipped.
 */
export type LifecycleFacts = Record<string, number | string | boolean | null | undefined>;

export interface ScheduleContext {
  /** lifecycle_flow_state.entered_at — Unix seconds. */
  enteredAt: number;
  /** The user's IANA time zone. */
  timeZone: string;
}

export interface LifecycleEmailDef {
  /** `flow1_email02` — log key and utm_campaign. */
  key: string;
  /** Path under backend/email-templates/. */
  file: string;
  dueAt(ctx: ScheduleContext): number;
  category: LifecycleCategory;
  sender: LifecycleSender;
  countsTowardCap: boolean;
  /**
   * When set the email is never sent — it is logged as skipped with this
   * reason and the rest of the flow carries on (spec rule 8).
   */
  blockedReason?: string;
  /**
   * The spec's per-email condition. Returns why the email should be skipped,
   * or null to send. A skipped email is final and does not move the schedule.
   */
  skipIf?: (facts: LifecycleFacts) => string | null;
  /**
   * Like skipIf, but the email is logged as held: it is not wrong to send, it
   * is waiting on something we have to supply (copy, a decision).
   */
  holdIf?: (facts: LifecycleFacts) => string | null;
}

export interface LifecycleFlowDef {
  flow: number;
  name: string;
  entryEvent: LifecycleEvent;
  emails: LifecycleEmailDef[];
}

const SEND_HOUR = 9;

const atNine = (days: number) => (ctx: ScheduleContext) =>
  localTimeDaysAfter(ctx.enteredAt, days, SEND_HOUR, ctx.timeZone);

// ─── Flow 1: signed up, APIs not connected ────────────────────────────────────
// Entry signed_up. Exit apis_connected (both APIs + an ads profile), checked
// before every send by the sweep.
const FLOW_1: LifecycleFlowDef = {
  flow: 1,
  name: 'Connect',
  entryEvent: 'signed_up',
  emails: [
    {
      key: 'flow1_email01',
      file: 'flow-1/01-welcome-connect.html',
      dueAt: (ctx) => ctx.enteredAt,
      category: 'marketing',
      sender: 'team',
      countsTowardCap: false,
    },
    {
      // The one exception to 09:00: exactly +4h, unless that falls between
      // 22:00 and 07:00 local, then 09:00.
      key: 'flow1_email02',
      file: 'flow-1/02-stuck-on-connection.html',
      dueAt: (ctx) => hoursAfterOutsideQuiet(ctx.enteredAt, 4, ctx.timeZone),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
    },
    {
      key: 'flow1_email03',
      file: 'flow-1/03-is-it-safe.html',
      dueAt: atNine(1),
      category: 'marketing',
      sender: 'jimi',
      countsTowardCap: true,
    },
    {
      key: 'flow1_email04',
      file: 'flow-1/04-what-bidbison-finds.html',
      dueAt: atNine(3),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      // The template still carries the example audit figures. The spec forbids
      // sending invented numbers; remove this line once real anonymised ones
      // are in the file.
      blockedReason: 'awaiting real anonymised audit figures in the template',
    },
    {
      key: 'flow1_email05',
      file: 'flow-1/05-setup-call.html',
      dueAt: atNine(5),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
    },
    {
      key: 'flow1_email06',
      file: 'flow-1/06-breakup.html',
      dueAt: atNine(8),
      category: 'marketing',
      sender: 'jimi',
      countsTowardCap: true,
    },
  ],
};

// ─── Flow 2: APIs connected, card not added ───────────────────────────────────
// Entry audit_ready (the first sync and audit are done — email 01 needs the
// numbers). Exit card_added: a card on file AND automation switched on.
const notPositive = (n: unknown) => typeof n === 'number' && n <= 0;

// Emails 01, 03, 04, 05 and 07 say "add your card — your 14 day free trial starts
// then". True when checkout collects the card (the 14-day trial starts there);
// false in no-card mode, where the user is already 90 days into a trial they
// started at signup. Spec: "if billing works differently, the same sentence needs
// changing in emails 01, 03, 04, 05 and 07" — until it is, hold rather than send it.
const trialCopyNeedsCardMode = (f: LifecycleFacts) =>
  f['collect_card'] === false ? 'trial copy assumes card-at-checkout billing; no-card mode is on' : null;

const FLOW_2: LifecycleFlowDef = {
  flow: 2,
  name: 'Convert',
  entryEvent: 'audit_ready',
  emails: [
    {
      // On audit_ready, any time of day.
      key: 'flow2_email01',
      file: 'flow-2/01-audit-ready.html',
      dueAt: (ctx) => ctx.enteredAt,
      category: 'marketing',
      sender: 'team',
      countsTowardCap: false,
      holdIf: trialCopyNeedsCardMode,
    },
    {
      key: 'flow2_email02',
      file: 'flow-2/02-worst-keyword.html',
      dueAt: atNine(2),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      skipIf: (f) => (f['worst_keyword'] ? null : 'no zero-sale keyword in the audit'),
    },
    {
      key: 'flow2_email03',
      file: 'flow-2/03-running-loss.html',
      dueAt: atNine(4),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      holdIf: trialCopyNeedsCardMode,
      skipIf: (f) => (notPositive(f['est_loss']) ? 'estimated loss is not above zero' : null),
    },
    {
      // The labelled-example version. 04-case-study-real-version.html replaces
      // it once a real, permissioned case study exists.
      key: 'flow2_email04',
      file: 'flow-2/04-the-math.html',
      dueAt: atNine(6),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      holdIf: trialCopyNeedsCardMode,
    },
    {
      key: 'flow2_email05',
      file: 'flow-2/05-flat-fee-savings.html',
      dueAt: atNine(8),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      holdIf: trialCopyNeedsCardMode,
      skipIf: (f) => (notPositive(f['yearly_savings']) ? 'BidBison would not save this account money' : null),
    },
    {
      key: 'flow2_email06',
      file: 'flow-2/06-founder-questions.html',
      dueAt: atNine(11),
      category: 'marketing',
      sender: 'jimi',
      countsTowardCap: true,
    },
    {
      key: 'flow2_email07',
      file: 'flow-2/07-final-recap.html',
      dueAt: atNine(14),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      holdIf: trialCopyNeedsCardMode,
    },
  ],
};

export const LIFECYCLE_FLOWS: Readonly<Record<number, LifecycleFlowDef>> = {
  1: FLOW_1,
  2: FLOW_2,
};

/** Flows switched on by LIFECYCLE_FLOWS. Read per call so a test can stub the env. */
export function enabledLifecycleFlows(): Set<number> {
  const raw = process.env['LIFECYCLE_FLOWS'] ?? '';
  const flows = new Set<number>();
  for (const part of raw.split(',')) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && LIFECYCLE_FLOWS[n]) flows.add(n);
  }
  return flows;
}

export function isLifecycleFlowEnabled(flow: number): boolean {
  return enabledLifecycleFlows().has(flow);
}
