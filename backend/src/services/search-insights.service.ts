/**
 * Search-term insights over the stored search-term reports (Aakaar list, part 2): n-grams
 * (#14) and, built on the same per-term totals, branded vs non-branded (#15) and trends (#17).
 * Reads only; every figure comes from the tenant's own report tables.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { normalizedSql } from '../repositories/keyword-entity.repository.js';
import { SEARCH_TERM_REPORT } from '../utils/targeting-report.util.js';
import { spCols, type AttributionWindow } from '../utils/attribution-window.util.js';
import { aggregateNgrams, isWastedGram, type NgramStats, type TermStats } from '../utils/ngram.util.js';
import { wasteMinClicks } from '../utils/ai-raise.util.js';
import { brandList, brandMatcher } from '../utils/branded-terms.util.js';
import { round2 } from '../utils/number.util.js';

export type SearchTermAdType = 'SP' | 'SB';

export interface Period { from: string; to: string }

/**
 * Every search term's totals for the period, one row per term (case and spacing ignored),
 * summed over the chosen ad types and every campaign it ran in.
 */
export async function searchTermTotals(
  dbName: string, marketplaceId: string, per: Period, adTypes: readonly SearchTermAdType[], spWindow?: AttributionWindow,
): Promise<TermStats[]> {
  const term = normalizedSql('search_term');
  const sp = spCols(spWindow);
  const pool = getTenantPool(dbName);
  const parts = await Promise.all(adTypes.map(async (t) => {
    const R = t === 'SP' ? { ...SEARCH_TERM_REPORT.SP, sales: sp.sales, orders: sp.orders } : SEARCH_TERM_REPORT.SB;
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ${term} AS term, SUM(cost) AS spend, SUM(${R.sales}) AS sales, SUM(${R.orders}) AS orders,
              SUM(clicks) AS clicks, SUM(impressions) AS impressions
         FROM ${R.table}
        WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND search_term IS NOT NULL AND search_term <> ''
        GROUP BY ${term}`,
      [marketplaceId, per.from, per.to],
    );
    return rows as RowDataPacket[];
  }));
  const byTerm = new Map<string, TermStats>();
  for (const r of parts.flat()) {
    const key = String(r['term'] ?? '');
    if (!key) continue;
    const s = byTerm.get(key) ?? { term: key, spend: 0, sales: 0, orders: 0, clicks: 0, impressions: 0 };
    s.spend += Number(r['spend'] ?? 0); s.sales += Number(r['sales'] ?? 0); s.orders += Number(r['orders'] ?? 0);
    s.clicks += Number(r['clicks'] ?? 0); s.impressions += Number(r['impressions'] ?? 0);
    byTerm.set(key, s);
  }
  return [...byTerm.values()];
}

export type NgramSort = 'spend' | 'sales' | 'orders' | 'acos' | 'wasted';

export interface NgramView extends NgramStats {
  acos: number | null;
  /** Orders per click, %. */
  cvr: number | null;
  /** No order in any of its terms, past the account's waste threshold: a negative phrase candidate. */
  wasted: boolean;
}

export interface NgramResult {
  terms_read: number;
  totals: { spend: number; sales: number; orders: number; clicks: number };
  /** Clicks with no order before a gram counts as wasted: from the account's conversion rate. */
  waste_min_clicks: number;
  /** Spend of the grams flagged wasted, by size (a term's spend shows in each of its grams). */
  wasted_spend: Record<'1' | '2' | '3', number>;
  grams: NgramView[];
  total_matching: number;
}

const acosOf = (spend: number, sales: number) => (sales > 0 ? round2((spend / sales) * 100) : null);

/**
 * The words / pairs / triples of the period's search terms with their spend and sales. `wasted`
 * uses the account's own conversion rate (wasteMinClicks, the same threshold the AI uses for
 * spend with no sale), so a store that converts 1 in 20 needs more clicks than one at 1 in 5.
 */
export async function ngramInsights(
  dbName: string, marketplaceId: string, per: Period,
  opts: { adTypes: readonly SearchTermAdType[]; spWindow?: AttributionWindow; sizes?: number[]; sortBy?: NgramSort; onlyWasted?: boolean; contains?: string; minTerms?: number; limit: number; offset: number },
): Promise<NgramResult> {
  const rows = await searchTermTotals(dbName, marketplaceId, per, opts.adTypes, opts.spWindow);
  const totals = rows.reduce((t, r) => ({ spend: t.spend + r.spend, sales: t.sales + r.sales, orders: t.orders + r.orders, clicks: t.clicks + r.clicks }), { spend: 0, sales: 0, orders: 0, clicks: 0 });
  const cvr = totals.clicks > 0 ? totals.orders / totals.clicks : null;
  const minClicks = wasteMinClicks(cvr);
  const minTerms = opts.minTerms ?? 2;

  const views: NgramView[] = aggregateNgrams(rows, opts.sizes ?? [1, 2, 3]).map((g) => ({
    ...g,
    spend: round2(g.spend), sales: round2(g.sales),
    acos: acosOf(g.spend, g.sales),
    cvr: g.clicks > 0 ? round2((g.orders / g.clicks) * 100) : null,
    wasted: isWastedGram(g, { minTerms, minClicks }),
  }));

  const wasted_spend = { '1': 0, '2': 0, '3': 0 } as Record<'1' | '2' | '3', number>;
  for (const g of views) if (g.wasted) wasted_spend[String(g.size) as '1' | '2' | '3'] = round2(wasted_spend[String(g.size) as '1' | '2' | '3'] + g.spend);

  const needle = opts.contains?.trim().toLowerCase();
  const filtered = views.filter((g) => (!opts.onlyWasted || g.wasted) && (!needle || g.gram.includes(needle)) && g.terms >= (opts.onlyWasted ? minTerms : 1));
  const sortBy = opts.sortBy ?? (opts.onlyWasted ? 'wasted' : 'spend');
  const key = (g: NgramView): number => {
    switch (sortBy) {
      case 'sales': return g.sales;
      case 'orders': return g.orders;
      case 'acos': return g.acos ?? Number.MAX_VALUE;
      default: return g.spend;
    }
  };
  filtered.sort((a, b) => key(b) - key(a) || b.terms - a.terms || a.gram.localeCompare(b.gram));
  return {
    terms_read: rows.length,
    totals: { spend: round2(totals.spend), sales: round2(totals.sales), orders: totals.orders, clicks: totals.clicks },
    waste_min_clicks: minClicks,
    wasted_spend,
    grams: filtered.slice(opts.offset, opts.offset + opts.limit),
    total_matching: filtered.length,
  };
}

// ─── Branded vs non-branded (#15) ────────────────────────────────────────────

export interface BrandedSide {
  terms: number;
  spend: number;
  sales: number;
  orders: number;
  clicks: number;
  acos: number | null;
  /** Share of all search-term spend / sales, %. */
  spend_share: number | null;
  sales_share: number | null;
  top: Array<{ term: string; spend: number; sales: number; orders: number; acos: number | null }>;
}

export interface BrandedResult {
  brands_used: string[];
  own_asins: number;
  branded: BrandedSide;
  non_branded: BrandedSide;
}

/** The seller's brand names in this marketplace, from the listings report (`brand_name`). */
export async function sellerBrands(dbName: string, marketplaceId: string): Promise<{ brands: string[]; asins: Set<string> }> {
  const pool = getTenantPool(dbName);
  const [[b], [a]] = await Promise.all([
    pool.query<RowDataPacket[]>(
      `SELECT DISTINCT TRIM(brand_name) AS b FROM product_report_data
        WHERE marketplace_id = ? AND brand_name IS NOT NULL AND TRIM(brand_name) <> '' LIMIT 50`, [marketplaceId]),
    pool.query<RowDataPacket[]>(
      `SELECT DISTINCT UPPER(asin1) AS a FROM product_report_data WHERE marketplace_id = ? AND asin1 IS NOT NULL AND asin1 <> ''`, [marketplaceId]),
  ]);
  return { brands: (b as RowDataPacket[]).map((r) => String(r['b'])), asins: new Set((a as RowDataPacket[]).map((r) => String(r['a']))) };
}

/**
 * Search-term spend and sales split into branded (the seller's brand names, or a product target
 * on their own ASIN) and non-branded. `extraBrands` adds names the listings report does not
 * carry (a sub-brand, a common misspelling).
 */
export async function brandedSplit(
  dbName: string, marketplaceId: string, per: Period,
  opts: { adTypes: readonly SearchTermAdType[]; spWindow?: AttributionWindow; extraBrands?: string; top?: number },
): Promise<BrandedResult> {
  const [rows, own] = await Promise.all([
    searchTermTotals(dbName, marketplaceId, per, opts.adTypes, opts.spWindow),
    sellerBrands(dbName, marketplaceId),
  ]);
  const brands = brandList(own.brands.join(','), opts.extraBrands);
  const isBranded = brandMatcher(brands, own.asins);
  const all = rows.reduce((t, r) => ({ spend: t.spend + r.spend, sales: t.sales + r.sales }), { spend: 0, sales: 0 });
  const side = (list: TermStats[]): BrandedSide => {
    const s = list.reduce((t, r) => ({ spend: t.spend + r.spend, sales: t.sales + r.sales, orders: t.orders + r.orders, clicks: t.clicks + r.clicks }), { spend: 0, sales: 0, orders: 0, clicks: 0 });
    return {
      terms: list.length, spend: round2(s.spend), sales: round2(s.sales), orders: s.orders, clicks: s.clicks, acos: acosOf(s.spend, s.sales),
      spend_share: all.spend > 0 ? round2((s.spend / all.spend) * 100) : null,
      sales_share: all.sales > 0 ? round2((s.sales / all.sales) * 100) : null,
      top: [...list].sort((x, y) => y.spend - x.spend || x.term.localeCompare(y.term)).slice(0, opts.top ?? 10)
        .map((r) => ({ term: r.term, spend: round2(r.spend), sales: round2(r.sales), orders: r.orders, acos: acosOf(r.spend, r.sales) })),
    };
  };
  return {
    brands_used: brands, own_asins: own.asins.size,
    branded: side(rows.filter((r) => isBranded(r.term))),
    non_branded: side(rows.filter((r) => !isBranded(r.term))),
  };
}
