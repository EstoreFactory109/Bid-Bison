/**
 * Placement adjustments and the real cost per click. Amazon charges up to
 * base bid × (1 + placement %) on Top of search, Rest of search and Product pages, so a 25p
 * bid with Top of search at +20% can cost 30p a click: above a 25p max the seller set.
 * Found on That Mouse (UK), Oct 2026. Pure, for the tests.
 */

export type PlacementKey = 'top' | 'rest' | 'product';
export interface Placements { top: number; rest: number; product: number }

/** Amazon's placement name for each key (SP v3 `placementBidding[].placement`). */
export const PLACEMENT_PREDICATE: Record<PlacementKey, string> = {
  top: 'PLACEMENT_TOP', rest: 'PLACEMENT_REST_OF_SEARCH', product: 'PLACEMENT_PRODUCT_PAGE',
};

/** Amazon allows +0% to +900% on each placement. */
export const MAX_PLACEMENT_PCT = 900;

/**
 * The placement a report row is about. The SP placement report says "Top of Search on-Amazon",
 * "Other on-Amazon" (Rest of search), "Detail Page on-Amazon" (Product pages) and "Off Amazon"
 * (no adjustment); newer names ("Rest of Search", "Product Pages") are read too.
 */
export function placementOfLabel(label: unknown): PlacementKey | null {
  const s = String(label ?? '').toLowerCase();
  if (!s || s.includes('off amazon') || s.includes('off-amazon')) return null;
  if (s.includes('top')) return 'top';
  if (s.includes('detail') || s.includes('product')) return 'product';
  if (s.includes('other') || s.includes('rest')) return 'rest';
  return null;
}

/** The highest of the three adjustments (0 when none). */
export const highestPlacement = (p: Placements | null | undefined): number =>
  p ? Math.max(0, Number(p.top) || 0, Number(p.rest) || 0, Number(p.product) || 0) : 0;

/** The most one click can cost: the bid raised by the highest placement adjustment. */
export const maxPossibleCpc = (bid: number, highestPct: number): number =>
  Math.round(bid * (1 + Math.max(0, highestPct) / 100) * 10000) / 10000;

/**
 * The bid ceiling that keeps the real cost per click under every max that applies (strategy
 * max, max affordable bid, account max): the lowest max, divided by (1 + highest placement %).
 * Null when no max applies. Rounded DOWN to the bid's decimals so it never ends up a cent over.
 */
export function placementAwareCeiling(maxes: Array<number | null | undefined>, highestPct: number, decimals = 2): number | null {
  const set = maxes.filter((m): m is number => m != null && Number.isFinite(m) && m > 0);
  if (!set.length) return null;
  const factor = 10 ** decimals;
  return Math.floor((Math.min(...set) / (1 + Math.max(0, highestPct) / 100)) * factor + 1e-9) / factor;
}

/**
 * An AI strategy's new bid, held so that bid x (1 + highest placement %) stays under every max
 * (rule engine, SP). Never below Amazon's minimum bid: then the placement % itself is too high.
 * No placements known (`null`) or no max: the bid is unchanged.
 */
export function holdForPlacements(
  bid: number, maxes: Array<number | null | undefined>, placements: Placements | null | undefined, floor: number, decimals = 2,
): { bid: number; held: boolean } {
  if (!placements) return { bid, held: false };
  const ceiling = placementAwareCeiling(maxes, highestPlacement(placements), decimals);
  if (ceiling == null || bid <= ceiling) return { bid, held: false };
  return { bid: Math.max(ceiling, floor), held: true };
}

export interface CpcWarning {
  max_possible_cpc: number;
  limit: number;
  /** Which max it breaks: the AI strategy's or the account's (the lower one wins). */
  limit_kind: 'strategy' | 'account';
}

/** A warning when bid × (1 + highest placement %) is above the strategy or the account max. */
export function cpcWarning(baseBid: number | null, highestPct: number, strategyMax: number | null, accountMax: number | null): CpcWarning | null {
  if (baseBid == null || !(baseBid > 0)) return null;
  const limits: Array<{ v: number; k: 'strategy' | 'account' }> = [];
  if (strategyMax != null && strategyMax > 0) limits.push({ v: strategyMax, k: 'strategy' });
  if (accountMax != null && accountMax > 0) limits.push({ v: accountMax, k: 'account' });
  if (!limits.length) return null;
  const lowest = limits.sort((a, b) => a.v - b.v)[0]!;
  const cpc = maxPossibleCpc(baseBid, highestPct);
  return cpc > lowest.v + 0.0049 ? { max_possible_cpc: cpc, limit: lowest.v, limit_kind: lowest.k } : null;
}

/**
 * A percentage to send: whole number in 0..900, held at the account placement limit when one is
 * set. Throws on a value Amazon would refuse.
 */
export function placementToSend(pct: unknown, accountLimit: number | null): { value: number; held: boolean } {
  const n = Number(pct);
  if (pct === null || pct === '' || !Number.isFinite(n) || n < 0 || n > MAX_PLACEMENT_PCT) {
    throw new Error(`A placement adjustment must be between 0% and ${MAX_PLACEMENT_PCT}%.`);
  }
  const v = Math.round(n);
  if (accountLimit != null && v > accountLimit) return { value: Math.round(accountLimit), held: true };
  return { value: v, held: false };
}
