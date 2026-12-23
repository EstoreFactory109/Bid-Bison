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
import { removeTableContaining } from '../services/email-template.service.js';

export type LifecycleCategory = 'marketing' | 'account' | 'transactional';
export type LifecycleSender = 'team' | 'jimi';
export type LifecycleEvent =
  | 'signed_up' | 'apis_connected' | 'audit_ready' | 'card_added'
  | 'cancel_requested' | 'cancel_finalised' | 'cancel_reason_submitted' | 'reactivated'
  | 'support_request';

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
  /** The run's lifecycle_flow_state.data — flow 4 times emails off cancel_date and the reason click. */
  data?: Record<string, unknown> | null;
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
   * Copy that must be checked against the product before it may go out (the
   * spec's "placeholders — match them before launch"). Held with this reason
   * until the email's key is listed in LIFECYCLE_APPROVED_EMAILS.
   */
  approvalRequired?: string;
  /**
   * The email is due but its data is not in yet (flow 3 email 03 waits for week
   * 1's reports). Returns why, to wait — nothing is logged and the next tick
   * asks again — or null when ready. After `maxWaitDays` past the due time the
   * email is skipped instead.
   */
  notReadyIf?: (facts: LifecycleFacts) => string | null;
  maxWaitDays?: number;
  /** A variant of the template to send instead, chosen from the facts. */
  transform?: (facts: LifecycleFacts) => ((html: string) => string) | null;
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
      // Quotes a real recent first audit of another account (example_* fields);
      // held until at least one exists. Never invented figures.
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
// then". True when checkout collects the card (TRIAL_PERIOD_DAYS, 14, starts
// there). In no-card mode the user is already on the trial they got at signup
// (NO_CARD_TRIAL_DAYS, on Starter), so those sentences — the spec's "if billing
// works differently, the same sentence needs changing" — are swapped for ones
// that name the trial's real end date.
export function noCardTrialCopy(html: string): string {
  return html
    .replace(
      "Your 14 day free trial starts then, and you won't be charged until it ends. Cancel any time before that and you pay nothing.",
      "You're already on your free trial until {{trial_end}}, and you won't be charged before it ends. Cancel any time before that and you pay nothing.",
    )
    .replace('Nothing is charged for 14 days.', 'Nothing is charged before your trial ends on {{trial_end}}.')
    .replace('Start my free trial', 'Add my card');
}

/** The same, for when the trial's end date is not known: the date is left out, not guessed. */
export function noCardTrialCopyUndated(html: string): string {
  return noCardTrialCopy(html)
    .replace("You're already on your free trial until {{trial_end}}, and", "You're already on your free trial, and")
    .replace('Nothing is charged before your trial ends on {{trial_end}}.', 'Nothing is charged before your trial ends.');
}

const trialCopy = (f: LifecycleFacts) =>
  f['collect_card'] === false ? (f['trial_end_known'] === true ? noCardTrialCopy : noCardTrialCopyUndated) : null;

/**
 * Emails whose whole point is something that does not exist yet are hidden —
 * skipped, so the rest of the flow carries on exactly as if they were not in
 * it — rather than held. Each one comes back by deleting its line here.
 */
export const HIDDEN_UNTIL: Record<string, string> = {
  flow3_email07:  'hidden until annual plans can be bought',
  flow4_email03a: 'hidden until annual plans can be bought (the price-reason offer)',
  flow4_email06:  'hidden until a free-month win-back offer is approved',
};
const hidden = (key: string) => () => HIDDEN_UNTIL[key] ?? null;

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
      transform: trialCopy,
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
      transform: trialCopy,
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
      transform: trialCopy,
    },
    {
      key: 'flow2_email05',
      file: 'flow-2/05-flat-fee-savings.html',
      dueAt: atNine(8),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      transform: trialCopy,
      skipIf: (f) =>
        f['over_threshold'] === false
          ? 'spends under the percentage tools\' threshold'
          : notPositive(f['yearly_savings']) ? 'BidBison would not save this account money' : null,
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
      transform: trialCopy,
    },
  ],
};

