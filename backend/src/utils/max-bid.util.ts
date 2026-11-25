/**
 * The seller's hard max bid per ad type (table `account_max_bids`). Pure helpers, shared by
 * the Ads client guard, the engine paths that compute bids, and the Max bids page.
 */

export type MaxBidAdType = 'SP' | 'SB' | 'SD';
export const MAX_BID_AD_TYPES: MaxBidAdType[] = ['SP', 'SB', 'SD'];

export interface MaxBids {
  SP: number | null;
  SB: number | null;
  SD: number | null;
  /** Lower bids already above the max, on save and after every daily bid sync. */
  lower_existing: boolean;
  /** With lower_existing: keywords selling at or under target keep their bid above the max. */
  keep_winners?: boolean;
}

export const NO_MAX_BIDS: MaxBids = { SP: null, SB: null, SD: null, lower_existing: false, keep_winners: false };

/** A bid above the max that stopped qualifying as a winner comes down this much a day. */
export const ABOVE_MAX_STEP_PCT = 10;
/** ACoS above target counts as unprofitable from this many clicks (ad expert, Nov 2026). */
export const UNPROFITABLE_MIN_CLICKS = 10;

export interface KeywordFacts { clicks: number; orders: number; spend: number; sales: number }

/**
 * A keyword whose bid is above the max: `winner` (orders, ACoS at or under target: keeps its
 * bid), `unprofitable` (ACoS above target with UNPROFITABLE_MIN_CLICKS+ clicks, or no orders
 * past the waste threshold: comes down), or `unclear` (too little data either way: left as it
 * is until the next check). No target: `unprofitable`, so it is held at the max as before. Pure.
 */
export function aboveMaxVerdict(f: KeywordFacts | undefined, targetAcos: number | null, wasteClicks: number): 'winner' | 'unprofitable' | 'unclear' {
  if (!targetAcos || !(targetAcos > 0)) return 'unprofitable';
  if (!f) return 'unclear';
  if (f.orders > 0 && f.sales > 0) {
    const acos = (f.spend / f.sales) * 100;
    if (acos <= targetAcos) return 'winner';
    return f.clicks >= UNPROFITABLE_MIN_CLICKS ? 'unprofitable' : 'unclear';
  }
  return f.clicks >= wasteClicks ? 'unprofitable' : 'unclear';
}

/** One step down towards the max: never below it, never above the bid. Pure. */
export function stepTowardsMax(bid: number, max: number, decimals = 2): number {
  const f = 10 ** decimals;
  const stepped = Math.floor(bid * (1 - ABOVE_MAX_STEP_PCT / 100) * f + 1e-6) / f;
  return Math.max(capBid(bid, max, decimals), stepped);
}

/** SP / SB / SD from any of the spellings the app stores (campaign_type, ad_type). */
export function maxBidAdType(campaignType: string | null | undefined): MaxBidAdType | null {
  const t = String(campaignType ?? '').toUpperCase();
  if (t === 'SP' || t === 'SPONSORED_PRODUCTS') return 'SP';
  if (t === 'SB' || t === 'SPONSORED_BRANDS') return 'SB';
  if (t === 'SD' || t === 'SPONSORED_DISPLAY') return 'SD';
  return null;
}

export function hasAnyMax(m: MaxBids): boolean {
  return m.SP != null || m.SB != null || m.SD != null;
}

/**
 * The bid held at or under `max`. A capped bid is rounded DOWN to the currency's precision,
 * so rounding can never put it back above the max. No max (null) leaves the bid alone.
 */
export function capBid(bid: number, max: number | null | undefined, decimals = 2): number {
  if (max == null || !Number.isFinite(max) || max <= 0 || !Number.isFinite(bid)) return bid;
  if (bid <= max + 1e-9) return bid;
  const f = 10 ** decimals;
  return Math.floor(max * f + 1e-6) / f;
}

/** Why a max bid cannot be saved, or null. `minBid` is the marketplace's minimum bid. */
export function maxBidProblem(value: unknown, minBid: number | null): string | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 'must be a number above 0';
  if (minBid != null && n < minBid) return `cannot be below Amazon's minimum bid of ${minBid}`;
  return null;
}

/**
 * Never below the marketplace's minimum bid. A strategy or rule saved with a lower floor
 * (an account had 0.01 where the UK minimum is 0.02) produced bids Amazon refused on every
 * run, which used to hide as "No response from Amazon" (audit, Nov 2026).
 */
export function atLeastFloor(bid: number, floor: number): number {
  return Number.isFinite(bid) && bid < floor ? floor : bid;
}
