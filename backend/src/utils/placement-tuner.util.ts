/**
 * The AI's Top of Search placement tuning (ad expert, Nov 2026). Pure, for the tests.
 *
 * An SP campaign covered by an active AI bid strategy may have its Top of Search adjustment
 * moved by the AI itself, carefully, on the 48-hour check:
 *
 *  - Evidence: Top of Search needs TOP_MIN_CLICKS (30) clicks and Rest of Search REST_MIN_CLICKS
 *    (10) clicks and at least one sale in the last PLACEMENT_WINDOW_DAYS (14) settled days (the
 *    last AI_DATA_LAG_DAYS.SP days are left out, like the bid rules).
 *  - Raise by STEP_POINTS (10) when Top of Search ACoS is 25%+ lower than Rest of Search ACoS;
 *    lower by 10 when it is 25%+ higher (ACOS_GAP).
 *  - Top of Search with clicks and no sale counts as 25%+ higher only once its spend is at least
 *    1.25 x Rest of Search's cost per order: even one sale of a usual order would then leave its
 *    ACoS 25%+ above Rest of Search's. Below that it is too early to say, nothing changes.
 *  - Rest of Search with no sale: no ACoS to compare with, nothing changes.
 *  - At most one change per campaign every MIN_DAYS_BETWEEN (14) days. Any Top of Search change
 *    in that time counts, a person's too, so the AI never overrides a recent manual edit.
 *  - Range 0% to DEFAULT_MAX_TOP_PCT (100%). The account placement limit
 *    (account_max_bids.max_placement_pct) is respected when lower; there is no seller setting
 *    that allows the AI above 100%. A value already above the max is never raised, only lowered.
 *  - Rest of Search and Product pages adjustments are never touched.
 *  - Adjustments Amazon has not been read yet (no campaign-sync): nothing changes.
 */

import type { Placements } from './placement-cpc.util.js';

export const PLACEMENT_WINDOW_DAYS = 14;
export const TOP_MIN_CLICKS = 30;
export const REST_MIN_CLICKS = 10;
/** 0.25 = 25%: the gap between the two ACoS figures before anything moves. */
export const ACOS_GAP = 0.25;
export const STEP_POINTS = 10;
export const MIN_DAYS_BETWEEN = 14;
export const DEFAULT_MAX_TOP_PCT = 100;

export interface PlacementStats { clicks: number; spend: number; sales: number; orders: number }

export interface TunerInput {
  /** The adjustments as campaign-sync last read them; null = never read. */
  placements: Placements | null;
  top: PlacementStats | null;
  rest: PlacementStats | null;
  /** Days since the newest Top of Search change (any source); null = none on record. */
  daysSinceLastChange: number | null;
  /** account_max_bids.max_placement_pct; null = not set. */
  accountMaxPct: number | null;
  /** Currency symbol for the reason line. */
  cur?: string;
}

export interface TunerDecision {
  action: 'raise' | 'lower' | 'none';
  from: number | null;
  to: number | null;
  /** One plain-words line (log, History, the check report). */
  reason: string;
  topAcos: number | null;
  restAcos: number | null;
}

const acosOf = (s: PlacementStats): number | null => (s.sales > 0 ? (s.spend / s.sales) * 100 : null);
const pct = (n: number): string => `${Math.round(n * 10) / 10}%`;

/** The highest Top of Search % the AI may set. */
export function topCeiling(accountMaxPct: number | null): number {
  return accountMaxPct != null && Number.isFinite(accountMaxPct) && accountMaxPct >= 0
    ? Math.min(DEFAULT_MAX_TOP_PCT, Math.floor(accountMaxPct))
    : DEFAULT_MAX_TOP_PCT;
}

export function decideTopOfSearch(i: TunerInput): TunerDecision {
  const none = (reason: string, topAcos: number | null = null, restAcos: number | null = null): TunerDecision =>
    ({ action: 'none', from: i.placements ? Math.round(Number(i.placements.top) || 0) : null, to: null, reason, topAcos, restAcos });
  if (!i.placements) return none('placement adjustments not read from Amazon yet');
  if (i.daysSinceLastChange != null && i.daysSinceLastChange < MIN_DAYS_BETWEEN) {
    return none(`Top of Search changed ${Math.max(0, Math.floor(i.daysSinceLastChange))} days ago, waiting ${MIN_DAYS_BETWEEN} days between changes`);
  }
  const top = i.top, rest = i.rest;
  if (!top || top.clicks < TOP_MIN_CLICKS) return none(`Top of Search has ${top?.clicks ?? 0} clicks, under ${TOP_MIN_CLICKS}`);
  if (!rest || rest.clicks < REST_MIN_CLICKS) return none(`Rest of Search has ${rest?.clicks ?? 0} clicks, under ${REST_MIN_CLICKS}`);
  const restAcos = acosOf(rest);
  if (restAcos == null || rest.orders <= 0) return none('Rest of Search has no sale to compare with');

  const current = Math.max(0, Math.round(Number(i.placements.top) || 0));
  const ceiling = topCeiling(i.accountMaxPct);
  const topAcos = acosOf(top);

  let action: 'raise' | 'lower' | 'none' = 'none';
  let why = '';
  if (topAcos == null) {
    // No sale on Top of Search: worse only once one usual sale could not bring it near Rest of Search.
    const restCostPerOrder = rest.spend / rest.orders;
    const cur = i.cur ?? '';
    if (top.spend >= (1 + ACOS_GAP) * restCostPerOrder) {
      action = 'lower';
      why = `Top of Search spent ${cur}${top.spend.toFixed(2)} on ${top.clicks} clicks with no sale, more than 1.25 x the ${cur}${restCostPerOrder.toFixed(2)} Rest of Search pays per order`;
    } else {
      return none(`Top of Search has no sale yet but has spent under 1.25 x Rest of Search's cost per order`, null, restAcos);
    }
  } else if (topAcos <= (1 - ACOS_GAP) * restAcos) {
    action = 'raise';
    why = `Top of Search ACoS ${pct(topAcos)} is 25%+ lower than Rest of Search ${pct(restAcos)}`;
  } else if (topAcos >= (1 + ACOS_GAP) * restAcos) {
    action = 'lower';
    why = `Top of Search ACoS ${pct(topAcos)} is 25%+ higher than Rest of Search ${pct(restAcos)}`;
  } else {
    return none(`Top of Search ACoS ${pct(topAcos)} is within 25% of Rest of Search ${pct(restAcos)}`, topAcos, restAcos);
  }

  if (action === 'raise') {
    const to = Math.min(current + STEP_POINTS, ceiling);
    if (to <= current) return none(`${why}, but Top of Search is already at the ${ceiling}% the AI may set`, topAcos, restAcos);
    return { action, from: current, to, reason: `${why}: Top of Search boost raised from ${current}% to ${to}%`, topAcos, restAcos };
  }
  const to = Math.max(0, current - STEP_POINTS);
  if (to >= current) return none(`${why}, but Top of Search is already at 0%`, topAcos, restAcos);
  return { action, from: current, to, reason: `${why}: Top of Search boost lowered from ${current}% to ${to}%`, topAcos, restAcos };
}