// ─── Flow 3: card added (onboarding) ──────────────────────────────────────────
// Entry card_added (card on file + automation on), once per account. Exit when
// the user cancels or the subscription ends. Paused while a payment has failed
// or the Amazon connection is down.

/**
 * Flow 3 email 03's "honest version for a flat or bad week" (from the comment in
 * the template): the headline stat table gives way to one plain sentence.
 */
export function honestFirstWeek(html: string): string {
  const at = html.indexOf('{{saved_week1}}');
  const start = at === -1 ? -1 : html.lastIndexOf('<table', at);
  const end = at === -1 ? -1 : html.indexOf('</table>', at);
  if (start === -1 || end === -1) return html;
  const sentence =
    '<p style="margin:0 0 16px;font-family:Helvetica, Arial, sans-serif;font-size:16px;line-height:1.6;color:#1E2A32;">' +
    'Week one was mostly clean up. eStore Factory made {{bid_changes_week1}} adjustments, and results usually show in ' +
    'weeks two to four as budget moves to what converts.</p>';
  return html.slice(0, start) + sentence + html.slice(end + '</table>'.length);
}

const FLOW_3: LifecycleFlowDef = {
  flow: 3,
  name: 'Onboard',
  entryEvent: 'card_added',
  emails: [
    {
      key: 'flow3_email01',
      file: 'flow-3/01-now-managing.html',
      dueAt: (ctx) => ctx.enteredAt,
      category: 'marketing',
      sender: 'team',
      countsTowardCap: false,
    },
    {
      key: 'flow3_email02',
      file: 'flow-3/02-pick-your-preset.html',
      dueAt: atNine(2),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
    },
    {
      // "+7 days, on week1_data_ready", and the user's first weekly report.
      key: 'flow3_email03',
      file: 'flow-3/03-first-week.html',
      dueAt: atNine(7),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      notReadyIf: (f) => (f['week1_data_ready'] === true ? null : 'week 1 reports are not in yet'),
      maxWaitDays: 6,
      transform: (f) => (f['week1_honest'] === true ? honestFirstWeek : null),
    },
    {
      key: 'flow3_email04',
      file: 'flow-3/04-three-settings.html',
      dueAt: atNine(14),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
    },
    {
      // Cross sell — sent to every seller (there is no SellerQI customer list to check).
      key: 'flow3_email05',
      file: 'flow-3/05-sellerqi.html',
      dueAt: atNine(21),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
    },
    {
      // Cross sell — FBA sellers only (Refunzo recovers FBA reimbursements).
      key: 'flow3_email06',
      file: 'flow-3/06-refunzo.html',
      dueAt: atNine(30),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      holdIf: (f) => (f['uses_fba'] === null ? 'could not check whether the seller uses FBA' : null),
      skipIf: (f) => (f['uses_fba'] === false ? 'seller does not use FBA' : null),
    },
    {
      key: 'flow3_email07',
      file: 'flow-3/07-annual.html',
      dueAt: atNine(45),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      // Annual price is set (monthly × 10, 2 months free); buying it is not yet.
      skipIf: (f) =>
        hidden('flow3_email07')() ??
        (f['on_monthly_plan'] === false ? 'already on an annual plan'
          : notPositive(f['saved_to_date']) ? 'nothing saved yet to point to' : null),
    },
    {
      key: 'flow3_email08',
      file: 'flow-3/08-referral.html',
      dueAt: atNine(60),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      skipIf: () => 'the referral program is not live',
    },
    {
      key: 'flow3_email09',
      file: 'flow-3/09-review.html',
      dueAt: atNine(75),
      category: 'marketing',
      sender: 'jimi',
      countsTowardCap: true,
      skipIf: (f) =>
        notPositive(f['saved_to_date']) ? 'nothing saved yet to point to'
          : f['recent_support_request'] === true ? 'asked support for help in the last two weeks' : null,
    },
  ],
};

