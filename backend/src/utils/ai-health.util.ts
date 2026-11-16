/**
 * What counts as a problem on the admin AI health page and in the daily team alert, from one
 * account-and-marketplace row of facts. Pure, for the tests.
 */

import { DATA_STALE_DAYS, CHECK_EVERY_DAYS } from './ai-check.util.js';

export interface AiHealthFacts {
  /** Newest SP/SB/SD report day, YYYY-MM-DD, null when there is none. */
  data_through: string | null;
  today: string;
  active_strategies: number;
  /** Active AI strategies with no rules inside. */
  empty_strategies: number;
  /** Campaigns held by two or more active AI strategies. */
  overlapping_campaigns: number;
  /** Unix seconds of the last finished scheduled check, null when there is none. */
  last_check_at: number | null;
  /** Unix seconds of a failed check newer than the last finished one. */
  last_failed_at: number | null;
  /** AI bid changes sent to Amazon in the last 7 days, and how many Amazon refused. */
  sent_7d: number;
  refused_7d: number;
  top_refusal: string | null;
  /** Advertising connection flagged for reconnect, and why. */
  reconnect_reason: string | null;
  /** users.autopilot_status: auto / suggest / paused / null. */
  autopilot_status: string | null;
  /** Autopilot paused itself (circuit breaker) rather than by the seller. */
  breaker_paused: boolean;
  /** Judged changes (bid_outcomes), with too-few-click flats left out. */
  worked: number;
  flat: number;
  worse: number;
}

export interface AiHealthProblem { level: 'error' | 'warn'; text: string }

/** Refusal share above this, with at least REFUSAL_MIN_SENT changes, is a problem. */
export const REFUSAL_ALERT_SHARE = 0.1;
export const REFUSAL_MIN_SENT = 10;
/** A success rate under this, over at least RATE_MIN_JUDGED verdicts, is worth a look. */
export const LOW_SUCCESS_RATE = 0.2;
export const RATE_MIN_JUDGED = 20;

const daysBetween = (a: string, b: string): number =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export function problemsOf(f: AiHealthFacts, nowSec: number): AiHealthProblem[] {
  const out: AiHealthProblem[] = [];
  if (f.reconnect_reason) {
    out.push({ level: 'error', text: `Amazon Advertising needs reconnecting (${f.reconnect_reason}).` });
  }
  if (!f.data_through) out.push({ level: 'error', text: 'No advertising report data at all.' });
  else if (daysBetween(f.data_through, f.today) > DATA_STALE_DAYS) {
    out.push({ level: 'error', text: `Report data stopped on ${f.data_through}.` });
  }
  if (f.active_strategies > 0) {
    const due = (CHECK_EVERY_DAYS + 1) * 86_400;
    if (!f.last_check_at) out.push({ level: 'warn', text: 'No finished AI check yet.' });
    else if (nowSec - f.last_check_at > due) {
      out.push({ level: 'error', text: `No finished AI check for ${Math.floor((nowSec - f.last_check_at) / 86_400)} days.` });
    }
  }
  if (f.last_failed_at) out.push({ level: 'error', text: 'The last AI check failed.' });
  if (f.sent_7d >= REFUSAL_MIN_SENT && f.refused_7d / f.sent_7d > REFUSAL_ALERT_SHARE) {
    const pct = Math.round((f.refused_7d / f.sent_7d) * 100);
    out.push({ level: 'error', text: `Amazon refused ${f.refused_7d} of ${f.sent_7d} AI bid changes (${pct}%) in 7 days${f.top_refusal ? `: "${f.top_refusal}"` : ''}.` });
  }
  if (f.empty_strategies > 0) out.push({ level: 'error', text: `${f.empty_strategies} active AI strateg${f.empty_strategies === 1 ? 'y has' : 'ies have'} no rules inside.` });
  if (f.overlapping_campaigns > 0) {
    out.push({ level: 'warn', text: `${f.overlapping_campaigns} campaign${f.overlapping_campaigns === 1 ? ' is' : 's are'} in two or more active AI strategies.` });
  }
  if ((f.autopilot_status === 'auto' || f.autopilot_status === 'suggest') && f.active_strategies === 0) {
    out.push({ level: 'warn', text: 'Autopilot is on but nothing is running yet (no plan applied).' });
  }
  if (f.breaker_paused) out.push({ level: 'warn', text: 'Autopilot paused itself (spend jumped with a worse ACoS).' });
  const judged = f.worked + f.flat + f.worse;
  if (judged >= RATE_MIN_JUDGED && f.worked / judged < LOW_SUCCESS_RATE) {
    out.push({ level: 'warn', text: `Only ${f.worked} of ${judged} judged AI changes worked (${Math.round((f.worked / judged) * 100)}%).` });
  }
  return out;
}

/** Errors first, then warnings, then accounts by name. */
export function sortRows<T extends { problems: AiHealthProblem[]; name: string }>(rows: T[]): T[] {
  const rank = (r: T) => (r.problems.some((p) => p.level === 'error') ? 0 : r.problems.length ? 1 : 2);
  return [...rows].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
