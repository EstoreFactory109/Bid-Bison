import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { spCols } from '../utils/attribution-window.util.js';
import { sdBidControlRepository } from './sd-bid-control.repository.js';

/**
 * Product & Audience Targeting report.
 *
 * Every non-keyword target that spent money or served impressions in the date range:
 *   - Sponsored Products targets from `sp_targeting_report` — manual product/category
 *     targets (match_type TARGETING_EXPRESSION: asin="…", asin-expanded="…", category="…")
 *     and auto-targeting groups (TARGETING_EXPRESSION_PREDEFINED: close-match, loose-match,
 *     substitutes, complements).
 *   - Sponsored Display targets from `sd_targeting_report` — contextual product/category
 *     targets and audiences (views=…, purchases=…, audience=…).
 *
 * Keyword rows (BROAD / PHRASE / EXACT) are excluded — they belong on the Keyword Report.
 *
 * Read from the daily report tables, not from `all_targeting_list`: that table is a single
 * rolling 30-day aggregate per target, so it cannot answer an arbitrary date range. The
 * live bid is the exception — `bid-sync` keeps the authoritative current bid in
 * `all_targeting_list.keyword_bid` (keyed by target id + campaign + marketplace), so it is
 * joined in from there, falling back to the bid stamped on the latest SP report row.
 */

// SP sales/orders follow the request's attribution window via spCols() — 7-day by default,
// the window the Amazon Ads console reports Sponsored Products on for sellers, or 14-day
// when the seller picks it (see utils/attribution-window.util). SD has a single
// sales/purchases figure and is unaffected.

export type ProductAudienceTargetType = 'AUTO' | 'PRODUCT' | 'CATEGORY' | 'AUDIENCE';

export interface ProductAudienceTargetingFilters {
  marketplace_id?: string;
  profile_id?: string;
  start_date: string;
  end_date: string;
  campaign_type?: string;    // SPONSORED_PRODUCTS | SPONSORED_DISPLAY
  campaign_name?: string;
  target_type?: string;      // AUTO | PRODUCT | CATEGORY | AUDIENCE
  state?: string;            // ENABLED | PAUSED | ARCHIVED
  search?: string;           // free text on the targeting expression
  order_column?: string;
  order_value?: string;
}

const SORTABLE = new Set([
  'targeting', 'target_type', 'match_type', 'campaign_name', 'campaign_type', 'ad_group_name',
  'state', 'bid', 'impressions', 'clicks', 'CTR', 'spend', 'CPC', 'sales', 'orders', 'ACoS', 'RoAS',
]);

/** Latest value of a column within the GROUP BY (status/bid can change over the range). */
const latest = (col: string) =>
  `SUBSTRING_INDEX(GROUP_CONCAT(${col} ORDER BY report_date DESC SEPARATOR '\\n'), '\\n', 1)`;

