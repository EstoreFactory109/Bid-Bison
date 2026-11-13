/**
 * Stock rules (master rule_type 'inventory', one 'products' sub-rule), read the way the
 * inventory guard reads them, for the Stock Rules list and the duplicate check.
 *
 * "The way the guard reads them" is the point: the list used to fetch each rule's detail
 * separately and, when it could not read a level, show "-" while the edit form quietly
 * prefilled its default of 14. A seller then saw 14 days for a rule the engine could not
 * act on. These helpers parse exactly as rule-evaluation does (criteria JSON parsed once,
 * `attribute === 'days_of_stock'`, value as a number), so null here means "the guard has
 * no level for this rule".
 */

type Row = Record<string, unknown>;

function parseOnce<T>(raw: unknown, fallback: T): T {
  if (raw == null || raw === '') return fallback;
  if (typeof raw !== 'string') return raw as T;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

/** The days_of_stock level in a criteria column, or null when the guard cannot read one. */
export function stockDaysLevel(raw: unknown): number | null {
  const list = parseOnce<unknown>(raw, []);
  if (!Array.isArray(list)) return null;
  const hit = list.find((c) => (c as Row)?.['attribute'] === 'days_of_stock') as Row | undefined;
  if (!hit || hit['value'] === '' || hit['value'] == null) return null;
  const n = Number(hit['value']);
  return Number.isFinite(n) ? n : null;
}

/**
 * Which products a stock rule watches, as a comparable key. Empty campaigns and ASINs is the
 * whole marketplace ("all"). Campaigns may be stored as a {id: name} map or, from the Rule
 * Book form, inside filtered_by.campaign_list.
 */
export function stockScopeKey(sub: Row): string {
  const asins = parseOnce<unknown[]>(sub['asin_included'], []);
  const asinList = Array.isArray(asins) ? asins.map((a) => String(a).trim().toUpperCase()).filter(Boolean) : [];
  let campaigns: string[] = [];
  const cl = parseOnce<unknown>(sub['campaign_list'], {});
  if (cl && typeof cl === 'object' && !Array.isArray(cl)) campaigns = Object.keys(cl as Row);
  const fb = parseOnce<unknown>(sub['filtered_by'], null);
  if (!campaigns.length && fb && typeof fb === 'object' && !Array.isArray(fb)) {
    const list = (fb as Row)['campaign_list'];
    if (Array.isArray(list)) campaigns = list.map((c) => String((c as Row)?.['campaign_id'] ?? '')).filter(Boolean);
  }
  if (!asinList.length && !campaigns.length) return 'all';
  return `c:${[...new Set(campaigns)].sort().join(',')}|a:${[...new Set(asinList)].sort().join(',')}`;
}

export interface StockRuleSummary {
  pause_below_days: number | null;
  resume_at_days: number | null;
  /** "Max bid by days of stock" bands (Sponsored Products), as the guard reads them. */
  max_bid_bands: StockBidBand[];
  scope: string;
}

/** A rule's summary from its sub-rules: the 'products' one, as the guard picks it. */
export function summarizeStockRule(subs: Row[]): StockRuleSummary {
  const sub = subs.find((s) => String(s['rule_type'] ?? '') === 'products') ?? subs[0];
  if (!sub) return { pause_below_days: null, resume_at_days: null, max_bid_bands: [], scope: 'all' };
  return {
    pause_below_days: stockDaysLevel(sub['criteria']),
    resume_at_days: stockDaysLevel(sub['negative_criteria']),
    max_bid_bands: parseStockBidBands(sub),
    scope: stockScopeKey(sub),
  };
}

// ─── max bid by days of stock ────────────────────────────────────────────────
//
// A stock rule can also cap bids while stock is low but not yet at the pause level (That
// Mouse, Nov 2026: 5 to 10 days of stock at most 13p, over 10 days 18p, under 5 paused). Each
// band is `{ min_days, max_days, max_bid }`: it applies from min_days (included) up to max_days
// (excluded; null = no upper end, unlimited cover included). Sponsored Products only: the guard
// maps a product to the SP ad groups advertising it; an SD bid can be per thousand impressions
// and SB ads carry several products, so a per-product CPC cap would be wrong there.
//
// Stored in the sub-rule's `filtered_by` as `{ max_bid_bands: [...] }`, an existing JSON column
// a stock rule does not otherwise use (a new column would be missing on tenants until their
// backfill ran, and the rule SELECT failing takes every rule down).

export interface StockBidBand {
  min_days: number;
  /** Excluded upper end; null = no upper end. */
  max_days: number | null;
  max_bid: number;
}

/** At most this many bands per rule. */
export const MAX_STOCK_BID_BANDS = 6;

const finite = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * The bands of a stock sub-rule (or of its `filtered_by` value), sorted by min_days. Rows that
 * cannot be read are dropped, never guessed: a band the guard cannot read caps nothing.
 */
export function parseStockBidBands(raw: unknown): StockBidBand[] {
  const obj = parseOnce<unknown>(raw, null);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
  const r = obj as Row;
  let list: unknown = r['max_bid_bands'];
  if (list === undefined) {
    const fb = parseOnce<unknown>(r['filtered_by'], null);
    if (fb && typeof fb === 'object' && !Array.isArray(fb)) list = (fb as Row)['max_bid_bands'];
  }
  list = parseOnce<unknown>(list, []);
  if (!Array.isArray(list)) return [];
  const out: StockBidBand[] = [];
  for (const b of list) {
    const row = (b ?? {}) as Row;
    const min = finite(row['min_days']);
    const max = finite(row['max_days']);
    const bid = finite(row['max_bid']);
    if (min === null || min < 0 || bid === null || bid <= 0) continue;
    if (max !== null && max <= min) continue;
    out.push({ min_days: min, max_days: max, max_bid: Math.round(bid * 10000) / 10000 });
  }
  return out.sort((a, b) => a.min_days - b.min_days);
}

/**
 * Why a list of bands cannot be saved, in words for the seller; null when it can. Checks every
 * row (no silent drops on save), the marketplace minimum bid, and that no two bands overlap.
 */
export function stockBidBandsProblem(raw: unknown, minBid: number | null): string | null {
  const list = parseOnce<unknown>(raw, []);
  if (list === null || list === undefined) return null;
  if (!Array.isArray(list)) return 'The max bid bands could not be read.';
  if (list.length > MAX_STOCK_BID_BANDS) return `Use at most ${MAX_STOCK_BID_BANDS} max bid bands.`;
  const bands: StockBidBand[] = [];
  for (const [i, b] of list.entries()) {
    const row = (b ?? {}) as Row;
    const n = i + 1;
    const min = finite(row['min_days']);
    const max = finite(row['max_days']);
    const bid = finite(row['max_bid']);
    if (min === null || min < 0) return `Max bid band ${n}: enter the days of stock it starts at (0 or more).`;
    if (row['max_days'] !== null && row['max_days'] !== undefined && row['max_days'] !== '' && max === null) return `Max bid band ${n}: the days of stock it ends at must be a number.`;
    if (max !== null && max <= min) return `Max bid band ${n}: it must end above ${min} days.`;
    if (bid === null || bid <= 0) return `Max bid band ${n}: enter the max bid.`;
    if (minBid != null && bid < minBid) return `Max bid band ${n}: the max bid must be at least ${minBid}, Amazon's minimum here.`;
    bands.push({ min_days: min, max_days: max, max_bid: bid });
  }
  const sorted = [...bands].sort((a, b) => a.min_days - b.min_days);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    if (prev.max_days === null || prev.max_days > sorted[i]!.min_days) {
      return `Max bid bands overlap: ${bandLabel(prev)} and ${bandLabel(sorted[i]!)}. Each number of days may fall in one band only.`;
    }
  }
  return null;
}

