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

/** Spend per placement group of one campaign (placement report, last 14 settled days). */
export type PlacementSpend = Partial<Record<'top' | 'rest' | 'product' | 'off', number>>;

/** Top of Search must take more than this share of a campaign's spend for the highest-% hold. */
export const TOP_SHARE_FOR_FULL_HOLD = 0.5;

/**
 * The placement % the AI's bid hold allows for (ad expert, Nov 2026). The highest adjustment only
 * when Top of Search takes more than half the campaign's spend; otherwise the adjustment of the
 * placement that takes the most spend, and none when that is Off Amazon (no adjustment applies
 * there). No spend known: the highest adjustment, as before (the careful side). Null = no hold.
 */
export function placementHoldPct(placements: Placements | null | undefined, spend?: PlacementSpend | null): number | null {
  if (!placements) return null;
  const groups = ['top', 'rest', 'product', 'off'] as const;
  const total = spend ? groups.reduce((a, g) => a + Math.max(0, Number(spend[g]) || 0), 0) : 0;
  if (!spend || !(total > 0)) return highestPlacement(placements);
  const share = (g: typeof groups[number]) => Math.max(0, Number(spend[g]) || 0) / total;
  if (share('top') > TOP_SHARE_FOR_FULL_HOLD) return highestPlacement(placements);
  const biggest = groups.reduce((a, g) => (share(g) > share(a) ? g : a), 'top' as typeof groups[number]);
  if (biggest === 'off') return null;
  return Math.max(0, Number(placements[biggest]) || 0);
}

/**
 * An AI strategy's new bid, held so that bid x (1 + the placement % from placementHoldPct) stays
 * under every max (rule engine, SP). Never below Amazon's minimum bid: then the placement % itself
 * is too high. No placements known (`null`), no max, or no hold for the spend: the bid is unchanged.
 */
export function holdForPlacements(
  bid: number, maxes: Array<number | null | undefined>, placements: Placements | null | undefined, floor: number, decimals = 2,
  spend?: PlacementSpend | null,
): { bid: number; held: boolean } {
  const holdPct = placementHoldPct(placements, spend);
  if (holdPct == null) return { bid, held: false };
  const ceiling = placementAwareCeiling(maxes, holdPct, decimals);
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

export type PlacementGroup = PlacementKey | 'off';

/** "Off Amazon" (creator / off-Amazon inventory) is its own group: no adjustment applies there. */
export function placementGroupOfLabel(label: unknown): PlacementGroup | null {
  const s = String(label ?? '').toLowerCase();
  if (s.includes('off amazon') || s.includes('off-amazon')) return 'off';
  return placementOfLabel(label);
}

export interface PlacementTotals { spend: number; sales: number; orders: number; clicks: number; impressions: number; acos: number | null; share_of_spend: number | null }

/**
 * Spend, sales and ACoS per placement group (Top of search, Rest of search, Product pages, Off
 * Amazon) from the report's per-label sums. Labels map onto the four groups; anything else is
 * left out. Every group is present (zeros when it had no rows). Pure, for the tests.
 */
export function totalsByPlacement(rows: Array<Record<string, unknown>>): Record<PlacementGroup, PlacementTotals> {
  const empty = (): PlacementTotals => ({ spend: 0, sales: 0, orders: 0, clicks: 0, impressions: 0, acos: null, share_of_spend: null });
  const out: Record<PlacementGroup, PlacementTotals> = { top: empty(), rest: empty(), product: empty(), off: empty() };
  for (const r of rows) {
    const g = placementGroupOfLabel(r['placement_classification']);
    if (!g) continue;
    const t = out[g];
    t.spend += Number(r['spend'] ?? 0); t.sales += Number(r['sales'] ?? 0); t.orders += Number(r['orders'] ?? 0);
    t.clicks += Number(r['clicks'] ?? 0); t.impressions += Number(r['impressions'] ?? 0);
  }
  const total = Object.values(out).reduce((a, t) => a + t.spend, 0);
  for (const t of Object.values(out)) {
    t.spend = Math.round(t.spend * 100) / 100;
    t.sales = Math.round(t.sales * 100) / 100;
    t.acos = t.sales > 0 ? Math.round((t.spend / t.sales) * 10000) / 100 : null;
    t.share_of_spend = total > 0 ? Math.round((t.spend / total) * 1000) / 10 : null;
  }
  return out;
}
