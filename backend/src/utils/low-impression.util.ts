/**
 * Raises for keywords that get almost no impressions (ad expert, Nov 2026): their bid is too low
 * to get traffic at all, so the cut/raise tiers (which need clicks) never touch them. Pure rules;
 * the data and the sending are in services/low-impression.service.ts.
 */

/** Fewer than this many impressions in LOW_IMPRESSION_WINDOW_DAYS is "almost none". */
/** The History name of these raises (source 'rule', source_id = the strategy). */
export const LOW_IMPRESSION_SOURCE_NAME = 'AI raise for low impressions';
export const LOW_IMPRESSION_MAX = 100;
export const LOW_IMPRESSION_WINDOW_DAYS = 14;
/** Only keywords live at least this long (a new keyword is still finding its traffic). */
export const LOW_IMPRESSION_MIN_LIVE_DAYS = 14;
/** One raise is this much. */
export const LOW_IMPRESSION_STEP_PCT = 20;
/** After this many raises with still no traffic, the keyword is marked "no traffic" and left. */
export const LOW_IMPRESSION_MAX_RAISES = 3;
/** Raises older than this are not counted towards LOW_IMPRESSION_MAX_RAISES. */
export const LOW_IMPRESSION_RAISE_LOOKBACK_DAYS = 90;
/**
 * A campaign is running out of budget when it spent at least BUDGET_LIMITED_SHARE of its daily
 * budget on BUDGET_LIMITED_DAYS or more of the last BUDGET_CHECK_DAYS: more bid would not buy
 * more traffic there, the budget would.
 */
export const BUDGET_LIMITED_SHARE = 0.9;
export const BUDGET_LIMITED_DAYS = 3;
export const BUDGET_CHECK_DAYS = 7;

/** Daily spend against the day's budget, for one campaign. */
export function isBudgetLimited(days: ReadonlyArray<{ cost: number; budget: number | null }>): boolean {
  return budgetLimitedDays(days) >= BUDGET_LIMITED_DAYS;
}

/** Days on which the campaign spent BUDGET_LIMITED_SHARE or more of that day's budget. */
export function budgetLimitedDays(days: ReadonlyArray<{ cost: number; budget: number | null }>): number {
  let limited = 0;
  for (const d of days) {
    if (d.budget != null && d.budget > 0 && d.cost >= d.budget * BUDGET_LIMITED_SHARE) limited++;
  }
  return limited;
}

export interface LowImpressionInput {
  impressions: number;
  /** Days since the keyword was first seen; null = unknown (treated as new). */
  liveDays: number | null;
  budgetLimited: boolean;
  bid: number;
  /** The highest bid allowed (strategy ceiling, account max); null = none known. */
  ceiling: number | null;
  /** Earlier low-impression raises on this keyword in the lookback. */
  priorRaises: number;
  decimals?: number;
}

export type LowImpressionDecision =
  | { action: 'raise'; bid: number }
  | { action: 'no_traffic' }
  | { action: 'skip' };

const floorTo = (n: number, d: number): number => Math.floor(n * 10 ** d + 1e-9) / 10 ** d;

/** What to do with one keyword. */
export function lowImpressionDecision(i: LowImpressionInput): LowImpressionDecision {
  if (i.impressions >= LOW_IMPRESSION_MAX) return { action: 'skip' };
  if (i.liveDays == null || i.liveDays < LOW_IMPRESSION_MIN_LIVE_DAYS) return { action: 'skip' };
  if (i.budgetLimited || !(i.bid > 0)) return { action: 'skip' };
  if (i.priorRaises >= LOW_IMPRESSION_MAX_RAISES) return { action: 'no_traffic' };
  const d = i.decimals ?? 2;
  let next = floorTo(i.bid * (1 + LOW_IMPRESSION_STEP_PCT / 100), d);
  if (i.ceiling != null && i.ceiling > 0) next = Math.min(next, floorTo(i.ceiling, d));
  return next > i.bid ? { action: 'raise', bid: next } : { action: 'skip' };
}

/** History / report line for one raise. */
export function lowImpressionText(cur: string, oldBid: number, newBid: number, impressions: number, n: number): string {
  return `Bid INCREASE ${LOW_IMPRESSION_STEP_PCT}% (only ${impressions} impressions in ${LOW_IMPRESSION_WINDOW_DAYS} days, ` +
    `raise ${n} of ${LOW_IMPRESSION_MAX_RAISES}): ${cur}${oldBid} → ${cur}${newBid}`;
}