export const targetingReportRepository = {
  async listProductAudienceTargets(
    dbName: string,
    q: ProductAudienceTargetingFilters,
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number; sumData: RowDataPacket | null }> {
    const pool = getTenantPool(dbName);
    const { sales: SP_SALES_COL, orders: SP_ORDERS_COL } = spCols();

    // Conditions shared by both source tables (both carry these columns).
    const baseConds: string[] = ['report_date BETWEEN ? AND ?'];
    const baseParams: unknown[] = [q.start_date, q.end_date];
    if (q.marketplace_id) { baseConds.push('marketplace_id = ?'); baseParams.push(q.marketplace_id); }
    if (q.profile_id)     { baseConds.push('profile_id = ?');     baseParams.push(q.profile_id); }
    if (q.campaign_name)  { baseConds.push('campaign_name LIKE ?'); baseParams.push(`%${q.campaign_name}%`); }

    const ct = (q.campaign_type ?? '').toUpperCase();
    const includeSp = !ct || ct === 'SPONSORED_PRODUCTS' || ct === 'SP';
    const includeSd = !ct || ct === 'SPONSORED_DISPLAY' || ct === 'SD';

    const branches: string[] = [];
    const branchParams: unknown[] = [];

    if (includeSp) {
      branches.push(`
        SELECT 'SPONSORED_PRODUCTS' AS campaign_type,
               keyword_id AS target_id,
               MAX(targeting) AS targeting,
               MAX(match_type) AS match_type,
               campaign_id, MAX(campaign_name) AS campaign_name,
               MAX(ad_group_id) AS ad_group_id, MAX(ad_group_name) AS ad_group_name,
               ${latest('ad_keyword_status')} AS state,
               ${latest('keyword_bid')} AS report_bid,
               marketplace_id,
               IFNULL(SUM(impressions),0) AS impressions,
               IFNULL(SUM(clicks),0) AS clicks,
               IFNULL(SUM(cost),0) AS spend,
               IFNULL(SUM(${SP_SALES_COL}),0) AS sales,
               IFNULL(SUM(${SP_ORDERS_COL}),0) AS orders
        FROM sp_targeting_report
        WHERE ${baseConds.join(' AND ')}
          AND keyword_id IS NOT NULL AND keyword_id != ''
          AND (match_type IN ('TARGETING_EXPRESSION','TARGETING_EXPRESSION_PREDEFINED')
               OR keyword_type IN ('TARGETING_EXPRESSION','TARGETING_EXPRESSION_PREDEFINED'))
        GROUP BY keyword_id, campaign_id, marketplace_id`);
      branchParams.push(...baseParams);
    }

    if (includeSd) {
      branches.push(`
        SELECT 'SPONSORED_DISPLAY' AS campaign_type,
               targeting_id AS target_id,
               MAX(COALESCE(NULLIF(targeting_text,''), targeting_expression)) AS targeting,
               'TARGETING_EXPRESSION' AS match_type,
               campaign_id, MAX(campaign_name) AS campaign_name,
               MAX(ad_group_id) AS ad_group_id, MAX(ad_group_name) AS ad_group_name,
               ${latest('ad_keyword_status')} AS state,
               NULL AS report_bid,
               marketplace_id,
               IFNULL(SUM(impressions),0) AS impressions,
               IFNULL(SUM(clicks),0) AS clicks,
               IFNULL(SUM(cost),0) AS spend,
               IFNULL(SUM(sales),0) AS sales,
               IFNULL(SUM(purchases),0) AS orders
        FROM sd_targeting_report
        WHERE ${baseConds.join(' AND ')}
          AND targeting_id IS NOT NULL AND targeting_id != ''
        GROUP BY targeting_id, campaign_id, marketplace_id`);
      branchParams.push(...baseParams);
    }

    if (!branches.length) return { rows: [], total: 0, sumData: null };

    // Target type from the expression text. SP predefined = auto; then product (asin…,
    // similar-product), category; every other SD expression is an audience (views=,
    // purchases=, audience=, lifestyle/in-market/interest segments).
    const targetTypeExpr = `
      CASE
        WHEN t.match_type = 'TARGETING_EXPRESSION_PREDEFINED' THEN 'AUTO'
        WHEN LOWER(t.targeting) LIKE 'asin%' OR LOWER(t.targeting) LIKE 'similarproduct%'
          OR LOWER(t.targeting) LIKE '%asinsameas%' THEN 'PRODUCT'
        WHEN LOWER(t.targeting) LIKE 'category%' THEN 'CATEGORY'
        WHEN t.campaign_type = 'SPONSORED_DISPLAY' THEN 'AUDIENCE'
        ELSE 'PRODUCT'
      END`;

    const inner = `
      SELECT t.*, ${targetTypeExpr} AS target_type,
             COALESCE(NULLIF(atl.keyword_bid, 0), t.report_bid + 0) AS bid
      FROM (${branches.join('\n UNION ALL \n')}) t
      LEFT JOIN all_targeting_list atl
        ON atl.keyword_id = t.target_id
       AND atl.campaign_id = t.campaign_id
       AND atl.marketplace_id = t.marketplace_id`;

    const outerConds: string[] = [];
    const outerParams: unknown[] = [];
    if (q.target_type) { outerConds.push('x.target_type = ?'); outerParams.push(q.target_type.toUpperCase()); }
    if (q.state)       { outerConds.push('UPPER(x.state) = ?'); outerParams.push(q.state.toUpperCase()); }
    if (q.search)      { outerConds.push('x.targeting LIKE ?'); outerParams.push(`%${q.search}%`); }
    const outerWhere = outerConds.length ? `WHERE ${outerConds.join(' AND ')}` : '';

    const params = [...branchParams, ...outerParams];
    const col = q.order_column && SORTABLE.has(q.order_column) ? q.order_column : 'spend';
    const dir = q.order_value === 'SORT_ASC' ? 'ASC' : 'DESC';

    const rowsSql = `
      SELECT x.target_id, x.targeting, x.target_type, x.match_type, x.campaign_type,
             x.campaign_id, x.campaign_name, x.ad_group_id, x.ad_group_name, x.state,
             x.marketplace_id,
             ROUND(x.bid, 2) AS bid,
             x.impressions, x.clicks,
             ROUND(x.spend, 2) AS spend,
             ROUND(x.sales, 2) AS sales,
             x.orders,
             ROUND(IFNULL((x.clicks / NULLIF(x.impressions,0)) * 100, 0), 2) AS CTR,
             ROUND(IFNULL(x.spend / NULLIF(x.clicks,0), 0), 2) AS CPC,
             ROUND(IFNULL((x.spend / NULLIF(x.sales,0)) * 100, 0), 2) AS ACoS,
             ROUND(IFNULL(x.sales / NULLIF(x.spend,0), 0), 2) AS RoAS
      FROM (${inner}) x
      ${outerWhere}
      ORDER BY ${col} ${dir}, x.target_id
      LIMIT ? OFFSET ?`;

    // Totals are ratios of the summed metrics, never sums of per-row ratios.
    const sumSql = `
      SELECT COUNT(*) AS total,
             IFNULL(SUM(x.impressions),0) AS total_impressions,
             IFNULL(SUM(x.clicks),0) AS total_clicks,
             ROUND(IFNULL(SUM(x.spend),0),2) AS total_spend,
             ROUND(IFNULL(SUM(x.sales),0),2) AS total_sales,
             IFNULL(SUM(x.orders),0) AS total_orders,
             ROUND(IFNULL((SUM(x.clicks) / NULLIF(SUM(x.impressions),0)) * 100, 0), 2) AS total_CTR,
             ROUND(IFNULL(SUM(x.spend) / NULLIF(SUM(x.clicks),0), 0), 2) AS total_CPC,
             ROUND(IFNULL((SUM(x.spend) / NULLIF(SUM(x.sales),0)) * 100, 0), 2) AS total_ACoS,
             ROUND(IFNULL(SUM(x.sales) / NULLIF(SUM(x.spend),0), 0), 2) AS total_RoAS
      FROM (${inner}) x
      ${outerWhere}`;

    const [[rows], [sumRows]] = await Promise.all([
      pool.query<RowDataPacket[]>(rowsSql, [...params, limit, offset]),
      pool.query<RowDataPacket[]>(sumSql, params),
    ]);

    const sumData = sumRows[0] ?? null;
    // SD rows whose bid Amazon sets (cost control rule): amazon_controls_bid / goal_cpc.
    const marked = await sdBidControlRepository.annotate(dbName, rows, q.marketplace_id) as RowDataPacket[];
    return { rows: marked, total: Number(sumData?.['total'] ?? 0), sumData };
  },
};