// ─── Flow 4: cancellation ─────────────────────────────────────────────────────
// Email 04 ("since you left") is not sent: data stops being read once a seller
// cancels, by decision. Entry cancel_requested (the in-app cancel — which already counts on its own;
// no email ever has to be answered for it to take effect). Exit reactivated,
// checked before every send. Emails 01-03 run from the cancel request, 04-06
// from cancel_date, the day the paid period ends.

/** The reasons email 02 offers, as its links label them. */
export const CANCEL_REASONS = {
  price:   "It's too expensive for me right now",
  results: "I didn't see the results I wanted",
  complex: 'It was too complicated to set up or use',
  no_need: "I don't need it anymore",
  other:   'Something else',
} as const;
export type CancelReason = keyof typeof CANCEL_REASONS;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** cancel_date + `days`, 09:00 local. Falls back to the cancel request if cancel_date is missing. */
const afterCancelDate = (days: number) => (ctx: ScheduleContext) =>
  localTimeDaysAfter(num(ctx.data?.['cancel_date']) ?? ctx.enteredAt, days, SEND_HOUR, ctx.timeZone);

/**
 * Emails 03a-03d go 09:00 the day after the reason click. With no click they
 * fall due alongside 04 and are skipped there, so the flow can still finish.
 */
const dayAfterReason = (ctx: ScheduleContext) => {
  const reasonAt = num(ctx.data?.['reason_at']);
  return reasonAt !== null ? localTimeDaysAfter(reasonAt, 1, SEND_HOUR, ctx.timeZone) : afterCancelDate(7)(ctx);
};

const onlyForReason = (reason: CancelReason) => (f: LifecycleFacts) =>
  f['cancel_reason_key'] === reason ? null : `cancel reason is not "${reason}"`;

const notForNoNeed = (f: LifecycleFacts) =>
  f['cancel_reason_key'] === 'no_need' ? 'skipped for a "no longer needed" cancellation' : null;

/**
 * Email 01's variant: the pause option always comes out (the product has no
 * pause — spec: "if pause doesn't exist yet, remove that option block"), and the
 * results block too when there is nothing true to put in it (spec: "remove the
 * stat block if saved_to_date is zero"), together with the sentence introducing it.
 */
export function beforeYouGoVariant(showStats: boolean): (html: string) => string {
  return (html) => {
    let out = removeTableContaining(html, '{{pause_url}}');
    if (!showStats) {
      out = removeTableContaining(out, '{{saved_to_date}}').replace(
        "Before it goes through on {{cancel_date}}, here's what eStore Factory has done in your account since you started.",
        'It goes through on {{cancel_date}}.',
      );
    }
    return out;
  };
}

const FLOW_4: LifecycleFlowDef = {
  flow: 4,
  name: 'Cancel',
  entryEvent: 'cancel_requested',
  emails: [
    {
      key: 'flow4_email01',
      file: 'flow-4/01-before-you-go.html',
      dueAt: (ctx) => ctx.enteredAt,
      category: 'marketing',
      sender: 'team',
      countsTowardCap: false,
      transform: (f) => beforeYouGoVariant(f['show_stats'] === true),
    },
    {
      // On cancel_finalised: the confirm click in 01, or 24 hours after the request.
      key: 'flow4_email02',
      file: 'flow-4/02-cancellation-confirmed.html',
      dueAt: (ctx) => num(ctx.data?.['finalised_at']) ?? ctx.enteredAt + 24 * 3600,
      category: 'transactional',
      sender: 'team',
      countsTowardCap: false,
    },
    {
      key: 'flow4_email03a',
      file: 'flow-4/03a-reason-price.html',
      dueAt: dayAfterReason,
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      // Offer: the annual plan, 2 months free — hidden until it can be bought.
      skipIf: (f) => onlyForReason('price')(f) ?? hidden('flow4_email03a')(),
    },
    {
      key: 'flow4_email03b',
      file: 'flow-4/03b-reason-results.html',
      dueAt: dayAfterReason,
      category: 'marketing',
      sender: 'jimi',
      countsTowardCap: true,
      skipIf: onlyForReason('results'),
    },
    {
      key: 'flow4_email03c',
      file: 'flow-4/03c-reason-complex.html',
      dueAt: dayAfterReason,
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      skipIf: onlyForReason('complex'),
    },
    {
      key: 'flow4_email03d',
      file: 'flow-4/03d-reason-no-need.html',
      dueAt: dayAfterReason,
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      skipIf: onlyForReason('no_need'),
    },
    {
      key: 'flow4_email05',
      file: 'flow-4/05-we-listened.html',
      dueAt: afterCancelDate(30),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      skipIf: (f) => notForNoNeed(f) ?? (f['reason_reply'] ? null : 'no tailored answer for their reason'),
    },
    {
      key: 'flow4_email06',
      file: 'flow-4/06-month-on-us.html',
      dueAt: afterCancelDate(60),
      category: 'marketing',
      sender: 'team',
      countsTowardCap: true,
      skipIf: hidden('flow4_email06'),
    },
  ],
};