/** "5 to 10 days" / "10+ days", for messages and the list. */
export function bandLabel(b: Pick<StockBidBand, 'min_days' | 'max_days'>): string {
  return b.max_days === null ? `${b.min_days}+ days` : `${b.min_days} to ${b.max_days} days`;
}

/**
 * The band a product's days of cover falls in, or null. `daysOfCover` null means unlimited
 * cover (nothing sold), which only an open-ended band holds.
 */
export function bandFor(bands: StockBidBand[], daysOfCover: number | null): StockBidBand | null {
  const d = daysOfCover === null ? Number.POSITIVE_INFINITY : daysOfCover;
  return bands.find((b) => d >= b.min_days && (b.max_days === null || d < b.max_days)) ?? null;
}

/** The reason shown in History and the log for a bid held or lowered by a band. */
export function stockCapText(daysOfCover: number | null, maxBid: number, cur: string): string {
  const days = daysOfCover === null ? 'unlimited cover' : `${Math.round(daysOfCover * 10) / 10} days of cover`;
  return `stock rule: ${days}, max ${cur}${maxBid}`;
}

/** For each rule id, the other rules watching exactly the same products. */
export function sameScopeRules<T extends { id: number; scope: string }>(rules: T[]): Map<number, T[]> {
  const out = new Map<number, T[]>();
  for (const r of rules) out.set(r.id, rules.filter((o) => o.id !== r.id && o.scope === r.scope));
  return out;
}
