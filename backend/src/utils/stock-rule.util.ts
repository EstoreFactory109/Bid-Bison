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

import { STOCK_RULE_NAMES } from '../constants/automation-rule-names.js';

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
/** The campaigns (id and name) and ASINs a stock sub-rule is limited to; both empty = every product. */
export function stockScopeLists(sub: Row): { campaigns: Array<{ id: string; name: string }>; asins: string[] } {
  const asins = parseOnce<unknown[]>(sub['asin_included'], []);
  const asinList = Array.isArray(asins) ? [...new Set(asins.map((a) => String(a).trim().toUpperCase()).filter(Boolean))] : [];
  const cl = parseOnce<unknown>(sub['campaign_list'], {});
  const campaigns = cl && typeof cl === 'object' && !Array.isArray(cl)
    ? Object.entries(cl as Row).map(([id, name]) => ({ id, name: String(name ?? id) }))
    : [];
  return { campaigns, asins: asinList };
}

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

/** The sub-rule a stock rule is read from: its 'products' one, as the guard picks it. */
export function stockRuleSub(subs: Row[]): Row | undefined {
  return subs.find((s) => String(s['rule_type'] ?? '') === 'products') ?? subs[0];
}

/** A rule's summary from its sub-rules: the 'products' one, as the guard picks it. */
export function summarizeStockRule(subs: Row[]): StockRuleSummary {
  const sub = stockRuleSub(subs);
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

// A band caps either at an AMOUNT (`max_bid`) or at a PERCENT of each keyword's bid
// (`bid_pct`, ad expert review, Nov 2026: "under 30 days of cover, 75% of the bid"). A percent
// band's amount is worked out once per keyword when its product enters the band and then LOCKED
// (stock_bid_pct_caps, `lockPctCap`): recomputing it every check from a bid the cap itself had
// lowered would step the bid down day after day.

export interface StockBidBand {
  min_days: number;
  /** Excluded upper end; null = no upper end. */
  max_days: number | null;
  /** Amount band: bids at or under this, in the marketplace's currency. */
  max_bid?: number;
  /** Percent band: each keyword's bid at or under this share (1 to 100) of its bid on entry. */
  bid_pct?: number;
}

/** At most this many bands per rule. */
export const MAX_STOCK_BID_BANDS = 6;

/**
 * Defaults for a NEW stock rule (the Stock Rules form and Autopilot's own stock rule; saved
 * rules keep what they have): under 30 days of cover 75% of the bid, under 14 days 50%, under 7
 * days pause, ads back on at 10 days. The 0 to 14 band also covers the two days a pause waits
 * and the days after a resume below 14.
 */
export const DEFAULT_STOCK_PAUSE_DAYS = 7;
export const DEFAULT_STOCK_RESUME_DAYS = 10;
export const DEFAULT_STOCK_BID_BANDS: StockBidBand[] = [
  { min_days: 0, max_days: 14, bid_pct: 50 },
  { min_days: 14, max_days: 30, bid_pct: 75 },
];

const finite = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const given = (v: unknown): boolean => v !== null && v !== undefined && v !== '';

/** True for a band that caps at a percent of the bid. */
export const isPctBand = (b: StockBidBand): b is StockBidBand & { bid_pct: number } => b.bid_pct != null;

/**
 * The bands of a stock sub-rule (or of its `filtered_by` value), sorted by min_days. Rows that
 * cannot be read are dropped, never guessed: a band the guard cannot read caps nothing. A row
 * with both an amount and a percent cannot be read either (the save check refuses it).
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
    const pct = finite(row['bid_pct']);
    if (min === null || min < 0) continue;
    if (max !== null && max <= min) continue;
    if (given(row['max_bid']) && given(row['bid_pct'])) continue;
    if (pct !== null) {
      if (pct < 1 || pct > 100) continue;
      out.push({ min_days: min, max_days: max, bid_pct: Math.round(pct * 100) / 100 });
      continue;
    }
    if (bid === null || bid <= 0) continue;
    out.push({ min_days: min, max_days: max, max_bid: Math.round(bid * 10000) / 10000 });
  }
  return out.sort((a, b) => a.min_days - b.min_days);
}

/**
 * Why a list of bands cannot be saved, in words for the seller; null when it can. Checks every
 * row (no silent drops on save), that each is an amount OR a percent (1 to 100), the marketplace
 * minimum bid for amounts, and that no two bands overlap.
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
    const pct = finite(row['bid_pct']);
    if (min === null || min < 0) return `Max bid band ${n}: enter the days of stock it starts at (0 or more).`;
    if (given(row['max_days']) && max === null) return `Max bid band ${n}: the days of stock it ends at must be a number.`;
    if (max !== null && max <= min) return `Max bid band ${n}: it must end above ${min} days.`;
    if (given(row['max_bid']) && given(row['bid_pct'])) return `Max bid band ${n}: use a max bid or a % of the bid, not both.`;
    if (given(row['bid_pct'])) {
      if (pct === null || pct < 1 || pct > 100) return `Max bid band ${n}: the % of the bid must be between 1 and 100.`;
      bands.push({ min_days: min, max_days: max, bid_pct: pct });
      continue;
    }
    if (bid === null || bid <= 0) return `Max bid band ${n}: enter the max bid or a % of the bid.`;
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

/** A band's limit in words: "£0.13" or "75% of the bid". */
export function bandLimitText(b: StockBidBand, cur: string): string {
  return isPctBand(b) ? `${b.bid_pct}% of the bid` : `${cur}${b.max_bid}`;
}

/**
 * The reason shown in History and the log for a bid held or lowered by a band. `bidPct` set =
 * the cap came from a percent band ("max £0.10, 50% of the bid").
 */
export function stockCapText(daysOfCover: number | null, maxBid: number, cur: string, bidPct?: number | null): string {
  const days = daysOfCover === null ? 'unlimited cover' : `${Math.round(daysOfCover * 10) / 10} days of cover`;
  return `stock rule: ${days}, max ${cur}${maxBid}${bidPct != null ? `, ${bidPct}% of the bid` : ''}`;
}

/** One keyword's locked percent cap (a row of stock_bid_pct_caps). */
export interface PctLock {
  /** The band it was locked in, told apart by where it starts and its percent. */
  band_min_days: number;
  bid_pct: number;
  /** The bid the percent is taken of. */
  base_bid: number;
  max_bid: number;
  /** Unix seconds. */
  locked_at: number;
}

/**
 * A keyword's cap in a percent band, LOCKED once: the same band (same start, same percent) keeps
 * the amount it was given on entry, so the cap does not step the bid down a little more every
 * check. Entering another percent band locks a new amount from the SAME base, the bid as it
 * stood before the first percent band capped it (75% then 50% of the original bid, not 50% of
 * the already lowered one). With no earlier lock (first band, or coming from an amount band or
 * from no band) the base is the keyword's bid now. Never under Amazon's minimum. Null when the
 * keyword has no usable bid to take a percent of.
 */
export function lockPctCap(
  prev: PctLock | null | undefined,
  band: StockBidBand & { bid_pct: number },
  currentBid: number | null | undefined,
  limits: { minBid: number | null; decimals: number },
  now: number,
): PctLock | null {
  const same = (a: number, b: number): boolean => Math.abs(Number(a) - Number(b)) < 0.005;
  if (prev && same(prev.band_min_days, band.min_days) && same(prev.bid_pct, band.bid_pct) && prev.max_bid > 0) return prev;
  const base = prev && prev.base_bid > 0 ? prev.base_bid : Number(currentBid);
  if (currentBid == null && !(prev && prev.base_bid > 0)) return null;
  if (!Number.isFinite(base) || base <= 0) return null;
  const f = 10 ** limits.decimals;
  const raw = Math.floor(base * (band.bid_pct / 100) * f + 1e-6) / f;
  const max = limits.minBid != null && raw < limits.minBid ? limits.minBid : raw;
  return { band_min_days: band.min_days, bid_pct: band.bid_pct, base_bid: base, max_bid: max, locked_at: now };
}

/** For each rule id, the other rules watching exactly the same products. */
export function sameScopeRules<T extends { id: number; scope: string }>(rules: T[]): Map<number, T[]> {
  const out = new Map<number, T[]>();
  for (const r of rules) out.set(r.id, rules.filter((o) => o.id !== r.id && o.scope === r.scope));
  return out;
}

// ─── the stock rule Autopilot counts ─────────────────────────────────────────

/**
 * The stock rule Autopilot shows and works with: its own ("Stock guard (by Bid Bison AI)"),
 * else a switched-on rule the seller made for every product on the Stock Rules page (it covers
 * the same ground, so Autopilot never adds its own beside it). Used by Change settings, the
 * "What's running" card and the weekly AI summary, so all three name the same rule.
 */
export interface AutopilotStockRule {
  id: number;
  name: string;
  /** Autopilot's own rule (true), or a rule the seller made for every product (false). */
  owned: boolean;
  rule_status: string;
  pause_below_days: number | null;
  resume_at_days: number | null;
  /** What Change settings shows beside the levels (the Stock Rules page's other options). */
  scope: 'all' | 'some';
  campaigns: Array<{ id: string; name: string }>;
  asins: string[];
  max_bid_bands: StockBidBand[];
  /** 'cap' = no pause level, bids held under the bands only. */
  action: 'pause' | 'cap';
}

/** One stock master with its sub-rules, as advertisingRepository.listStockRulesWithSubs reads them. */
export interface StockRuleWithSubs { id: number; name: string; rule_status: string; subs: Row[] }

/** Autopilot's own stock rule ("Stock guard (by Bid Bison AI)"), set from Autopilot's settings. */
export const isOwnStockRule = (r: { name?: unknown }): boolean => STOCK_RULE_NAMES.includes(String(r.name ?? ''));

function toAutopilotStockRule(r: StockRuleWithSubs, owned: boolean): AutopilotStockRule {
  const sum = summarizeStockRule(r.subs);
  const sub = r.subs.find((s) => String(s['rule_type'] ?? '') === 'products') ?? r.subs[0];
  const { campaigns, asins } = sub ? stockScopeLists(sub) : { campaigns: [], asins: [] };
  return {
    id: Number(r.id), name: String(r.name ?? ''), owned, rule_status: String(r.rule_status ?? ''),
    pause_below_days: sum.pause_below_days, resume_at_days: sum.resume_at_days,
    scope: sum.scope === 'all' ? 'all' : 'some', campaigns, asins, max_bid_bands: sum.max_bid_bands,
    action: sum.pause_below_days == null && sum.max_bid_bands.length > 0 ? 'cap' : 'pause',
  };
}

/** Autopilot's own stock rule (current or legacy name), on or off. */
export function ownStockRule(rules: StockRuleWithSubs[]): AutopilotStockRule | null {
  const rule = rules.find(isOwnStockRule);
  return rule ? toAutopilotStockRule(rule, true) : null;
}

/**
 * A switched-on stock rule the seller made for every product. A switched-off one protects
 * nothing, so the seller who asked Autopilot for stock rules would be left with none.
 */
export function sellerAllProductsStockRule(rules: StockRuleWithSubs[]): AutopilotStockRule | null {
  const rule = rules.find((r) => !isOwnStockRule(r) && r.rule_status === 'ACTIVE' && summarizeStockRule(r.subs).scope === 'all');
  return rule ? toAutopilotStockRule(rule, false) : null;
}

/** Own rule when on, else the seller's all-products rule, else the own rule (off), else null. */
export function autopilotStockRule(rules: StockRuleWithSubs[]): AutopilotStockRule | null {
  const own = ownStockRule(rules);
  if (own && own.rule_status === 'ACTIVE') return own;
  return sellerAllProductsStockRule(rules) ?? own;
}

// ─── one stock rule per product ──────────────────────────────────────────────
//
// Two stock rules on one product both pause and resume its ads (Basecamp, Dec 2026: the seller
// asked that a product never be in two stock rules). A rule's products are "all" (no campaigns,
// no ASINs) or a set of ASINs: its ASIN list, else the products advertised in its campaigns
// (resolveGuardAsins, the guard's own reading).

/** The products one stock rule watches. */
export type StockProducts = 'all' | Set<string>;

export interface StockClash {
  id: number; name: string; rule_status: string;
  /** The other rule watches every product. */
  other_all: boolean;
  /** This rule would watch every product. */
  mine_all: boolean;
  /** Products both would watch (empty when either side is "all"). */
  asins: string[];
}

/**
 * The first other stock rule that watches a product this one would, switched-on rules first,
 * or null. "All" clashes with any other rule. Pure.
 */
/** The products both watch: "all" only when both watch every product. */
export function stockOverlap(a: StockProducts, b: StockProducts): StockProducts {
  if (a === 'all') return b;
  if (b === 'all') return a;
  return new Set([...a].filter((x) => b.has(x)));
}
const noProducts = (p: StockProducts): boolean => p !== 'all' && p.size === 0;
/** What of `p` is not in `q`. */
function productsBeyond(p: StockProducts, q: StockProducts): StockProducts {
  if (q === 'all') return new Set();
  if (p === 'all') return 'all';
  return new Set([...p].filter((x) => !q.has(x)));
}

/**
 * The first rule in `others` that would share products with `mine`. `others` are the rules that
 * count: switched on and not Autopilot's own (the caller picks them; see blocksStockRule). With
 * `before` (an edit of a rule that was already on), only products the edit ADDS to an overlap
 * count, so a rule that already shared products with another (older pair) can still be narrowed.
 */
export function stockProductClash(
  mine: StockProducts,
  others: Array<{ id: number; name: string; rule_status: string; products: StockProducts }>,
  before?: StockProducts,
): StockClash | null {
  for (const o of others) {
    const now = stockOverlap(mine, o.products);
    const added = before === undefined ? now : productsBeyond(now, stockOverlap(before, o.products));
    const either = o.products === 'all' || mine === 'all';
    // A NEW rule on every product (or beside one) clashes even when the other side has no
    // products today: its campaigns can start advertising one tomorrow.
    if (noProducts(added) && !(before === undefined && either)) continue;
    return {
      id: o.id, name: o.name, rule_status: o.rule_status,
      other_all: o.products === 'all', mine_all: mine === 'all',
      asins: either || added === 'all' ? [] : [...added].sort(),
    };
  }
  return null;
}

/**
 * Whether another stock rule stops a product from being added: only one that is switched on
 * (an off rule pauses nothing) and is not Autopilot's own (that one is set from Autopilot's
 * settings; a product in both is safe, the stricter rule wins, see pauseHeir).
 */
export function blocksStockRule(r: { name?: unknown; rule_status?: unknown }): boolean {
  return String(r.rule_status ?? '') === 'ACTIVE' && !isOwnStockRule(r);
}
export function stockClashMessage(c: StockClash, mineByCampaign = false): string {
  const name = `"${c.name}"${c.rule_status === 'ACTIVE' ? '' : ' (it is off)'}`;
  if (c.other_all) return `The stock rule ${name} already watches every product. A product can be in only one stock rule, so edit that rule instead.`;
  if (c.mine_all) return `The stock rule ${name} already watches some of your products. A product can be in only one stock rule, so limit this rule to other products, or edit that rule instead.`;
  const shown = c.asins.slice(0, 5).join(', ');
  const more = c.asins.length > 5 ? ` and ${c.asins.length - 5} more` : '';
  const one = c.asins.length === 1;
  const head = `${one ? 'This product is' : 'These products are'} already in the stock rule ${name}: ${shown}${more}. A product can be in only one stock rule`;
  // A rule limited to campaigns watches every product advertised in them, so a product cannot
  // be "left out" of it: pick the products by ASIN instead, or change the other rule.
  return mineByCampaign
    ? `${head}, and the campaigns picked here advertise ${one ? 'it' : 'them'}. Pick this rule's products by ASIN instead, leaving ${one ? 'it' : 'them'} out, or edit that rule.`
    : `${head}, so leave ${one ? 'it' : 'them'} out of this rule.`;
}