export const LIFECYCLE_FLOWS: Readonly<Record<number, LifecycleFlowDef>> = {
  1: FLOW_1,
  2: FLOW_2,
  3: FLOW_3,
  4: FLOW_4,
};

/** Email keys whose placeholder copy has been checked (LIFECYCLE_APPROVED_EMAILS). */
export function isEmailApproved(key: string): boolean {
  return (process.env['LIFECYCLE_APPROVED_EMAILS'] ?? '').split(',').map((k) => k.trim()).includes(key);
}

// ─── Flow 5: the weekly report ────────────────────────────────────────────────
// Not a flow a user is "in" — it runs alongside flow 3 for every account that
// reached card_added — so it has no entry in LIFECYCLE_FLOWS; see
// lifecycle-weekly.service.ts. Monday 08:00 local, covering Monday to Sunday.
export const WEEKLY_REPORT_FLOW = 5;

export const WEEKLY_REPORT = {
  /** utm_campaign and the X-BidBison-Email header; each week logs as `${key}_${monday}`. */
  key: 'flow5_weekly',
  goodWeek: 'flow-5/01-weekly-report-good-week.html',
  toughWeek: 'flow-5/02-weekly-report-tough-week.html',
  slots: {
    1: 'flow-5/rotating-slots/slot-1-feature-tip.html',
    2: 'flow-5/rotating-slots/slot-2-sellerqi.html',
    3: 'flow-5/rotating-slots/slot-3-refunzo.html',
    4: 'flow-5/rotating-slots/slot-4-referral.html',
    5: 'flow-5/rotating-slots/slot-5-case-study.html',
  } as Record<1 | 2 | 3 | 4 | 5, string>,
  sendHour: 8,
  /** A report not out within this long after Monday 08:00 is skipped, not sent late. */
  sendWindowHours: 24,
  /** "The first Monday that's at least 5 days after email 03." */
  startGapDays: 5,
  /** Spec starting point — tune after a month of real data. */
  toughWeekPercent: 10,
} as const;

/** Every flow: what runs when LIFECYCLE_FLOWS is not set. */
const ALL_FLOWS = [...Object.keys(LIFECYCLE_FLOWS).map(Number), WEEKLY_REPORT_FLOW];

/**
 * Flows switched on. LIFECYCLE_FLOWS unset → all of them, like the app's other
 * emails. A list ("1,2") runs only those; "off" (or empty) runs none — the kill
 * switch. Read per call so a test can stub the env.
 */
export function enabledLifecycleFlows(): Set<number> {
  const raw = process.env['LIFECYCLE_FLOWS'];
  if (raw === undefined) return new Set(ALL_FLOWS);
  const flows = new Set<number>();
  for (const part of raw.split(',')) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && (LIFECYCLE_FLOWS[n] || n === WEEKLY_REPORT_FLOW)) flows.add(n);
  }
  return flows;
}

export function isLifecycleFlowEnabled(flow: number): boolean {
  return enabledLifecycleFlows().has(flow);
}
