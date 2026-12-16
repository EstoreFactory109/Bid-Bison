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
import { aggregateNgrams, isWastedGram, termMatchesNegative, termsWithAnyGram, wordsOf, type NgramStats, type TermStats } from '../utils/ngram.util.js';
import { wasteMinClicks } from '../utils/ai-raise.util.js';
import { brandList, brandMatcher } from '../utils/branded-terms.util.js';
import { matchGroupLabel, monthEnd, trendStart } from '../utils/search-insights.util.js';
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
  /**
   * What the wasted grams cost together, each search term counted ONCE: the distinct terms
   * that hold at least one wasted gram, with their spend. This is the money blocking all the
   * wasted grams would have saved over the period (not a forecast); the per-size figure above
   * overlaps and must not be read as a total.
   */
  wasted_terms: { terms: number; spend: number; clicks: number };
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

  const wastedTerms = termsWithAnyGram(rows, views.filter((g) => g.wasted));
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
    wasted_terms: { terms: wastedTerms.terms, spend: round2(wastedTerms.spend), clicks: wastedTerms.clicks },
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
  opts: {
    adTypes: readonly SearchTermAdType[]; spWindow?: AttributionWindow; extraBrands?: string; top?: number;
    /** The same period's searchTermTotals when the caller already read them (the PPC audit): not read again. */
    rows?: TermStats[];
  },
): Promise<BrandedResult> {
  const [rows, own] = await Promise.all([
    opts.rows ?? searchTermTotals(dbName, marketplaceId, per, opts.adTypes, opts.spWindow),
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

// ─── Search-term trends by month (#17) ───────────────────────────────────────

export interface TrendMonth { month: string; spend: number; sales: number; orders: number; clicks: number; acos: number | null; cvr: number | null; partial: boolean }

/**
 * Month by month figures of chosen search terms (or the period's top terms by spend), with the
 * month total of every search term beside them. A month that is not over yet (the last one) is
 * marked `partial`.
 */
export async function searchTermTrend(
  dbName: string, marketplaceId: string, to: string,
  opts: { adTypes: readonly SearchTermAdType[]; spWindow?: AttributionWindow; terms?: string[]; months: number; top: number },
): Promise<{ from: string; to: string; terms: Array<{ term: string; months: TrendMonth[] }>; all_terms: TrendMonth[] }> {
  const from = trendStart(to, opts.months);
  const term = normalizedSql('search_term');
  const sp = spCols(opts.spWindow);
  const pool = getTenantPool(dbName);
  const tables = opts.adTypes.map((t) => (t === 'SP' ? { ...SEARCH_TERM_REPORT.SP, sales: sp.sales, orders: sp.orders } : SEARCH_TERM_REPORT.SB));
  // One SELECT per ad type, UNION ALL: the same columns read from each table.
  const union = (select: (R: { sales: string; orders: string }) => string, extraWhere = '', extraParams: unknown[] = []) => ({
    sql: tables.map((R) => `SELECT ${select(R)} FROM ${R.table}
       WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND search_term IS NOT NULL AND search_term <> ''${extraWhere}`).join(' UNION ALL '),
    params: tables.flatMap(() => [marketplaceId, from, to, ...extraParams]),
  });

  let chosen = (opts.terms ?? []).map((t) => wordsOf(t).join(' ')).filter(Boolean);
  if (!chosen.length) {
    const q = union(() => `${term} AS term, cost`);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT term, SUM(cost) AS spend FROM (${q.sql}) x GROUP BY term ORDER BY spend DESC, term ASC LIMIT ?`, [...q.params, opts.top]);
    chosen = (rows as RowDataPacket[]).map((r) => String(r['term']));
  }
  const cols = (R: { sales: string; orders: string }) => `DATE_FORMAT(report_date, '%Y-%m') AS m, cost, ${R.sales} AS sales, ${R.orders} AS orders, clicks`;
  const sum = 'SUM(cost) AS spend, SUM(sales) AS sales, SUM(orders) AS orders, SUM(clicks) AS clicks';
  const all = union(cols);
  const perTerm = chosen.length
    ? union((R) => `${term} AS term, ${cols(R)}`, ` AND ${term} IN (${chosen.map(() => '?').join(', ')})`, chosen)
    : null;
  const [[allRows], termRows] = await Promise.all([
    pool.query<RowDataPacket[]>(`SELECT m, ${sum} FROM (${all.sql}) x GROUP BY m ORDER BY m`, all.params),
    perTerm
      ? pool.query<RowDataPacket[]>(`SELECT term, m, ${sum} FROM (${perTerm.sql}) x GROUP BY term, m ORDER BY term, m`, perTerm.params).then(([r]) => r)
      : Promise.resolve([] as RowDataPacket[]),
  ]);
  const view = (r: RowDataPacket): TrendMonth => {
    const spend = Number(r['spend'] ?? 0), sales = Number(r['sales'] ?? 0), orders = Number(r['orders'] ?? 0), clicks = Number(r['clicks'] ?? 0);
    const m = String(r['m']);
    return {
      month: m, spend: round2(spend), sales: round2(sales), orders, clicks, acos: acosOf(spend, sales),
      cvr: clicks > 0 ? round2((orders / clicks) * 100) : null, partial: to < monthEnd(m),
    };
  };
  const byTerm = new Map<string, TrendMonth[]>(chosen.map((t) => [t, []]));
  for (const r of termRows as RowDataPacket[]) byTerm.get(String(r['term']))?.push(view(r));
  return { from, to, terms: chosen.map((t) => ({ term: t, months: byTerm.get(t) ?? [] })), all_terms: (allRows as RowDataPacket[]).map(view) };
}

// ─── Match types side by side (#18) ──────────────────────────────────────────

/** SQL: the comparison group of one SP targeting row. */
const MATCH_GROUP_SQL = `CASE
    WHEN UPPER(match_type) IN ('EXACT', 'PHRASE', 'BROAD') THEN LOWER(match_type)
    WHEN UPPER(match_type) = 'TARGETING_EXPRESSION_PREDEFINED' THEN CONCAT('auto:', LOWER(COALESCE(targeting, '')))
    WHEN UPPER(match_type) = 'TARGETING_EXPRESSION' AND LOWER(COALESCE(targeting, '')) LIKE 'category%' THEN 'category'
    WHEN UPPER(match_type) = 'TARGETING_EXPRESSION' THEN 'product'
    ELSE 'other' END`;

export interface MatchTypeRow {
  group: string; label: string; spend: number; sales: number; orders: number; clicks: number; impressions: number;
  cpc: number | null; ctr: number | null; cvr: number | null; acos: number | null; roas: number | null; spend_share: number | null;
}

/**
 * Sponsored Products keywords and targets compared by how they match: exact, phrase, broad,
 * product (ASIN) targets, category targets and each automatic group.
 */
export async function matchTypeCompare(
  dbName: string, marketplaceId: string, per: Period, opts: { spWindow?: AttributionWindow; campaignId?: string },
): Promise<MatchTypeRow[]> {
  const sp = spCols(opts.spWindow);
  const params: unknown[] = [marketplaceId, per.from, per.to];
  let campaign = '';
  if (opts.campaignId) { campaign = ' AND campaign_id = ?'; params.push(opts.campaignId); }
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT ${MATCH_GROUP_SQL} AS g, SUM(cost) AS spend, SUM(${sp.sales}) AS sales, SUM(${sp.orders}) AS orders,
            SUM(clicks) AS clicks, SUM(impressions) AS impressions
       FROM sp_targeting_report WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?${campaign}
      GROUP BY g ORDER BY spend DESC`, params);
  const list = rows as RowDataPacket[];
  const total = list.reduce((t, r) => t + Number(r['spend'] ?? 0), 0);
  return list.map((r) => {
    const spend = Number(r['spend'] ?? 0), sales = Number(r['sales'] ?? 0), orders = Number(r['orders'] ?? 0);
    const clicks = Number(r['clicks'] ?? 0), impressions = Number(r['impressions'] ?? 0);
    const g = String(r['g']);
    return {
      group: g, label: matchGroupLabel(g), spend: round2(spend), sales: round2(sales), orders, clicks, impressions,
      cpc: clicks > 0 ? round2(spend / clicks) : null, ctr: impressions > 0 ? round2((clicks / impressions) * 100) : null,
      cvr: clicks > 0 ? round2((orders / clicks) * 100) : null, acos: acosOf(spend, sales), roas: spend > 0 ? round2(sales / spend) : null,
      spend_share: total > 0 ? round2((spend / total) * 100) : null,
    };
  });
}

// ─── What a set of negatives would have blocked (negative card) ─────────────

export interface NegativeImpact {
  from: string;
  to: string;
  /** Distinct search terms of the ad group the negatives match. */
  terms: number;
  spend: number;
  sales: number;
  orders: number;
  clicks: number;
}

/**
 * The 'negatives' card line: over the period, what the ad group's search terms that these
 * negatives match cost and brought (each term once, however many negatives match it). Sponsored
 * Products. A negative that matches terms with orders would also have stopped those sales, so
 * the orders are part of the answer.
 */
export async function negativeImpact(
  dbName: string, marketplaceId: string, per: Period,
  q: { campaignId: string; adGroupId: string; negatives: readonly string[]; matchType: 'NEGATIVE_EXACT' | 'NEGATIVE_PHRASE'; spWindow?: AttributionWindow },
): Promise<NegativeImpact> {
  const term = normalizedSql('search_term');
  const sp = spCols(q.spWindow);
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT ${term} AS term, SUM(cost) AS spend, SUM(${sp.sales}) AS sales, SUM(${sp.orders}) AS orders, SUM(clicks) AS clicks
       FROM sp_search_term_report
      WHERE marketplace_id = ? AND campaign_id = ? AND ad_group_id = ? AND report_date BETWEEN ? AND ?
        AND search_term IS NOT NULL AND search_term <> ''
      GROUP BY ${term}`,
    [marketplaceId, q.campaignId, q.adGroupId, per.from, per.to],
  );
  const out: NegativeImpact = { from: per.from, to: per.to, terms: 0, spend: 0, sales: 0, orders: 0, clicks: 0 };
  for (const r of rows as RowDataPacket[]) {
    const t = String(r['term'] ?? '');
    if (!q.negatives.some((n) => termMatchesNegative(t, n, q.matchType))) continue;
    out.terms++; out.spend += Number(r['spend'] ?? 0); out.sales += Number(r['sales'] ?? 0);
    out.orders += Number(r['orders'] ?? 0); out.clicks += Number(r['clicks'] ?? 0);
  }
  out.spend = round2(out.spend); out.sales = round2(out.sales);
  return out;
}
