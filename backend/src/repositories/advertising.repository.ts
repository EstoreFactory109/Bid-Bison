import type { Pool, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { TIMEZONE_BY_MARKETPLACE } from '../utils/marketplace.data.js';
import { addedBySql, parseAddedBy } from '../utils/negative-origin.util.js';
import { buildHavingClause, parseMetricFilters } from '../utils/advertising-filter.util.js';
import {
  currentAttributionWindow, spCols, snapshotSalesExpr, snapshotOrdersExpr,
} from '../utils/attribution-window.util.js';
import {
  kpiSql, ratioSql, SB_SD_KPI, AS_FRACTION, BARE, type KpiSql,
} from '../utils/kpi-sql.util.js';
import { ensureAppliedRuleLogSchema } from '../lib/applied-rule-log-schema.js';
import type {
  CampaignListQuery, AdGroupListQuery, AllCampaignsQuery, MetricFilter,
  AmazonNegativeRow, NegativeAdType, NegativeDeleteTarget, NegativeEntity,
} from '../types/advertising.types.js';
import { userRepository } from './user.repository.js';
import { normalizedSql } from './keyword-entity.repository.js';
import { asinFromTargetingSql } from './product-target-entity.repository.js';
import { sdBidControlRepository } from './sd-bid-control.repository.js';
import { logger } from '../utils/logger.js';
import { noteIncomplete } from '../utils/memory-cache.util.js';
import { negateLogSql } from '../utils/harvest-log.util.js';
import { reportAccessIssues } from '../utils/sp-report-access.util.js';
import { portfolioYmd } from '../utils/portfolio-budget.util.js';
import { daypartingRestoreService } from '../services/dayparting-restore.service.js';

/**
 * Sponsored Products on the fixed 7-day columns, whatever the request's attribution window:
 * the campaign snapshot (B Mate, AI context) and the KPI history read these.
 */
const SP_7D_KPI = kpiSql({ sales: 'sales7d', orders: 'purchases7d' });

/**
 * The fallback of a dashboard read that failed: no rows, so the page still renders, and the
 * answer is marked incomplete so the dashboard cache does not keep it (memory-cache.util).
 */
function noRowsIncomplete(): [RowDataPacket[], null] {
  noteIncomplete();
  return [[], null];
}

/** One row per report day and ad type, as getRawMetrics returns them. */
export interface DailyAdRows { sp: RowDataPacket[]; sb: RowDataPacket[]; sd: RowDataPacket[] }

/**
 * Ratio columns of one all_targeting_list / all_search_term_list row. Those rows already hold
 * the totals (no SUM); sales follow the request's attribution window (snapshotSalesExpr).
 */
function snapshotRowKpis(): string {
  const k = kpiSql({ sales: snapshotSalesExpr(), sum: false });
  return `
              ${k.roas()} AS RoAS,
              ${k.roasPercent()} AS RoAS_per,
              ${k.acos()} AS ACoS,
              ${k.spc()} AS SPC,
              ${k.cpc()} AS CPC,
              ${k.cpm()} AS CPM,
              ${k.spm()} AS SPM,
              ${k.ctr()} AS CTR`;
}

/**
 * cpc, ctr, cvr, roas, acos (lower-case keys, CTR/CVR/ACoS as percents): the per-campaign
 * snapshot, the KPI history and the top-campaigns query share this column list.
 */
const campaignKpiColumns = (k: KpiSql): string => `
              ${k.cpc()} AS cpc,
              ${k.ctr()} AS ctr,
              ${k.cvr()} AS cvr,
              ${k.roas()} AS roas,
              ${k.acos()} AS acos`;

// Tenant DBs whose sb_campaigns_list unique index has been ensured this process.
const sbCampaignIndexEnsured = new Set<string>();

/**
 * One row of advertising_product_ads, as the state read/write helpers address it.
 *
 * `state` is nullable on purpose: an ad id Amazon no longer returns (archived, or
 * deleted outside Bid-Bison) is recorded with a null state so the list stops asking
 * Amazon about it on every page load, while still rendering as unknown rather than
 * guessing ENABLED.
 */
export interface ProductAdStateEntry {
  marketplace_id: string;
  product_ad_id: string;
  state: string | null;
  campaign_id?: string | null;
  ad_group_id?: string | null;
  asin?: string | null;
  sku?: string | null;
  advertising_type?: string | null;
  /** 'manual' | 'sku_bulk'. Omitted for a plain hydration from Amazon. */
  state_source?: string | null;
}

/** One row written into sb_campaigns_list. `creative`/`landing_page` are JSON strings. */
export interface SbCampaignUpsertRow {
  campaign_id: string;
  marketplace_id: string;
  campaign_name?: string | null;
  budget?: number | null;
  budget_type?: string | null;
  state?: string | null;
  serving_status?: string | null;
  start_date?: string | null;
  portfolio_id?: string | null;
  profile_id?: string | null;
  ad_format?: string | null;
  brand_entity_id?: string | null;
  creative?: string | null;
  landing_page?: string | null;
}

const CAMPAIGN_ORDER_COLS = new Set([
  'id', 'campaign_name', 'ad_type', 'state', 'budget_amount',
  'budget_type', 'start_date', 'end_date', 'created_at', 'updated_at',
]);

// Alert types whose json_data carries a parent_asin/asin1 (or asin) pair — see
// PRODUCT_COLS and the buyBox_affected_products/sales_price_changes/diff_sku_of_same_asin
// queries in recommendation.worker.ts. Used to group child ASINs under their parent
// in the recommendation-alerts UI without touching the order of every other alert type.
const PRODUCT_ALERT_TYPES_WITH_PARENT_ASIN = new Set([
  'out_of_stock', 'incomplete_products', 'inactive_products', 'product_issue_duration',
  'non_advertised', 'ineligible_ads', 'sales_price_changes', 'diff_sku_of_same_asin',
  'buyBox_affected_products',
]);

// Convert the 168-cell (7 days × 24 hours) matrix into the window-based schedule
// format that the dayparting-execution worker reads from adv_day_parting.
function buildAdvDaypartingSchedule(
  config: Array<{ day_name: string; time_value: string; cell_value: number }>,
  timezone = 'UTC',
): string {
  const DAY_NUM: Record<string, number> = {
    sunday: 0, monday: 1, tuesday: 2, wednesday: 3,
    thursday: 4, friday: 5, saturday: 6,
  };

  // Build dayNum → hour → multiplier lookup
  const matrix = new Map<number, Map<number, number>>();
  for (const cfg of config) {
    const dn = DAY_NUM[cfg.day_name.toLowerCase()];
    if (dn === undefined) continue;
    const hour = parseInt((cfg.time_value ?? '00:00').split(':')[0], 10);
    if (isNaN(hour)) continue;
    if (!matrix.has(dn)) matrix.set(dn, new Map());
    matrix.get(dn)!.set(hour, cfg.cell_value);
  }

  const windows: Array<{
    day_of_week: number; start_hour: number; end_hour: number;
    bid_multiplier: number; is_active: boolean;
  }> = [];

  for (const [dayNum, hourMap] of matrix.entries()) {
    let runStart = -1;
    let runMult  = 1;
    for (let h = 0; h <= 24; h++) {
      const mult = h < 24 ? (hourMap.get(h) ?? 1) : 1; // sentinel at 24 flushes last run
      if (runStart === -1) {
        if (mult !== 1) { runStart = h; runMult = mult; }
      } else if (mult !== runMult) {
        windows.push({ day_of_week: dayNum, start_hour: runStart, end_hour: h, bid_multiplier: runMult, is_active: true });
        runStart = mult !== 1 ? h : -1;
        runMult  = mult !== 1 ? mult : 1;
      }
    }
  }

  return JSON.stringify({ timezone, windows });
}

/**
 * Rewrites the adv_day_parting bridge rows for a set of campaigns.
 *
 * `adv_day_parting` is what the execution worker reads; `day_parting_data.status` is what the
 * UI shows. They used to drift freely: create/update hardcoded 'ACTIVE' and the toggle only
 * ever wrote day_parting_data. That meant a schedule the user had switched OFF kept executing,
 * and — as observed in production — switching one ON did nothing at all. Every write path now
 * goes through here so the two can only ever agree.
 */
async function syncAdvDaypartingRows(
  pool: Pool,
  opts: {
    campaigns: Array<{ campaign_id: string; campaign_name?: string; marketplace_id?: string }>;
    defaultMarketplaceId?: string;
    config: Array<{ day_name: string; time_value: string; cell_value: number }>;
    active: boolean;
    // Autopilot schedules only. undefined = keep whatever the campaign's existing row had.
    bidCeiling?: number | null;
    bidFloor?: number | null;
  },
): Promise<void> {
  const status = opts.active ? 'ACTIVE' : 'PAUSED';
  for (const c of opts.campaigns) {
    const mid = c.marketplace_id ?? opts.defaultMarketplaceId ?? null;
    // Timezone comes from the marketplace, not a hardcoded 'UTC'. The worker prefers the
    // column, so a UK schedule now evaluates its windows on London time (BST included).
    // schedule_data is built per campaign with the same zone so the two can't disagree.
    const timezone = (mid && TIMEZONE_BY_MARKETPLACE[mid]) || 'UTC';
    const scheduleData = buildAdvDaypartingSchedule(opts.config, timezone);
    let bidCeiling = opts.bidCeiling;
    let bidFloor = opts.bidFloor;
    if (bidCeiling === undefined || bidFloor === undefined) {
      // SELECT * so a tenant the column backfill has not reached yet still works.
      const [prev] = await pool.query<RowDataPacket[]>(
        `SELECT * FROM adv_day_parting WHERE campaign_id = ? AND marketplace_id = ? LIMIT 1`,
        [c.campaign_id, mid],
      ).catch(() => [[] as RowDataPacket[], null]);
      const row = (prev as RowDataPacket[])[0];
      if (bidCeiling === undefined) bidCeiling = row?.['bid_ceiling'] != null ? Number(row['bid_ceiling']) : null;
      if (bidFloor === undefined) bidFloor = row?.['bid_floor'] != null ? Number(row['bid_floor']) : null;
    }
    await pool.query(
      `DELETE FROM adv_day_parting WHERE campaign_id = ? AND marketplace_id = ?`,
      [c.campaign_id, mid],
    ).catch(() => null);
    // The limit columns are named only when set, for the same reason.
    const cols = ['marketplace_id', 'campaign_id', 'campaign_name', 'timezone', 'status', 'schedule_data'];
    const vals: unknown[] = [mid, c.campaign_id, c.campaign_name ?? null, timezone, status, scheduleData];
    if (bidCeiling != null) { cols.push('bid_ceiling'); vals.push(bidCeiling); }
    if (bidFloor != null)   { cols.push('bid_floor');   vals.push(bidFloor); }
    await pool.query(
      `INSERT INTO adv_day_parting (${cols.join(', ')}, created_at, updated_at)
       VALUES (${cols.map(() => '?').join(', ')}, NOW(), NOW())`,
      vals,
    ).catch(() => null);
  }
}

/**
 * Propagates a schedule's on/off state to the adv_day_parting rows the executor reads, without
 * touching schedule_data or the campaign set.
 *
 * Must be called from EVERY path that can change day_parting_data.status. The Day-Parting
 * screen's Status switch does not call the /toggle endpoint — it sends a status-only
 * `PUT /advertising/day-parting/:id`, i.e. updateDayparting — so fixing only
 * toggleDaypartingStatus left the switch just as disconnected as before.
 */
async function setAdvDaypartingStatus(
  pool: Pool,
  dayPartingDataId: number,
  active: boolean,
): Promise<void> {
  const [camps] = await pool.query<RowDataPacket[]>(
    `SELECT DISTINCT campaign_id, marketplace_id FROM day_parting_campaign WHERE day_parting_id = ?`,
    [dayPartingDataId],
  ).catch(() => [[] as RowDataPacket[], null]);

  for (const c of (camps as RowDataPacket[])) {
    await pool.query(
      `UPDATE adv_day_parting SET status = ?, updated_at = NOW()
       WHERE campaign_id = ? AND marketplace_id = ?`,
      [active ? 'ACTIVE' : 'PAUSED', c['campaign_id'], c['marketplace_id']],
    ).catch(() => null);
  }
}

/** Accepts 1 / '1' / 'ACTIVE' (and their falsy counterparts) as "on". */
function isActiveStatus(status: unknown): boolean {
  if (typeof status === 'number') return status === 1;
  const s = String(status ?? '').trim().toUpperCase();
  return s === '1' || s === 'ACTIVE';
}

/**
 * SPONSORED PRODUCTS ATTRIBUTION WINDOW. The report and dashboard queries below read SP
 * sales / orders through `spCols()` (raw SP report tables) or `snapshotSalesExpr()` /
 * `snapshotOrdersExpr()` (the mixed-ad-type all_targeting_list / all_search_term_list
 * snapshots), which resolve to the 7- or 14-day columns the current request asked for
 * (default 7-day; see utils/attribution-window.util). Output keys never change — `sales14d`,
 * `sales7d`, `sales`, `orders` are wire names the client renders, whatever window fills them.
 *
 * Deliberately NOT window-aware (always 7-day): getCampaignMetricsSnapshot, getKpiHistory and
 * getTopCampaignsBySpend, which feed autopilot, AI, recommendations and lifecycle emails, and
 * the Keyword Harvesting search-term source below.
 */

/**
 * The search-term rows the Keyword Harvesting tab reads from, as one derived table `s`.
 *
 * Sponsored Products and Sponsored Brands keep search terms in two tables with different
 * names for the same things — SP's `sales7d`/`purchases7d`, SB's plain `sales`/`purchases`.
 * The SB branch is renamed to the SP names so every expression above it (the SELECT, the
 * metric filters, the sort) serves both without a second set of formulas. SP reads its 7-day
 * columns because that is the window the Amazon Ads console reports Sponsored Products on
 * (see SP_HAVING_MAP in advertising-filter.util); SB has only the one figure.
 *
 * Marketplace and date range are applied INSIDE each branch, where the report tables'
 * indexes can serve them; MySQL does not reliably push an outer WHERE down through a UNION.
 *
 * With `hideExisting`, an anti-join against keywords already in place: any EXACT, PHRASE or
 * BROAD keyword in the marketplace that is not archived. Those three match types exist only
 * in manual targeting — an auto campaign targets with predefined expressions, never keywords —
 * so the match type alone is the manual-campaign test. Joining all_campaign_list for
 * `targeting_settings = 'MANUAL'` instead would miss Sponsored Brands, whose campaigns carry
 * no targeting setting. Any match type counts, by the seller's choice: a term that is
 * already a Broad keyword is not offered again as an Exact one.
 *
 * Also hidden with `hideExisting`: terms that are an active negative keyword anywhere in the
 * marketplace (the seller has already ruled them out), and ASIN-shaped terms that are already
 * a product target or negative product target — an ASIN is harvested as a product target, not
 * a keyword. Every text comparison is case-, edge- and inner-whitespace-insensitive
 * (normalizedSql).
 */
function searchTermSource(
  q: { marketplace_id: string; start_date?: string; end_date?: string },
  withSb: boolean,
  hideExisting: boolean,
): { from: string; fromParams: unknown[] } {
  const branchConds = ['marketplace_id = ?', 'search_term IS NOT NULL', "search_term <> ''"];
  const branchParams: unknown[] = [q.marketplace_id];
  if (q.start_date && q.end_date) {
    branchConds.push('report_date BETWEEN ? AND ?');
    branchParams.push(q.start_date, q.end_date);
  }
  // ASIN search terms are listed too: the create endpoints turn them into product targets
  // (never keywords), and the anti-join below hides ASINs that are already targeted.
  const bw = branchConds.join(' AND ');
  const cols =
    'search_term, keyword, match_type, campaign_id, campaign_name, ad_group_id, ad_group_name, ' +
    'campaign_status, ad_keyword_status, report_date, impressions, clicks, cost, marketplace_id';

  const sp = `SELECT ${cols}, sales7d, purchases7d, 'SPONSORED_PRODUCTS' AS campaign_type
                FROM sp_search_term_report WHERE ${bw}`;
  const sb = `SELECT ${cols}, sales AS sales7d, purchases AS purchases7d, 'SPONSORED_BRANDS' AS campaign_type
                FROM sb_search_term_report WHERE ${bw}`;

  let from = withSb ? `(${sp} UNION ALL ${sb}) s` : `(${sp}) s`;
  const fromParams: unknown[] = withSb ? [...branchParams, ...branchParams] : [...branchParams];

  if (hideExisting) {
    // Three sources for "already a keyword", because no single one is complete:
    //
    //  1. all_targeting_list — the synced keywords. Holds the text for Sponsored Products.
    //  2. Sponsored Brands keywords. The sync stores their ids but NOT their text (both
    //     `keyword` and `targeting` come back null), so on their own they match nothing. The
    //     SB search-term report carries the triggering keyword's text against its id, which
    //     recovers every SB keyword that has ever served — measured 39 of 62 on a live account;
    //     the rest have no impressions to recover a text from.
    //  3. What Bid Bison itself harvested and has not yet seen synced. targeting-sync runs
    //     daily, so without this a keyword added this morning is offered again this afternoon.
    const kw = `match_type IN ('EXACT', 'PHRASE', 'BROAD')
                AND COALESCE(UPPER(ad_keyword_status), '') <> 'ARCHIVED'`;
    const sbRecovered = withSb
      ? `UNION
         SELECT LOWER(st.keyword) AS kw
           FROM all_targeting_list a
           JOIN sb_search_term_report st
             ON st.keyword_id = a.keyword_id AND st.marketplace_id = a.marketplace_id
          WHERE a.marketplace_id = ? AND a.campaign_type = 'SPONSORED_BRANDS'
            AND a.match_type IN ('EXACT', 'PHRASE', 'BROAD')
            AND COALESCE(UPPER(a.ad_keyword_status), '') <> 'ARCHIVED'
            AND NULLIF(st.keyword, '') IS NOT NULL`
      : '';
    //  4. The full keyword list bid-sync mirrors from Amazon (advertising_keyword_targeting).
    //     Sources 1–2 come from the targeting REPORTS, which only carry keywords that served
    //     in the last 30 days — a keyword with no recent impressions (new, or paused a while)
    //     was invisible to them and was offered back to the seller as a "new" keyword.
    //  5. Active negative keywords (synced) — a term the seller has already blocked.
    // Texts are normalised the same way on both sides of the join (case, outer and repeated
    // inner whitespace), so "Dog  Bed " and "dog bed" are the same keyword.
    from += ` LEFT JOIN (
        SELECT DISTINCT ${normalizedSql('kw')} AS kw FROM (
          SELECT COALESCE(NULLIF(keyword, ''), targeting) AS kw
            FROM all_targeting_list
           WHERE marketplace_id = ? AND ${kw}
             AND COALESCE(NULLIF(keyword, ''), targeting) IS NOT NULL
          ${sbRecovered}
          UNION
          SELECT keyword_text AS kw
            FROM adv_applied_rule_logs
           WHERE marketplace_id = ? AND rule_type = 'search_term' AND status = 'success'
             AND NOT ${negateLogSql()}
             AND NULLIF(keyword_text, '') IS NOT NULL
          UNION
          SELECT keyword_text AS kw
            FROM advertising_keyword_targeting
           WHERE marketplace_id = ? AND match_type IN ('EXACT', 'PHRASE', 'BROAD')
             AND COALESCE(UPPER(state), '') <> 'ARCHIVED'
             AND NULLIF(keyword_text, '') IS NOT NULL
          UNION
          SELECT keyword_text AS kw
            FROM advertising_negative_keywords
           WHERE marketplace_id = ? AND deleted_at IS NULL
             AND COALESCE(UPPER(state), '') <> 'ARCHIVED'
             AND NULLIF(keyword_text, '') IS NOT NULL
          -- 6–8. ASIN search terms already product-targeted: the report-derived targets
          --      (asin="B0…"), the full SP targeting-clause mirror bid-sync keeps, and ASINs the
          --      seller has negatively targeted. (Bid Bison's own harvests are source 3.)
          UNION
          SELECT ${asinFromTargetingSql('targeting')} AS kw
            FROM all_targeting_list
           WHERE marketplace_id = ? AND match_type = 'TARGETING_EXPRESSION'
             AND COALESCE(UPPER(ad_keyword_status), '') <> 'ARCHIVED'
          UNION
          SELECT targeting_expression_value AS kw
            FROM advertising_product_targeting
           WHERE marketplace_id = ? AND UPPER(targeting_expression_type) = 'ASIN_SAME_AS'
             AND COALESCE(UPPER(product_targeting_state), '') <> 'ARCHIVED'
          UNION
          SELECT expression_value AS kw
            FROM advertising_negative_product_targeting
           WHERE marketplace_id = ? AND deleted_at IS NULL
             AND UPPER(expression_type) = 'ASIN_SAME_AS'
             AND COALESCE(UPPER(state), '') <> 'ARCHIVED'
        ) known WHERE kw IS NOT NULL
      ) ex ON ex.kw = ${normalizedSql('s.search_term')}`;
    fromParams.push(q.marketplace_id);
    if (withSb) fromParams.push(q.marketplace_id);
    fromParams.push(q.marketplace_id, q.marketplace_id, q.marketplace_id);
    fromParams.push(q.marketplace_id, q.marketplace_id, q.marketplace_id);
  }

  return { from, fromParams };
}

export interface CampaignMetaFilter {
  marketplace_id?: string; profile_id?: string; campaign_name?: string; ad_type?: string;
  state?: string; targeting_settings?: string; budget_type?: string; portfolio_id?: string;
}

/**
 * The campaign-list filters, shared by the paged list and the full list / export so the
 * two cannot drift (the full list had silently lost budget_type and portfolio_id).
 */
function campaignMetaFilters(q: CampaignMetaFilter): { where: string; params: unknown[] } {
  const conds: string[] = [];
  const params: unknown[] = [];
  if (q.marketplace_id)    { conds.push('marketplace_id = ?');     params.push(q.marketplace_id); }
  if (q.profile_id)        { conds.push('profile_id = ?');         params.push(q.profile_id); }
  if (q.campaign_name)     { conds.push('campaign_name LIKE ?');   params.push(`%${q.campaign_name}%`); }
  if (q.ad_type)           { conds.push('ad_type = ?');            params.push(q.ad_type); }
  if (q.state)             { conds.push('UPPER(state) = ?');       params.push(q.state.toUpperCase()); }
  if (q.targeting_settings){ conds.push('targeting_settings = ?'); params.push(q.targeting_settings); }
  if (q.budget_type)       { conds.push('budget_type = ?');        params.push(q.budget_type); }
  if (q.portfolio_id)      { conds.push('portfolio_id LIKE ?');    params.push(`%${q.portfolio_id}%`); }
  return { where: conds.length ? `WHERE ${conds.join(' AND ')}` : '', params };
}

/**
 * Optimizer hint for a scan of sp_advertised_product_report over a report window: read it
 * through (marketplace_id, report_date), or campaign_id when a campaign is filtered.
 *
 * Left alone, MySQL reads every row of the marketplace through (marketplace_id, ad_id) to
 * save a sort, then drops the rows outside the window: 331k rows for 55k on account 192
 * (Nov 2026), 0.75 s, against 0.16 s for the window range. Its row estimate for that range
 * is about twice the real count, so it never picks it, and excluding the ad_id index alone
 * makes it scan the whole table. An index missing on some tenant only makes MySQL ignore
 * the hint with a warning; the query still runs. Both indexes are in the table definition
 * (migration/user_migrations/advertising/sp_advertised_product_report.ts).
 */
function reportWindowHint(tableOrAlias: string): string {
  return `/*+ INDEX(${tableOrAlias} \`idx-sp_advertised_product_report-marketplace_report_date\`, \`idx-sp_advertised_product_report-campaign_id\`) */`;
}

/** A list query that failed: logged, then read as no rows (what these lists always returned). */
function listQueryFailed(what: string, dbName: string) {
  return (err: unknown): [RowDataPacket[], null] => {
    logger.warn(`${what} failed for ${dbName} - ${(err as Error).message}`);
    return [[] as RowDataPacket[], null];
  };
}

/**
 * A page whose rows carry the total as a `total_rows` window column. The column is taken
 * off each row; a page past the end has no row to read it from, so countAll answers then.
 */
async function withWindowTotal(
  rows: RowDataPacket[],
  offset: number,
  countAll: () => Promise<number>,
): Promise<{ rows: RowDataPacket[]; total: number }> {
  if (!rows.length) return { rows, total: offset > 0 ? await countAll() : 0 };
  const total = Number(rows[0]?.['total_rows'] ?? 0);
  for (const row of rows) delete row['total_rows'];
  return { rows, total };
}

/** Statuses written to adv_applied_rule_logs: applied, test run, refused, and an explicit no-action. */
const APPLIED_LOG_STATUSES = new Set(['success', 'dry_run', 'failed', 'skipped']);

/**
 * One row per order line of the orders report, cancellations dropped, duplicates collapsed:
 * the one definition of a store sale (getOrderSales, getOrderSalesByAsin). `extraCols` adds
 * aggregated columns (each starting with ", "). Params: marketplace_id, start date, end date.
 */
function orderLinesSql(extraCols = ''): string {
  return `
      SELECT purchase_date_n AS report_date, amazon_order_id, sku,
             MAX(item_price) AS item_price${extraCols}
      FROM order_report_data
      WHERE marketplace_id = ? AND purchase_date_n BETWEEN ? AND ?
        AND COALESCE(order_status, '') NOT LIKE 'Cancel%'
        AND COALESCE(item_status, '')  NOT LIKE 'Cancel%'
      GROUP BY purchase_date_n, amazon_order_id, sku`;
}

export const advertisingRepository = {

  async listCampaigns(
    dbName: string,
    q: CampaignListQuery,
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    const conds: string[] = ['marketplace_id = ?'];
    const params: unknown[] = [q.marketplace_id];

    if (q.campaign_name) { conds.push('campaign_name LIKE ?'); params.push(`%${q.campaign_name}%`); }
    if (q.ad_type)        { conds.push('ad_type = ?');         params.push(q.ad_type); }
    if (q.targeting_settings) { conds.push('targeting_settings = ?'); params.push(q.targeting_settings); }
    if (q.state)          { conds.push('state = ?');           params.push(q.state); }
    if (q.portfolio_id)   { conds.push('portfolio_id LIKE ?'); params.push(`%${q.portfolio_id}%`); }

    const where = `WHERE ${conds.join(' AND ')}`;
    const col = q.order_column && CAMPAIGN_ORDER_COLS.has(q.order_column) ? q.order_column : 'id';
    const dir = q.order_value === 'SORT_ASC' ? 'ASC' : 'DESC';

    // Counted with this list's own conditions (not countCampaigns), so the total matches the rows.
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) as total FROM (SELECT DISTINCT campaign_id, ad_type FROM all_campaign_list ${where}) _sub`, params,
    );
    const total = Number((countRows[0] as Record<string, unknown> | undefined)?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT t.id, t.ad_type, t.campaign_id, t.portfolio_id, t.campaign_name, t.start_date, t.end_date,
              t.state, t.delivery_status, t.bid_strategy, t.budget_type, t.budget_amount, t.budget_currency,
              t.targeting_settings, t.marketplace, t.marketplace_id, t.profile_id, t.status
       FROM all_campaign_list t
       INNER JOIN (
         SELECT campaign_id, ad_type, MAX(id) AS max_id
         FROM all_campaign_list ${where}
         GROUP BY campaign_id, ad_type
       ) dedup ON t.id = dedup.max_id
       ORDER BY t.${col} ${dir} LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    return { rows, total };
  },

  async listAllCampaigns(dbName: string, q: AllCampaignsQuery): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id)  { conds.push('marketplace_id = ?');     params.push(q.marketplace_id); }
    if (q.targeting_type)  { conds.push('targeting_settings = ?'); params.push(q.targeting_type); }
    if (q.campaign_type) {
      const types = q.campaign_type.split(',').map(s => s.trim()).filter(Boolean);
      if (types.length) {
        conds.push(`ad_type IN (${types.map(() => '?').join(',')})`);
        params.push(...types);
      }
    }

    // One row per campaign, the newest (MAX(id)), as listAllCampaignsMeta: the sync can append
    // a campaign more than once, and an old row's ENABLED used to list a campaign that is now
    // paused, or list it twice (Alfresco, Dec 2026: the Day Parting picker held 92 campaigns
    // against 70 enabled). The state filter reads the newest row only.
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const stateWhere = q.state ? 'WHERE UPPER(t.state) = ?' : '';
    if (q.state) params.push(q.state.toUpperCase());
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT t.id, t.ad_type AS campaign_type, t.state, t.campaign_id, t.campaign_name
       FROM all_campaign_list t
       INNER JOIN (
         SELECT campaign_id, ad_type, MAX(id) AS max_id
         FROM all_campaign_list ${where}
         GROUP BY campaign_id, ad_type
       ) dedup ON t.id = dedup.max_id
       ${stateWhere}`,
      params,
    );
    return rows;
  },

  async listAdGroupsByCampaigns(
    dbName: string,
    q: { marketplace_id: string; campaign_ids?: string[] },
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);

    // Build WHERE fragments for each table. We repeat params for each sub-select in the UNION.
    const conds: string[] = ['ad_group_id IS NOT NULL', "ad_group_id != ''"];
    const baseParams: unknown[] = [];

    if (q.marketplace_id) { conds.push('marketplace_id = ?'); baseParams.push(q.marketplace_id); }
    if (q.campaign_ids?.length) {
      conds.push(`campaign_id IN (${q.campaign_ids.map(() => '?').join(',')})`);
      baseParams.push(...q.campaign_ids);
    }

    const where = `WHERE ${conds.join(' AND ')}`;
    // Repeat params for all 4 sub-selects in the UNION
    const allParams = [...baseParams, ...baseParams, ...baseParams, ...baseParams];

    // UNION across all ad-group sources so we always find data regardless of which
    // pipeline/worker has run. DISTINCT via outer GROUP BY dedups across sources.
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, ad_group_id, MAX(ad_group_name) AS ad_group_name,
              MAX(campaign_name) AS campaign_name, MAX(campaign_type) AS campaign_type
       FROM (
         SELECT campaign_id, ad_group_id, ad_group_name, campaign_name, campaign_type
         FROM all_targeting_list ${where}
         UNION ALL
         SELECT campaign_id, ad_group_id, ad_group_name, campaign_name, 'SPONSORED_PRODUCTS' AS campaign_type
         FROM sp_campaign_ad_group_report ${where}
         UNION ALL
         SELECT campaign_id, ad_group_id, ad_group_name, campaign_name, 'SPONSORED_BRANDS' AS campaign_type
         FROM sb_ad_group_report ${where}
         UNION ALL
         SELECT campaign_id, ad_group_id, ad_group_name, campaign_name, 'SPONSORED_DISPLAY' AS campaign_type
         FROM sd_ad_group_report ${where}
       ) t
       GROUP BY campaign_id, ad_group_id
       ORDER BY ad_group_name
       LIMIT 2000`,
      allParams,
    ).catch(() => [[] as RowDataPacket[], null]);

    if ((rows as RowDataPacket[]).length > 0) return rows as RowDataPacket[];

    // Last resort: sp_targeting_report (raw SP report data)
    const spConds = ['marketplace_id = ?'];
    const spParams: unknown[] = [q.marketplace_id ?? ''];
    if (q.campaign_ids?.length) {
      spConds.push(`campaign_id IN (${q.campaign_ids.map(() => '?').join(',')})`);
      spParams.push(...q.campaign_ids);
    }
    const [spRows] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT campaign_id, ad_group_id, ad_group_name, campaign_name
       FROM sp_targeting_report
       WHERE ${spConds.join(' AND ')} AND ad_group_id IS NOT NULL AND ad_group_id != ''
       ORDER BY ad_group_name LIMIT 1000`,
      spParams,
    ).catch(() => [[] as RowDataPacket[], null]);

    return spRows as RowDataPacket[];
  },

  async getPortfolioCampaignMetrics(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    profileId?: string,
  ): Promise<{
    campaigns: RowDataPacket[];
    sp: RowDataPacket[];
    sb: RowDataPacket[];
    sd: RowDataPacket[];
  }> {
    const spc = spCols();
    const pool = getTenantPool(dbName);
    const profCond = profileId ? ' AND profile_id = ?' : '';

    const campaignParams: unknown[] = [marketplaceId];
    if (profileId) campaignParams.push(profileId);

    const [campaigns] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, portfolio_id, ad_type, campaign_name
       FROM all_campaign_list
       WHERE marketplace_id = ? AND portfolio_id IS NOT NULL${profCond}
       GROUP BY campaign_id, portfolio_id`,
      campaignParams,
    );

    const reportParams: unknown[] = [startDate, endDate, marketplaceId];
    if (profileId) reportParams.push(profileId);

    const [sp] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id,
              IFNULL(SUM(impressions),0) as impressions,
              IFNULL(SUM(clicks),0) as clicks,
              ROUND(IFNULL(SUM(cost),0),2) as spend,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) as sales14d
       FROM sp_targeting_report
       WHERE report_date >= ? AND report_date <= ? AND marketplace_id = ?${profCond}
       GROUP BY campaign_id`,
      reportParams,
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sb] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id,
              IFNULL(SUM(impressions),0) as impressions,
              IFNULL(SUM(clicks),0) as clicks,
              ROUND(IFNULL(SUM(cost),0),2) as spend,
              ROUND(IFNULL(SUM(sales),0),2) as sales14d
       FROM sb_campaigns_report
       WHERE report_date >= ? AND report_date <= ? AND marketplace_id = ?${profCond}
       GROUP BY campaign_id`,
      reportParams,
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sd] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id,
              IFNULL(SUM(impressions),0) as impressions,
              IFNULL(SUM(clicks),0) as clicks,
              ROUND(IFNULL(SUM(cost),0),2) as spend,
              ROUND(IFNULL(SUM(sales),0),2) as sales14d
       FROM sd_campaigns_report
       WHERE report_date >= ? AND report_date <= ? AND marketplace_id = ?${profCond}
       GROUP BY campaign_id`,
      reportParams,
    ).catch(() => [[] as RowDataPacket[], null]);

    return {
      campaigns: campaigns as RowDataPacket[],
      sp: sp as RowDataPacket[],
      sb: sb as RowDataPacket[],
      sd: sd as RowDataPacket[],
    };
  },

  /**
   * The bids actually in effect per ad group: the range of its enabled keywords' and targets'
   * own bids. An ad group's default bid only applies to a keyword or target without one, so a
   * £0.02 default next to keywords bidding £0.30 is normal, and the default alone misled.
   */
  async adGroupBidRanges(dbName: string, marketplaceId: string | undefined): Promise<Map<string, { min: number; max: number; n: number }>> {
    const out = new Map<string, { min: number; max: number; n: number }>();
    if (!marketplaceId) return out;
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT ad_group_id, MIN(keyword_bid) AS mn, MAX(keyword_bid) AS mx, COUNT(*) AS n
         FROM all_targeting_list
        WHERE marketplace_id = ? AND keyword_bid > 0 AND UPPER(COALESCE(ad_keyword_status, '')) = 'ENABLED'
          AND ad_group_id IS NOT NULL AND ad_group_id <> ''
        GROUP BY ad_group_id`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    for (const r of rows as RowDataPacket[]) {
      out.set(String(r['ad_group_id']), { min: Number(r['mn']), max: Number(r['mx']), n: Number(r['n']) });
    }
    return out;
  },

  async listAdGroups(
    dbName: string,
    q: AdGroupListQuery,
  ): Promise<{ sp: RowDataPacket[]; sb: RowDataPacket[]; sd: RowDataPacket[] }> {
    const spc = spCols();
    const pool = getTenantPool(dbName);
    const metricFilters = parseMetricFilters(q.metric_filter);

    const baseConds: string[] = [];
    const baseParams: unknown[] = [];

    if (q.start_date && q.end_date) {
      baseConds.push('report_date BETWEEN ? AND ?');
      baseParams.push(q.start_date, q.end_date);
    }
    if (q.marketplace_id) { baseConds.push('marketplace_id = ?'); baseParams.push(q.marketplace_id); }
    if (q.profile_id)     { baseConds.push('profile_id = ?');     baseParams.push(q.profile_id); }
    if (q.campaign_id)    { baseConds.push('campaign_id = ?');    baseParams.push(q.campaign_id); }
    if (q.campaign_name)  { baseConds.push('campaign_name LIKE ?'); baseParams.push(`%${q.campaign_name}%`); }

    const baseWhere = baseConds.length ? `WHERE ${baseConds.join(' AND ')}` : '';

    const { clause: spHaving, params: spHavingParams } = buildHavingClause(metricFilters, 'sp', currentAttributionWindow());
    const { clause: sbHaving, params: sbHavingParams } = buildHavingClause(metricFilters, 'sb_sd');

    // Ad Group State and Default Bid exist only on Amazon's ad-group objects — no report table
    // carries them — so they come from advertising_campaign_ad_groups, which the ad-group sync in
    // campaign-sync.worker.ts populates.
    //
    // Correlated scalar subqueries rather than a JOIN, deliberately: these queries aggregate with
    // SUM()/GROUP BY, so a JOIN that matched more than one row would silently multiply every
    // metric on the row. A scalar subquery can only ever contribute one value. Takes no bind
    // parameters either, so the existing param ordering below stays untouched. ad_group_id is
    // globally unique in Amazon, so matching on it alone is sufficient; LIMIT 1 guards anyway.
    const adGroupMeta = (table: string) => `
              (SELECT ag.ad_group_state FROM advertising_campaign_ad_groups ag
                WHERE ag.ad_group_id = ${table}.ad_group_id LIMIT 1) AS ad_status,
              (SELECT ag.default_bid FROM advertising_campaign_ad_groups ag
                WHERE ag.ad_group_id = ${table}.ad_group_id LIMIT 1) AS defaultBid,`;

    // The campaign an ad group sits under is resolved by campaign_id (+ ad type), never by the
    // report row's free-text campaign_name. The rows are grouped by (campaign_id, ad_group_id),
    // so a bare `campaign_name` column was an arbitrary pick among every name the report ever
    // carried for that group — after a campaign rename (or a copied naming scheme) an ad group
    // showed up under another campaign's name. all_campaign_list holds the current name per
    // (campaign_id, ad_type); the report's own name is only the fallback for campaigns the
    // campaign sync has not stored yet. Scalar subquery for the same reason as adGroupMeta.
    const campaignNameOf = (table: string, adType: string) => `
              COALESCE(
                (SELECT c.campaign_name FROM all_campaign_list c
                  WHERE c.campaign_id = ${table}.campaign_id AND c.ad_type = '${adType}'
                    AND NULLIF(c.campaign_name, '') IS NOT NULL LIMIT 1),
                MAX(${table}.campaign_name)
              ) AS campaign_name,`;

    // The ratio columns, identical for the three ad types. CVR here is a FRACTION (0.12 for
    // 12%), unlike the percent on the campaign list; kept as the ad-group page reads it.
    const adGroupKpis = (k: KpiSql) => `
              ${k.acos()} as ACoS,
              ${k.roas()} as RoAS,
              ${k.roasPercent()} as RoAS_per,
              ${k.cpc()} as CPC,
              ${k.ctr()} as CTR,
              ${k.cpm()} as CPM,
              ${k.spm()} as SPM,
              ${k.spc()} as SPC,
              ${k.cvr(AS_FRACTION)} as CVR`;

    // SP ad groups — sp_targeting_report. Sales/orders read the 7-day columns (the Amazon Ads
    // console's Sponsored Products window); the `sales14d`/`purchases14d` keys are kept only as
    // the wire names the client renders, so SP, SB and SD rows share one column.
    const [sp] = await pool.query<RowDataPacket[]>(
      `SELECT ${campaignNameOf('sp_targeting_report', 'SPONSORED_PRODUCTS')}
              campaign_id, campaign_status, ad_group_name, ad_group_id,
              ${adGroupMeta('sp_targeting_report')}
              IFNULL(SUM(impressions),0) as impressions,
              IFNULL(SUM(clicks),0) as clicks,
              ROUND(IFNULL(SUM(cost),0),2) as spend,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) as sales14d,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) as sales7d,
              ROUND(IFNULL(SUM(${spc.orders}),0),2) as purchases14d,
              ROUND(IFNULL(SUM(${spc.orders}),0),2) as purchases7d,${adGroupKpis(kpiSql(spc))}
       FROM sp_targeting_report
       ${baseWhere} GROUP BY campaign_id, ad_group_id ${spHaving}`,
      [...baseParams, ...spHavingParams],
    ).catch(() => [[] as RowDataPacket[], null]);

    // SB ad groups — sb_ad_group_report (sales, purchases columns)
    const sbConds = [...baseConds];
    const sbParams = [...baseParams];
    if (q.ad_group_name) { sbConds.push('ad_group_name LIKE ?'); sbParams.push(`%${q.ad_group_name}%`); }
    const sbWhere = sbConds.length ? `WHERE ${sbConds.join(' AND ')}` : '';

    const [sb] = await pool.query<RowDataPacket[]>(
      `SELECT ${campaignNameOf('sb_ad_group_report', 'SPONSORED_BRANDS')}
              campaign_id, campaign_status, ad_group_name, ad_group_id,
              ${adGroupMeta('sb_ad_group_report')}
              IFNULL(SUM(impressions),0) as impressions,
              IFNULL(SUM(clicks),0) as clicks,
              ROUND(IFNULL(SUM(cost),0),2) as spend,
              ROUND(IFNULL(SUM(sales),0),2) as sales14d,
              0 as sales7d,
              ROUND(IFNULL(SUM(purchases),0),2) as purchases14d,
              0 as purchases7d,${adGroupKpis(SB_SD_KPI)}
       FROM sb_ad_group_report
       ${sbWhere} GROUP BY campaign_id, ad_group_id ${sbHaving}`,
      [...sbParams, ...sbHavingParams],
    ).catch(() => [[] as RowDataPacket[], null]);

    // SD ad groups — sd_ad_group_report (sales, purchases). The SD report has no
    // campaign_status column, so the campaign's state comes from all_campaign_list (the campaign
    // sync stores it uppercased, same as SP/SB) instead of being hard-coded NULL.
    const [sd] = await pool.query<RowDataPacket[]>(
      `SELECT ${campaignNameOf('sd_ad_group_report', 'SPONSORED_DISPLAY')}
              campaign_id,
              (SELECT c.state FROM all_campaign_list c
                WHERE c.campaign_id = sd_ad_group_report.campaign_id
                  AND c.ad_type = 'SPONSORED_DISPLAY' LIMIT 1) AS campaign_status,
              ad_group_name, ad_group_id,
              ${adGroupMeta('sd_ad_group_report')}
              IFNULL(SUM(impressions),0) as impressions,
              IFNULL(SUM(clicks),0) as clicks,
              ROUND(IFNULL(SUM(cost),0),2) as spend,
              ROUND(IFNULL(SUM(sales),0),2) as sales14d,
              0 as sales7d,
              ROUND(IFNULL(SUM(purchases),0),2) as purchases14d,
              0 as purchases7d,${adGroupKpis(SB_SD_KPI)}
       FROM sd_ad_group_report
       ${baseWhere} GROUP BY campaign_id, ad_group_id ${sbHaving}`,
      [...baseParams, ...sbHavingParams],
    ).catch(() => [[] as RowDataPacket[], null]);

    return {
      sp: (sp as RowDataPacket[]).map(r => ({ ...r, campaign_type: 'SPONSORED_PRODUCTS' })),
      sb: (sb as RowDataPacket[]).map(r => ({ ...r, campaign_type: 'SPONSORED_BRANDS' })),
      sd: (sd as RowDataPacket[]).map(r => ({ ...r, campaign_type: 'SPONSORED_DISPLAY' })),
    };
  },

  async listAdCredentials(dbName: string): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT marketplace, marketplace_id, credential_details
       FROM user_credentials
       WHERE status = 1 AND credential_type = 'Advertising-API'`,
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  // ── Wave 4: Dashboard & Analytics ────────────────────────────────────────

  // Raw metrics from SP/SB/SD targeting reports grouped by report_date.
  // Used by performance metrics and daily trend endpoints.
  async getRawMetrics(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    profileId?: string,
  ): Promise<DailyAdRows> {
    const spc = spCols();
    const pool = getTenantPool(dbName);
    const profCond = profileId ? ' AND profile_id = ?' : '';
    const p = profileId ? [marketplaceId, startDate, endDate, profileId] : [marketplaceId, startDate, endDate];
    // The daily ratio columns, identical for the three ad types.
    const dailyKpis = (k: KpiSql) => `
              ${k.cpc()} AS CPC,
              ${k.spc()} AS SPC,
              ${k.ctr()} AS CTR,
              ${k.cvr()} AS CVR,
              ${k.roas()} AS ROAS,
              ${k.acos()} AS ACoS,
              ${k.acos()} AS ACoS_percentage,`;

    const [sp] = await pool.query<RowDataPacket[]>(
      `SELECT report_date,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(${spc.orders}),0) AS unit_ordered,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,${dailyKpis(kpiSql(spc))}
              ROUND(IFNULL(SUM(${spc.sales})/100,0),2) AS ad_sales_percentage
       FROM sp_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ?${profCond}
       GROUP BY report_date ORDER BY report_date ASC`,
      p,
    ).catch(noRowsIncomplete);

    const [sb] = await pool.query<RowDataPacket[]>(
      `SELECT report_date,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              -- Orders = purchases, as the Amazon console counts them (and as SP/SD do here
              -- and on the campaign page); units_sold is a unit count, not an order count.
              IFNULL(SUM(purchases),0) AS unit_ordered,
              ROUND(IFNULL(SUM(sales),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,${dailyKpis(SB_SD_KPI)}
              ROUND(IFNULL(SUM(sales)/100,0),2) AS ad_sales_percentage
       FROM sb_campaigns_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ?${profCond}
       GROUP BY report_date ORDER BY report_date ASC`,
      p,
    ).catch(noRowsIncomplete);

    const [sd] = await pool.query<RowDataPacket[]>(
      `SELECT report_date,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(purchases),0) AS unit_ordered,
              ROUND(IFNULL(SUM(sales),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,${dailyKpis(SB_SD_KPI)}
              ROUND(IFNULL(SUM(sales)/100,0),2) AS ad_sales_percentage
       FROM sd_campaigns_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ?${profCond}
       GROUP BY report_date ORDER BY report_date ASC`,
      p,
    ).catch(noRowsIncomplete);

    return {
      sp: sp as RowDataPacket[],
      sb: sb as RowDataPacket[],
      sd: sd as RowDataPacket[],
    };
  },

  /**
   * Ordered product sales, the denominator of TACoS and the dashboard's Total Sales.
   *
   * Three things were wrong here, and each one on its own is enough to make Total
   * Sales disagree with Amazon while ad sales match perfectly.
   *
   * 1. THE UNGROUPED SHAPE WAS INVALID SQL. It selected `purchase_date_n` next to
   *    `SUM(item_price)` with no GROUP BY, which MySQL 8 rejects under its default
   *    ONLY_FULL_GROUP_BY — and the `.catch` swallowed it, so the dashboard's
   *    order-sales total silently read as an empty result, i.e. zero. The two
   *    shapes are now written separately instead of switching one on a string.
   *
   * 2. CANCELLED LINES WERE COUNTED. Amazon reports ordered product sales net of
   *    cancellations, so every cancelled line pushed our total above Amazon's —
   *    and, since organic sales are derived as total minus ad sales, pushed
   *    organic up by exactly the same amount. Both the order status and the LINE
   *    status are checked, because a multi-item order can have one line cancelled
   *    while the order itself stays Shipped.
   *
   * 3. DUPLICATE LINES WERE COUNTED TWICE. order_report_data has no unique key on
   *    (amazon_order_id, sku), and its saver deletes by the raw purchase_date
   *    string before an INSERT IGNORE — so a re-fetch that renders the timestamp
   *    even slightly differently leaves the old row and adds another. The inner
   *    query collapses each order line to one row before anything is summed.
   *
   * Deliberately NOT summing shipping, tax or gift wrap: Amazon's ordered product
   * sales is the item price alone, which is what item_price holds.
   *
   * A failure is logged rather than silently returning nothing — a zero
   * denominator turns TACoS into 0%, which reads like a real answer.
   */
  /**
   * Store sales per ASIN from the orders report, by the same order-line rule as getOrderSales
   * (the dashboard's Total Sales): sales and units per ASIN for the period.
   */
  async getOrderSalesByAsin(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
  ): Promise<Array<{ asin: string; sales: number; units: number }>> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT UPPER(asin) AS asin, ROUND(IFNULL(SUM(item_price), 0), 2) AS sales, IFNULL(SUM(quantity), 0) AS units
         FROM (${orderLinesSql(', MAX(asin) AS asin, MAX(quantity) AS quantity')}) _lines
        WHERE asin IS NOT NULL AND asin <> ''
        GROUP BY UPPER(asin)`,
      [marketplaceId, startDate, endDate],
    );
    return (rows as RowDataPacket[]).map((r) => ({ asin: String(r['asin']), sales: Number(r['sales'] ?? 0), units: Number(r['units'] ?? 0) }));
  },

  async getOrderSales(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    groupByDate: boolean,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const lines = orderLinesSql();

    const sql = groupByDate
      ? `SELECT report_date, ROUND(IFNULL(SUM(item_price), 0), 2) AS sales
         FROM (${lines}) _lines
         GROUP BY report_date
         ORDER BY report_date ASC`
      // No non-aggregated column, so this is valid with ONLY_FULL_GROUP_BY on.
      : `SELECT ROUND(IFNULL(SUM(item_price), 0), 2) AS sales
         FROM (${lines}) _lines`;

    const [rows] = await pool.query<RowDataPacket[]>(
      sql,
      [marketplaceId, startDate, endDate],
    ).catch((err: Error) => {
      logger.error(
        `getOrderSales failed for marketplace=${marketplaceId} ${startDate}..${endDate}, ` +
        `Total Sales and TACoS will read as zero: ${err.message}`,
      );
      return noRowsIncomplete();
    });
    return rows as RowDataPacket[];
  },

  /**
   * What the orders report says about a period that came back with no sales, so the dashboard can
   * tell "no orders" from "no data": order lines in the period, whether Amazon refuses the report
   * for the marketplace's SP-API connection, and how the last 7 days of orders report runs ended.
   * Every read fails open (an unreadable table never turns Total Sales into "not available").
   */
  async orderReportEvidence(dbName: string, marketplaceId: string, startDate: string, endDate: string): Promise<{
    rowsInPeriod: number; accessDenied: boolean; failedRecent: number; doneRecent: number;
  }> {
    const pool = getTenantPool(dbName);
    const [lineRows, credRows, eventRows] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT 1 AS present FROM order_report_data WHERE marketplace_id = ? AND purchase_date_n BETWEEN ? AND ? LIMIT 1`,
        [marketplaceId, startDate, endDate],
      ).then(([r]) => r).catch(() => [{ present: 1 }] as RowDataPacket[]),
      pool.query<RowDataPacket[]>(
        `SELECT marketplace_id, marketplace, credential_details, report_access_denied
           FROM user_credentials
          WHERE credential_type = 'SP-API' AND status = 1 AND deleted_at IS NULL
            AND marketplace_id = ? AND report_access_denied IS NOT NULL`,
        [marketplaceId],
      ).then(([r]) => r).catch(() => [] as RowDataPacket[]),
      pool.query<RowDataPacket[]>(
        `SELECT SUM(event_status = 'FAILED') AS failed, SUM(event_status IN ('DONE', 'NO_DATA')) AS done
           FROM system_event_processes
          WHERE marketplace_id = ? AND event_name LIKE '%all_orders%' AND event_date >= DATE_SUB(CURDATE(), INTERVAL 7 DAY)`,
        [marketplaceId],
      ).then(([r]) => r).catch(() => [] as RowDataPacket[]),
    ]);
    const accessDenied = reportAccessIssues(credRows as RowDataPacket[]).some((i) => /order/i.test(i.report_type));
    return {
      rowsInPeriod: lineRows.length,
      accessDenied,
      failedRecent: Number(eventRows[0]?.['failed'] ?? 0),
      doneRecent: Number(eventRows[0]?.['done'] ?? 0),
    };
  },

  // COUNT DISTINCT enabled campaigns per ad type for active-campaigns card.
  // SP, SB, SD come from all_campaign_list (synced from Amazon API — includes all
  // enabled campaigns regardless of whether they had spend in the date range).
  // SBV and ST are not synced to all_campaign_list so they still use the report tables.
  async getActiveCampaignCounts(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    profileId?: string,
  ): Promise<{ sp: number; sb: number; sbv: number; sd: number; st: number }> {
    const pool = getTenantPool(dbName);
    const profCond = profileId ? ' AND profile_id = ?' : '';
    const pBase = profileId ? [marketplaceId, profileId] : [marketplaceId];
    const pReport = profileId ? [marketplaceId, startDate, endDate, profileId] : [marketplaceId, startDate, endDate];

    // SP, SB and SD in one read, one count per ad type (an ad type with no enabled campaign
    // has no row and counts 0).
    const listCounts = async (): Promise<Map<string, number>> => {
      const [r] = await pool.query<RowDataPacket[]>(
        `SELECT ad_type, COUNT(DISTINCT campaign_id) AS cnt FROM all_campaign_list
         WHERE state='ENABLED' AND ad_type IN ('SPONSORED_PRODUCTS','SPONSORED_BRANDS','SPONSORED_DISPLAY')
           AND marketplace_id=?${profCond}
         GROUP BY ad_type`, pBase,
      ).catch(() => [[] as RowDataPacket[], null]);
      return new Map((r as RowDataPacket[]).map((row) => [String(row['ad_type']), Number(row['cnt'] ?? 0)]));
    };

    const sbvCount = async () => {
      const [r] = await pool.query<RowDataPacket[]>(
        `SELECT COUNT(DISTINCT campaign_name) AS cnt FROM sbv_campaigns_report
         WHERE campaign_status='enabled' AND marketplace_id=? AND report_date BETWEEN ? AND ?${profCond}`, pReport,
      ).catch(() => [[] as RowDataPacket[], null]);
      return Number((r as RowDataPacket[])[0]?.['cnt'] ?? 0);
    };

    const stCount = async () => {
      const [r] = await pool.query<RowDataPacket[]>(
        `SELECT COUNT(DISTINCT campaign_name) AS cnt FROM st_targeting_report
         WHERE campaign_status='ENABLED' AND marketplace_id=? AND report_date BETWEEN ? AND ?${profCond}`, pReport,
      ).catch(() => [[] as RowDataPacket[], null]);
      return Number((r as RowDataPacket[])[0]?.['cnt'] ?? 0);
    };

    const [list, sbv, st] = await Promise.all([listCounts(), sbvCount(), stCount()]);
    return {
      sp: list.get('SPONSORED_PRODUCTS') ?? 0,
      sb: list.get('SPONSORED_BRANDS') ?? 0,
      sbv,
      sd: list.get('SPONSORED_DISPLAY') ?? 0,
      st,
    };
  },

  // SP/SB/ST metrics grouped by match_type (for dashboard card breakdown)
  // and SP/SB/SD/ST grouped by report_date (for graph data).
  async getMatchTypeMetrics(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    matchTypes?: string[],
    profileId?: string,
    daily?: DailyAdRows,
  ): Promise<{
    spByMatchType: RowDataPacket[];
    sbByMatchType: RowDataPacket[];
    sdByMatchType: RowDataPacket[];
    stByMatchType: RowDataPacket[];
    spGraph: RowDataPacket[];
    sbGraph: RowDataPacket[];
    sdGraph: RowDataPacket[];
    stGraph: RowDataPacket[];
  }> {
    const spc = spCols();
    const pool = getTenantPool(dbName);

    const mtCond   = matchTypes?.length ? 'AND match_type IN (?)' : '';
    const mtParam  = matchTypes?.length ? [matchTypes] : [];
    const profCond = profileId ? ' AND profile_id = ?' : '';
    const profParam = profileId ? [profileId] : [];
    const dateP    = [marketplaceId, startDate, endDate];
    const spK = kpiSql(spc);

    // Spend, sales, ACoS and RoAS per match type (SB/SD: one row for the ad type).
    const matchTypeKpis = (k: KpiSql) => `
      ${k.acos()} AS ACoS_percentage,
      ${k.roas()} AS ROAS`;

    const matchTypeSELECT_SP = `SELECT match_type,
      ROUND(IFNULL(SUM(cost),0),2) AS spend,
      ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales,${matchTypeKpis(spK)}`;

    const matchTypeSELECT_SBST = `SELECT match_type,
      ROUND(IFNULL(SUM(cost),0),2) AS spend,
      ROUND(IFNULL(SUM(sales),0),2) AS sales,${matchTypeKpis(SB_SD_KPI)}`;

    // ACoS is a FRACTION here (0.25), next to ACoS_percentage (25); kept as the graph reads it.
    const graphKpis = (k: KpiSql) => `
      ${k.cpo()} AS CPO,
      ${k.cpc()} AS CPC,
      ${k.roas()} AS ROAS,
      ${k.acos(AS_FRACTION)} AS ACoS,
      ${k.acos()} AS ACoS_percentage`;

    const graphSELECT_SP = `SELECT report_date,
      IFNULL(SUM(impressions),0) AS impressions,
      IFNULL(SUM(clicks),0) AS clicks,
      IFNULL(SUM(${spc.orders}),0) AS unit_ordered,
      ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales,
      ROUND(IFNULL(SUM(cost),0),2) AS spend,${graphKpis(spK)}`;

    const graphSELECT_SBSDST = `SELECT report_date,
      IFNULL(SUM(impressions),0) AS impressions,
      IFNULL(SUM(clicks),0) AS clicks,
      IFNULL(SUM(purchases),0) AS unit_ordered,
      ROUND(IFNULL(SUM(sales),0),2) AS sales,
      ROUND(IFNULL(SUM(cost),0),2) AS spend,${graphKpis(SB_SD_KPI)}`;

    const [spByMatchType] = await pool.query<RowDataPacket[]>(
      `${matchTypeSELECT_SP} FROM sp_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ? ${mtCond}${profCond}
       GROUP BY match_type`,
      [...dateP, ...mtParam, ...profParam],
    ).catch(noRowsIncomplete);

    // sb_targeting_report is empty until ts_pipeline populates it; use sb_campaigns_report totals
    const [sbByMatchType] = await pool.query<RowDataPacket[]>(
      `SELECT 'SB' AS match_type,
        ROUND(IFNULL(SUM(cost),0),2) AS spend,
        ROUND(IFNULL(SUM(sales),0),2) AS sales,${matchTypeKpis(SB_SD_KPI)}
       FROM sb_campaigns_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ?${profCond}`,
      [...dateP, ...profParam],
    ).catch(noRowsIncomplete);

    const [sdByMatchType] = await pool.query<RowDataPacket[]>(
      `SELECT 'SD' AS match_type,
        ROUND(IFNULL(SUM(cost),0),2) AS spend,
        ROUND(IFNULL(SUM(sales),0),2) AS sales,${matchTypeKpis(SB_SD_KPI)}
       FROM sd_campaigns_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ?${profCond}`,
      [...dateP, ...profParam],
    ).catch(noRowsIncomplete);

    const [stByMatchType] = await pool.query<RowDataPacket[]>(
      `${matchTypeSELECT_SBST} FROM st_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ? ${mtCond}${profCond}
       GROUP BY match_type`,
      [...dateP, ...mtParam, ...profParam],
    ).catch(noRowsIncomplete);

    // The graph only reads the summed columns (mergeGraphDataByDate recomputes the ratios), and
    // getRawMetrics' daily rows carry the same sums over the same rows: reuse them when given.
    // A match-type filter narrows the SP graph, so it is still read for itself then.
    const [spGraph] = daily && !matchTypes?.length ? [daily.sp] : await pool.query<RowDataPacket[]>(
      `${graphSELECT_SP} FROM sp_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ? ${mtCond}${profCond}
       GROUP BY report_date ORDER BY report_date DESC`,
      [...dateP, ...mtParam, ...profParam],
    ).catch(noRowsIncomplete);

    const [sbGraph] = daily ? [daily.sb] : await pool.query<RowDataPacket[]>(
      `${graphSELECT_SBSDST} FROM sb_campaigns_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ?${profCond}
       GROUP BY report_date ORDER BY report_date DESC`,
      [...dateP, ...profParam],
    ).catch(noRowsIncomplete);

    // SD has no match_type column — graph data only, no match_type filter
    const [sdGraph] = daily ? [daily.sd] : await pool.query<RowDataPacket[]>(
      `${graphSELECT_SBSDST} FROM sd_campaigns_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ?${profCond}
       GROUP BY report_date ORDER BY report_date DESC`,
      [...dateP, ...profParam],
    ).catch(noRowsIncomplete);

    const [stGraph] = await pool.query<RowDataPacket[]>(
      `${graphSELECT_SBSDST} FROM st_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ? ${mtCond}${profCond}
       GROUP BY report_date ORDER BY report_date DESC`,
      [...dateP, ...mtParam, ...profParam],
    ).catch(noRowsIncomplete);

    return {
      spByMatchType: spByMatchType as RowDataPacket[],
      sbByMatchType: sbByMatchType as RowDataPacket[],
      sdByMatchType: sdByMatchType as RowDataPacket[],
      stByMatchType: stByMatchType as RowDataPacket[],
      spGraph: spGraph as RowDataPacket[],
      sbGraph: sbGraph as RowDataPacket[],
      sdGraph: sdGraph as RowDataPacket[],
      stGraph: stGraph as RowDataPacket[],
    };
  },

  // sp_targeting_report grouped by match_type + ad_keyword_status for targeting card.
  async getTargetingBreakdown(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    matchTypes?: string[],
    profileId?: string,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const mtCond   = matchTypes?.length ? 'AND match_type IN (?)' : '';
    const mtParam  = matchTypes?.length ? [matchTypes] : [];
    const profCond  = profileId ? ' AND profile_id = ?' : '';
    const profParam = profileId ? [profileId] : [];

    // COUNT(DISTINCT targeting) per group, written as distinct (group, targeting) rows counted
    // in an outer query: MySQL sorted every report row for the DISTINCT (0.9-2 s on 41k rows),
    // the derived table deduplicates them in a hash table first (0.13 s). NULL targeting is
    // left out as COUNT(DISTINCT) leaves it out; a group whose rows all have none then has no
    // row instead of a 0, which the caller sums the same.
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT match_type, ad_keyword_status, COUNT(*) AS targeting_count
       FROM (
         SELECT match_type, ad_keyword_status, targeting
         FROM sp_targeting_report
         WHERE marketplace_id=? AND report_date BETWEEN ? AND ? ${mtCond}${profCond}
           AND targeting IS NOT NULL
         GROUP BY match_type, ad_keyword_status, targeting
       ) _targets
       GROUP BY match_type, ad_keyword_status`,
      [marketplaceId, startDate, endDate, ...mtParam, ...profParam],
    ).catch(noRowsIncomplete);
    return rows as RowDataPacket[];
  },

  // Top N search terms by sales from sp_search_term_report.
  async getTopSearchTerms(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    limit: number,
    profileId?: string,
  ): Promise<RowDataPacket[]> {
    const spc = spCols();
    const pool = getTenantPool(dbName);
    const profCond  = profileId ? ' AND profile_id = ?' : '';
    const k = kpiSql(spc);
    // ACoS and CTR are FRACTIONS here (ACoS beside ACoS_percentage); kept as they were.
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT search_term, keyword,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(${spc.orders}),0) AS unit_ordered,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ${k.cpo()} AS CPO,
              ${k.cpc()} AS CPC,
              ${k.roas()} AS ROAS,
              ${k.acos(AS_FRACTION)} AS ACoS,
              ${k.acos()} AS ACoS_percentage,
              ${k.ctr(AS_FRACTION)} AS CTR
       FROM sp_search_term_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ?${profCond}
       GROUP BY search_term
       ORDER BY SUM(IFNULL(${spc.sales},0)) DESC
       LIMIT ?`,
      profileId ? [marketplaceId, startDate, endDate, profileId, limit] : [marketplaceId, startDate, endDate, limit],
    ).catch(noRowsIncomplete);
    return rows as RowDataPacket[];
  },

  // Active (ENABLED) keywords from sp_targeting_report.
  async getActiveKeywords(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    profileId?: string,
  ): Promise<RowDataPacket[]> {
    const spc = spCols();
    const pool = getTenantPool(dbName);
    const profCond  = profileId ? ' AND profile_id = ?' : '';
    const k = kpiSql(spc);
    // ACoS is a FRACTION here, beside ACoS_percentage; the modal shows both.
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT keyword_id, keyword, keyword_type, match_type, targeting, ad_keyword_status,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(${spc.orders}),0) AS unit_ordered,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ${k.cpo()} AS CPO,
              ${k.cpc()} AS CPC,
              ${k.roas()} AS ROAS,
              ${k.acos(AS_FRACTION)} AS ACoS,
              ${k.acos()} AS ACoS_percentage,
              -- CTR as a percent: the dashboard's active-keywords modal (its only reader) renders "{CTR}%".
              ${k.ctr()} AS CTR,
              ${k.cvr()} AS CVR
       FROM sp_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ? AND ad_keyword_status='ENABLED'${profCond}
       GROUP BY keyword`,
      profileId ? [marketplaceId, startDate, endDate, profileId] : [marketplaceId, startDate, endDate],
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  // SP/SB/SD analytics rows for the all-campaigns analytics table.
  // Uses targeting reports for SP, campaigns reports for SB/SD.
  async getCampaignAnalyticsRows(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    profileId?: string,
  ): Promise<{ sp: RowDataPacket[]; sb: RowDataPacket[]; sd: RowDataPacket[] }> {
    const spc = spCols();
    const pool = getTenantPool(dbName);

    const buildConds = (extra?: string[]) => {
      const c = ['report_date BETWEEN ? AND ?', 'marketplace_id = ?'];
      if (profileId) c.push('profile_id = ?');
      if (extra) c.push(...extra);
      return c.join(' AND ');
    };
    const baseP = profileId
      ? [startDate, endDate, marketplaceId, profileId]
      : [startDate, endDate, marketplaceId];
    // CTR is a FRACTION here (0.01 for 1%), unlike the campaign list's percent; kept as it was.
    // Only the SP query carries CVR.
    const analyticsKpis = (k: KpiSql, withCvr: boolean) => `
              ${k.cpc()} AS CPC,
              ${k.ctr(AS_FRACTION)} AS CTR,${withCvr ? `
              ${k.cvr()} AS CVR,` : ''}
              ${k.roas()} AS ROAS,
              ${k.acos()} AS ACoS,
              ${k.acos()} AS ACoS_percentage`;

    const [sp] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_name, campaign_id, campaign_status, profile_id,
              campaign_budget_amount,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(${spc.orders}),0) AS unit_ordered,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,${analyticsKpis(kpiSql(spc), true)}
       FROM sp_targeting_report
       WHERE ${buildConds()}
       GROUP BY campaign_id ORDER BY report_date DESC`,
      baseP,
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sb] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name, campaign_status, profile_id,
              campaign_budget_amount,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(purchases),0) AS unit_ordered,
              ROUND(IFNULL(SUM(sales),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,${analyticsKpis(SB_SD_KPI, false)}
       FROM sb_campaigns_report
       WHERE ${buildConds()}
       GROUP BY campaign_id ORDER BY report_date DESC`,
      baseP,
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sd] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name, profile_id,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(purchases),0) AS unit_ordered,
              ROUND(IFNULL(SUM(sales),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,${analyticsKpis(SB_SD_KPI, false)}
       FROM sd_campaigns_report
       WHERE ${buildConds()}
       GROUP BY campaign_id ORDER BY report_date DESC`,
      baseP,
    ).catch(() => [[] as RowDataPacket[], null]);

    return {
      sp: (sp as RowDataPacket[]).map(r => ({ ...r, type: 'SPONSORED_PRODUCTS' })),
      sb: (sb as RowDataPacket[]).map(r => ({ ...r, type: 'SPONSORED_BRANDS', campaign_bidding_strategy: 0 })),
      sd: (sd as RowDataPacket[]).map(r => ({ ...r, type: 'SPONSORED_DISPLAY', campaign_status: null, campaign_bidding_strategy: 0 })),
    };
  },

  // Metrics for a specific list of campaign_ids — used by the campaign list endpoint.
  async getCampaignListMetrics(
    dbName: string,
    campaignIds: string[],
    startDate: string,
    endDate: string,
    marketplaceId?: string,
    profileId?: string,
  ): Promise<{ sp: RowDataPacket[]; sb: RowDataPacket[]; sd: RowDataPacket[] }> {
    const spc = spCols();
    if (!campaignIds.length) return { sp: [], sb: [], sd: [] };
    const pool = getTenantPool(dbName);
    const spK = kpiSql(spc);
    // New-to-brand shares (SB and SD), as percents.
    const ntbOrdersPct = ratioSql('SUM(new_to_brand_units_sold)', 'SUM(units_sold)', { scale: 100 });
    const ntbSalesPct = ratioSql('SUM(new_to_brand_sales)', 'SUM(sales)', { scale: 100 });

    // These three queries individually tolerate failure so one missing report table can't blank
    // the whole list — but a silent `catch(() => [])` is exactly what hid the ER_OPERAND_COLUMNS
    // bug above for so long (metrics looked "empty", not "broken"). Log instead of swallowing.
    const onQueryError = (adType: string) => (err: unknown): [RowDataPacket[], null] => {
      logger.error(
        `getCampaignListMetrics: ${adType} query failed for ${dbName}, metrics will show as 0: ` +
        `${err instanceof Error ? err.message : String(err)}`,
      );
      return [[] as RowDataPacket[], null];
    };

    const buildBase = (table: string) => {
      const c = ['campaign_id IN (?)', 'report_date BETWEEN ? AND ?'];
      if (marketplaceId) c.push('marketplace_id = ?');
      if (profileId)     c.push('profile_id = ?');
      return `FROM ${table} WHERE ${c.join(' AND ')}`;
    };
    const baseP = (): unknown[] => {
      // `campaignIds` is passed as ONE parameter, not wrapped in another array. mysql2 expands
      // an array parameter into the comma list `IN (?)` expects; wrapping it again produced
      // `IN (('a','b'))`, which MySQL rejects with ER_OPERAND_COLUMNS ("Operand should contain
      // 1 column(s)"). Because all three queries below swallow errors via .catch(() => []),
      // that failure was invisible: every campaign silently came back with no metrics at all,
      // so impressions/clicks/spend/sales/ACoS/RoAS all rendered as 0 or blank.
      const p: unknown[] = [campaignIds, startDate, endDate];
      if (marketplaceId) p.push(marketplaceId);
      if (profileId)     p.push(profileId);
      return p;
    };

    const [sp] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              ${spK.ctr()} AS CTR,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ${spK.cpc()} AS CPC,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales,
              ${spK.acos()} AS ACoS,
              ${spK.roas()} AS RoAS,
              ${spK.spc()} AS SPC,
              ${spK.cpm()} AS CPM,
              ${spK.cvr()} AS CVR,
              -- Orders, not units: the same purchases7d the dashboard's Orders KPI sums.
              IFNULL(SUM(${spc.orders}),0) AS unit_ordered,
              -- A share, not a count: averaged across the period's rows (SUM would exceed 100%).
              ROUND(IFNULL(AVG(top_of_search_impression_share),0),2) AS top_of_search_impression_share,
              0 AS new_to_brand_orders, 0 AS detail_page_views,
              0 AS new_to_brand_orders_percentage, 0 AS new_to_brand_sales,
              0 AS new_to_brand_sales_percentage, 0 AS viewable_impressions,
              -- Sponsored Products has no video creative, so these are genuinely 0 here.
              0 AS video_video_first_quartile, 0 AS video_mid_point, 0 AS video_third_quartile,
              0 AS video_complete, 0 AS video_unmute, 0 AS video_through_rate,
              0 AS click_through_rate_for_views
       ${buildBase('sp_targeting_report')} GROUP BY campaign_id`,
      baseP(),
    ).catch(onQueryError('SP'));

    const [sb] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              -- Total SB sales/orders, the same columns the dashboard sums. This used to read
              -- new_to_brand_sales (only the new-to-brand slice) and units_sold, so the campaign
              -- page's totals came out below the dashboard's for the same dates.
              IFNULL(SUM(purchases),0) AS unit_ordered,
              ROUND(IFNULL(SUM(sales),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ${SB_SD_KPI.cpc()} AS CPC,
              ${SB_SD_KPI.ctr()} AS CTR,
              ${SB_SD_KPI.roas()} AS RoAS,
              ${SB_SD_KPI.acos()} AS ACoS,
              ROUND(IFNULL(SUM(new_to_brand_units_sold),0)) AS new_to_brand_orders,
              ${SB_SD_KPI.spc()} AS SPC,
              IFNULL(SUM(detail_page_views),0) AS detail_page_views,
              ${ntbOrdersPct} AS new_to_brand_orders_percentage,
              ROUND(IFNULL(SUM(new_to_brand_sales),0),2) AS new_to_brand_sales,
              ${ntbSalesPct} AS new_to_brand_sales_percentage,
              IFNULL(SUM(viewable_impressions),0) AS viewable_impressions,
              ${SB_SD_KPI.cpm()} AS CPM,
              ${SB_SD_KPI.cvr()} AS CVR,
              -- Shares/rates are averaged across the period's rows; counts are summed.
              ROUND(IFNULL(AVG(top_of_search_impression_share),0),2) AS top_of_search_impression_share,
              IFNULL(SUM(video_first_quartile_views),0) AS video_video_first_quartile,
              IFNULL(SUM(video_midpoint_views),0)       AS video_mid_point,
              IFNULL(SUM(video_third_quartile_views),0) AS video_third_quartile,
              IFNULL(SUM(video_complete_views),0)       AS video_complete,
              IFNULL(SUM(video_unmutes),0)              AS video_unmute,
              ROUND(IFNULL(AVG(video5_second_view_tate),0),2) AS video_through_rate,
              ROUND(IFNULL(AVG(view_click_through_rate),0),2) AS click_through_rate_for_views
       ${buildBase('sb_campaigns_report')} GROUP BY campaign_id`,
      baseP(),
    ).catch(onQueryError('SB'));

    const [sd] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              ${SB_SD_KPI.ctr()} AS CTR,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ${SB_SD_KPI.cpc()} AS CPC,
              ROUND(IFNULL(SUM(sales),0),2) AS sales,
              ${SB_SD_KPI.acos()} AS ACoS,
              ${SB_SD_KPI.roas()} AS RoAS,
              ${SB_SD_KPI.spc()} AS SPC,
              -- Orders = purchases: the sdCampaigns report never requests unitsSold.
              IFNULL(SUM(purchases),0) AS unit_ordered,
              ROUND(IFNULL(SUM(new_to_brand_units_sold),0)) AS new_to_brand_orders,
              ${ntbOrdersPct} AS new_to_brand_orders_percentage,
              IFNULL(SUM(detail_page_views),0) AS detail_page_views,
              ROUND(IFNULL(SUM(new_to_brand_sales),0),2) AS new_to_brand_sales,
              ${ntbSalesPct} AS new_to_brand_sales_percentage,
              ${SB_SD_KPI.cpm()} AS CPM,
              ${SB_SD_KPI.cvr()} AS CVR,
              IFNULL(SUM(video_first_quartile_views),0) AS video_video_first_quartile,
              IFNULL(SUM(video_midpoint_views),0)       AS video_mid_point,
              IFNULL(SUM(video_third_quartile_views),0) AS video_third_quartile,
              IFNULL(SUM(video_complete_views),0)       AS video_complete,
              IFNULL(SUM(video_unmutes),0)              AS video_unmute,
              ROUND(IFNULL(AVG(view_click_through_rate),0),2) AS click_through_rate_for_views,
              -- Not reported for Sponsored Display: no top-of-search placement, no 5-second
              -- view rate, no viewable-impression column on this table.
              0 AS top_of_search_impression_share, 0 AS video_through_rate,
              0 AS viewable_impressions
       ${buildBase('sd_campaigns_report')} GROUP BY campaign_id`,
      baseP(),
    ).catch(onQueryError('SD'));

    return {
      sp: sp as RowDataPacket[],
      sb: sb as RowDataPacket[],
      sd: sd as RowDataPacket[],
    };
  },

  // Paginated campaign list from all_campaign_list for analytics list endpoint.
  async listCampaignsMeta(
    dbName: string,
    q: { marketplace_id?: string; profile_id?: string; campaign_name?: string; ad_type?: string; state?: string; targeting_settings?: string; budget_type?: string; portfolio_id?: string; order_column?: string; order_value?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    const SAFE_COLS = new Set(['id','campaign_name','ad_type','state','budget_amount','budget_type','start_date','end_date','created_at']);
    const { where, params } = campaignMetaFilters(q);
    const col = q.order_column && SAFE_COLS.has(q.order_column) ? q.order_column : 'id';
    const dir = q.order_value === 'SORT_ASC' ? 'ASC' : 'DESC';

    const total = await this.countCampaigns(dbName, q);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT t.id, t.campaign_id, t.campaign_name, t.ad_type, t.state, t.bid_strategy, t.budget_type,
              t.start_date, t.end_date, t.budget_amount, t.targeting_settings, t.portfolio_id,
              t.marketplace_id, t.profile_id,
              t.top_of_search_placement, t.product_pages_placement,
              -- Correlated scalar subquery rather than a JOIN on purpose: campaign_portfolios has
              -- no unique key on portfolio_id (sync appends), so a JOIN could multiply rows and
              -- corrupt both the page size and the campaign count. This can only ever yield one row.
              (SELECT cp.name FROM campaign_portfolios cp
                WHERE cp.portfolio_id = t.portfolio_id
                ORDER BY cp.id DESC LIMIT 1) AS portfolio_name
       FROM all_campaign_list t
       INNER JOIN (
         SELECT campaign_id, ad_type, MAX(id) AS max_id
         FROM all_campaign_list ${where}
         GROUP BY campaign_id, ad_type
       ) dedup ON t.id = dedup.max_id
       ORDER BY t.${col} ${dir} LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    return { rows, total };
  },

  /** Campaigns matching these filters, one per (campaign_id, ad_type) like both lists. */
  async countCampaigns(dbName: string, q: CampaignMetaFilter): Promise<number> {
    const pool = getTenantPool(dbName);
    const { where, params } = campaignMetaFilters(q);
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) as total FROM (SELECT DISTINCT campaign_id, ad_type FROM all_campaign_list ${where}) _sub`, params,
    );
    return Number((countRows[0] as Record<string, unknown> | undefined)?.['total'] ?? 0);
  },

  // All campaigns (no pagination) from all_campaign_list for the no_pagination=true case.
  async listAllCampaignsMeta(
    dbName: string,
    q: CampaignMetaFilter,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const { where, params } = campaignMetaFilters(q);
    // all_campaign_list can hold multiple rows per campaign (no unique key; sync
    // appends rather than upserts). De-duplicate to one row per (campaign_id,
    // ad_type) keeping the newest (MAX(id)) — identical grain to the paginated
    // listCampaigns() path, so both endpoints report the same campaign count.
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT t.id, t.campaign_id, t.campaign_name, t.ad_type, t.state, t.bid_strategy, t.budget_type,
              t.start_date, t.end_date, t.budget_amount, t.targeting_settings, t.portfolio_id,
              t.marketplace_id, t.profile_id,
              t.top_of_search_placement, t.product_pages_placement,
              -- Correlated scalar subquery rather than a JOIN on purpose: campaign_portfolios has
              -- no unique key on portfolio_id (sync appends), so a JOIN could multiply rows and
              -- corrupt both the page size and the campaign count. This can only ever yield one row.
              (SELECT cp.name FROM campaign_portfolios cp
                WHERE cp.portfolio_id = t.portfolio_id
                ORDER BY cp.id DESC LIMIT 1) AS portfolio_name
       FROM all_campaign_list t
       INNER JOIN (
         SELECT campaign_id, ad_type, MAX(id) AS max_id
         FROM all_campaign_list ${where}
         GROUP BY campaign_id, ad_type
       ) dedup ON t.id = dedup.max_id
       -- Newest campaigns first by their actual start (≈ creation) date, so
       -- recently created campaigns land on page 1. t.id is only the row's
       -- insert order in all_campaign_list (SB rows get inserted after SP, so
       -- old archived SB campaigns can hold the highest ids), a poor proxy for
       -- recency. id DESC is the tiebreaker; NULL start_date sorts last.
       ORDER BY t.start_date DESC, t.id DESC`,
      params,
    );
    return rows;
  },

  // ── Wave 5: Rule Management ───────────────────────────────────────────────

  async listMasterRules(
    dbName: string,
    q: { marketplace_id?: string; rule_type?: string; rule_type_not?: string; rule_status?: string; search?: string; rule_mode?: string; rule_mode_not?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    const conds: string[] = ['deleted_at IS NULL'];
    const params: unknown[] = [];

    if (q.marketplace_id) { conds.push('marketplace_id = ?'); params.push(q.marketplace_id); }
    if (q.rule_type)      { conds.push('rule_type = ?');      params.push(q.rule_type); }
    // COALESCE so rows with a NULL rule_type are kept: "not inventory" has to
    // include the rules that never recorded a type, or the Rule Book tab would
    // hide them from the only list that shows them.
    if (q.rule_type_not)  { conds.push("COALESCE(rule_type, '') != ?"); params.push(q.rule_type_not); }
    if (q.rule_status)    { conds.push('rule_status = ?');    params.push(q.rule_status); }
    if (q.search)         { conds.push('name LIKE ?');        params.push(`%${q.search}%`); }
    if (q.rule_mode)      { conds.push('rule_mode = ?');      params.push(q.rule_mode); }
    if (q.rule_mode_not)  { conds.push('rule_mode != ?');     params.push(q.rule_mode_not); }

    const where = `WHERE ${conds.join(' AND ')}`;
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM master_rule_data ${where}`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, name, description, rule_type, rule_status, rule_mode, marketplace_id,
              marketplace_name, campaign_list, asin_included, schedule_type, schedule_day,
              schedule_day_name, schedule_week_days, next_execution_time, previous_execution_time,
              last_run_at,
              created_at, updated_at
       FROM master_rule_data ${where}
       ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);
    return { rows: rows as RowDataPacket[], total };
  },

  /**
   * Each rule's last run summary (master_rule_data.last_run_summary, raw JSON) by id. Its own
   * query so the rule list still loads on a tenant whose column the boot backfill has not added
   * yet: there it answers an empty map.
   */
  async ruleRunSummaries(dbName: string, ids: number[]): Promise<Map<number, unknown>> {
    const out = new Map<number, unknown>();
    if (!ids.length) return out;
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT id, last_run_summary FROM master_rule_data WHERE id IN (${ids.map(() => '?').join(',')})`,
      ids,
    );
    for (const r of rows as RowDataPacket[]) out.set(Number(r['id']), r['last_run_summary']);
    return out;
  },

  async getMasterRuleById(dbName: string, id: number): Promise<{
    master: RowDataPacket | null;
    subRules: RowDataPacket[];
  }> {
    const pool = getTenantPool(dbName);
    const [masterRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, name, description, rule_type, rule_status, rule_mode, marketplace_id,
              marketplace_name, campaign_list, asin_included, schedule_type, schedule_day,
              schedule_day_name, schedule_week_days, next_execution_time, previous_execution_time,
              last_run_at,
              created_at, updated_at
       FROM master_rule_data WHERE id = ? AND deleted_at IS NULL`,
      [id],
    ).catch(() => [[] as RowDataPacket[], null]);

    const master = (masterRows as RowDataPacket[])[0] ?? null;
    if (!master) return { master: null, subRules: [] };

    const [subRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, master_rule_id, rule_name, rule_type, campaign_list, asin_included, criteria,
              negative_criteria, filtered_by, bid_change_type, bid_value, bid_value_type, min_bid, max_bid,
              max_afford_bid, move_from_negative_targeting, move_to_negative_targeting_type,
              move_to_negative_targeting_ids, time_periods, exclude_campaigns, frequency,
              budget_rule_type, budget_date_range, budget_recommended_events, recurrence,
              performance_metric, increase_by_percentage, increased_budget_amount,
              rule_status, marketplace_id, marketplace_name,
              next_execution_time, previous_execution_time, created_at, updated_at
       FROM rule_management WHERE master_rule_id = ? AND deleted_at IS NULL ORDER BY id ASC`,
      [id],
    // No silent empty list: `last_run_at` (a master_rule_data column, never on rule_management)
    // made this fail on every tenant from 15 Sep to 25 Nov 2026, and the swallowed error read as
    // "no sub-rules", so every rule's edit form opened blank (Jack's stock rule showed the
    // 14 / 17 placeholders instead of its 5 / 10). Saving such a form could wipe the rule.
    ).catch((err: unknown) => {
      logger.error(`advertising-repository: sub-rules of rule ${id} could not be read: ${err instanceof Error ? err.message : String(err)}`);
      throw new Error('The rule could not be read. Please try again.');
    });

    return { master, subRules: subRows as RowDataPacket[] };
  },

  async createMasterRule(
    dbName: string,
    data: {
      name: string; description?: string; rule_type: string; rule_status: string;
      rule_mode?: string; marketplace_id: string; marketplace_name?: string;
      campaign_list?: string; asin_included?: string; schedule_type?: string;
      schedule_day?: number; schedule_day_name?: string; schedule_week_days?: string;
      schedule_week_day_index?: number;
    },
  ): Promise<number> {
    const pool = getTenantPool(dbName);
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO master_rule_data
         (name, description, rule_type, rule_status, rule_mode, marketplace_id, marketplace_name,
          campaign_list, asin_included, schedule_type, schedule_day, schedule_day_name,
          schedule_week_days, schedule_week_day_index, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UNIX_TIMESTAMP(), UNIX_TIMESTAMP())`,
      [
        data.name, data.description ?? null, data.rule_type, data.rule_status,
        data.rule_mode ?? null, data.marketplace_id, data.marketplace_name ?? null,
        data.campaign_list ?? null, data.asin_included ?? null,
        data.schedule_type ?? null, data.schedule_day ?? null, data.schedule_day_name ?? null,
        data.schedule_week_days ?? null, data.schedule_week_day_index ?? null,
      ],
    );
    return result.insertId;
  },

  async updateMasterRule(
    dbName: string,
    id: number,
    data: {
      name?: string; description?: string; rule_type?: string; rule_status?: string;
      rule_mode?: string; marketplace_id?: string; marketplace_name?: string;
      campaign_list?: string; asin_included?: string; schedule_type?: string;
      schedule_day?: number; schedule_day_name?: string; schedule_week_days?: string;
    },
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    const sets: string[] = ['updated_at = UNIX_TIMESTAMP()'];
    const params: unknown[] = [];
    const cols: Array<[string, unknown]> = [
      ['name', data.name], ['description', data.description],
      ['rule_type', data.rule_type], ['rule_status', data.rule_status],
      ['rule_mode', data.rule_mode], ['marketplace_id', data.marketplace_id],
      ['marketplace_name', data.marketplace_name], ['campaign_list', data.campaign_list],
      ['asin_included', data.asin_included], ['schedule_type', data.schedule_type],
      ['schedule_day', data.schedule_day], ['schedule_day_name', data.schedule_day_name],
      ['schedule_week_days', data.schedule_week_days],
    ];
    for (const [col, val] of cols) {
      if (val !== undefined) { sets.push(`${col} = ?`); params.push(val); }
    }
    await pool.query(`UPDATE master_rule_data SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
  },

  async deleteMasterRule(dbName: string, id: number): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(`DELETE FROM rule_management WHERE master_rule_id = ?`, [id]);
    await pool.query(`DELETE FROM master_rule_data WHERE id = ?`, [id]);
  },

  async updateRuleStatus(dbName: string, id: number, status: string): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `UPDATE master_rule_data SET rule_status = ?, updated_at = UNIX_TIMESTAMP() WHERE id = ?`, [status, id],
    );
    await pool.query(
      `UPDATE rule_management SET rule_status = ?, updated_at = UNIX_TIMESTAMP() WHERE master_rule_id = ?`, [status, id],
    );
  },

  async createSubRule(
    dbName: string,
    data: {
      master_rule_id: number; rule_name: string; rule_type: string; marketplace_id: string;
      marketplace_name?: string; rule_status: string; campaign_list?: string;
      asin_included?: string; criteria?: string; negative_criteria?: string; filtered_by?: string;
      bid_change_type?: string; bid_value?: number; bid_value_type?: string;
      min_bid?: number; max_bid?: number; max_afford_bid?: number;
      move_from_negative_targeting?: string; move_to_negative_targeting_type?: string;
      move_to_negative_targeting_ids?: string; time_periods?: string;
      exclude_campaigns?: string; frequency?: string; budget_rule_type?: string;
      budget_date_range?: string; budget_recommended_events?: string; recurrence?: string;
      performance_metric?: string; increase_by_percentage?: number; increased_budget_amount?: number;
    },
  ): Promise<number> {
    const pool = getTenantPool(dbName);
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO rule_management
         (master_rule_id, rule_name, rule_type, marketplace_id, marketplace_name, rule_status,
          campaign_list, asin_included, criteria, negative_criteria, filtered_by, bid_change_type, bid_value,
          bid_value_type, min_bid, max_bid, max_afford_bid, move_from_negative_targeting,
          move_to_negative_targeting_type, move_to_negative_targeting_ids, time_periods,
          exclude_campaigns, frequency, budget_rule_type, budget_date_range,
          budget_recommended_events, recurrence, performance_metric, increase_by_percentage,
          increased_budget_amount, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UNIX_TIMESTAMP(), UNIX_TIMESTAMP())`,
      [
        data.master_rule_id, data.rule_name, data.rule_type, data.marketplace_id,
        data.marketplace_name ?? null, data.rule_status,
        data.campaign_list ?? null, data.asin_included ?? null,
        data.criteria ?? null, data.negative_criteria ?? null, data.filtered_by ?? null,
        data.bid_change_type ?? null, data.bid_value ?? null, data.bid_value_type ?? null,
        data.min_bid ?? null, data.max_bid ?? null, data.max_afford_bid ?? null,
        data.move_from_negative_targeting ?? null, data.move_to_negative_targeting_type ?? null,
        data.move_to_negative_targeting_ids ?? null, data.time_periods ?? null,
        data.exclude_campaigns ?? null, data.frequency ?? null,
        data.budget_rule_type ?? null, data.budget_date_range ?? null,
        data.budget_recommended_events ?? null, data.recurrence ?? null,
        data.performance_metric ?? null, data.increase_by_percentage ?? null,
        data.increased_budget_amount ?? null,
      ],
    );
    return result.insertId;
  },

  /**
   * Every live stock rule of a marketplace with its sub-rules, for the Stock Rules list
   * (levels as the guard reads them) and the same-products check.
   */
  async listStockRulesWithSubs(dbName: string, marketplaceId: string): Promise<Array<{
    id: number; name: string; rule_status: string; subs: RowDataPacket[];
  }>> {
    const pool = getTenantPool(dbName);
    const [masters] = await pool.query<RowDataPacket[]>(
      `SELECT id, name, rule_status FROM master_rule_data
        WHERE rule_type = 'inventory' AND marketplace_id = ? AND deleted_at IS NULL`,
      [marketplaceId],
    );
    if (!masters.length) return [];
    const [subs] = await pool.query<RowDataPacket[]>(
      `SELECT master_rule_id, rule_type, criteria, negative_criteria, campaign_list, asin_included, filtered_by
         FROM rule_management WHERE master_rule_id IN (?) AND deleted_at IS NULL ORDER BY id ASC`,
      [masters.map((m) => m['id'])],
    );
    return masters.map((m) => ({
      id: Number(m['id']), name: String(m['name'] ?? ''), rule_status: String(m['rule_status'] ?? ''),
      subs: subs.filter((s) => Number(s['master_rule_id']) === Number(m['id'])),
    }));
  },

  /** The highest sub-rule id of a master (0 when none), to replace its rules without a gap. */
  async maxSubRuleId(dbName: string, masterId: number): Promise<number> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT COALESCE(MAX(id), 0) AS m FROM rule_management WHERE master_rule_id = ?`, [masterId],
    );
    return Number((rows as RowDataPacket[])[0]?.['m'] ?? 0);
  },

  async deleteSubRulesUpTo(dbName: string, masterId: number, maxId: number): Promise<void> {
    await getTenantPool(dbName).query(`DELETE FROM rule_management WHERE master_rule_id = ? AND id <= ?`, [masterId, maxId]);
  },

  async deleteSubRulesAbove(dbName: string, masterId: number, maxId: number): Promise<void> {
    await getTenantPool(dbName).query(`DELETE FROM rule_management WHERE master_rule_id = ? AND id > ?`, [masterId, maxId]);
  },

  async deleteSubRulesByMasterId(dbName: string, masterId: number): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(`DELETE FROM rule_management WHERE master_rule_id = ?`, [masterId]);
  },

  async updateSubRulesCampaignList(dbName: string, masterId: number, campaignListJson: string): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `UPDATE rule_management SET campaign_list = ?, updated_at = UNIX_TIMESTAMP() WHERE master_rule_id = ? AND deleted_at IS NULL`,
      [campaignListJson, masterId],
    );
  },

  /** One sub-rule's campaigns (the form's `filtered_by` pick and the stored list), e.g. after a campaign is taken out of it. */
  async updateSubRuleCampaigns(dbName: string, subRuleId: number, filteredByJson: string, campaignListJson: string): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `UPDATE rule_management SET filtered_by = ?, campaign_list = ?, updated_at = UNIX_TIMESTAMP() WHERE id = ? AND deleted_at IS NULL`,
      [filteredByJson, campaignListJson, subRuleId],
    );
  },

  async getAppliedRuleLogs(
    dbName: string,
    q: { marketplace_id?: string; rule_id?: string | number; master_rule_id?: string | number; rule_type?: string; campaign_id?: string; start_date?: string; end_date?: string; status?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    // The SELECT below names `asin`, a newer column. On a tenant that has not had
    // it added yet the query would fail, be swallowed by the .catch, and the log
    // modal would show "no data" for every rule — so the same guard the writers use
    // runs here too. Memoized per pool, so this is a no-op after the first call.
    await ensureAppliedRuleLogSchema(pool);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id)  { conds.push('marketplace_id = ?');  params.push(q.marketplace_id); }
    if (q.rule_id)         { conds.push('rule_id = ?');         params.push(q.rule_id); }
    if (q.master_rule_id)  { conds.push('master_rule_id = ?');  params.push(q.master_rule_id); }
    if (q.rule_type)       { conds.push('rule_type = ?');       params.push(q.rule_type); }
    if (q.campaign_id)     { conds.push('campaign_id = ?');     params.push(q.campaign_id); }
    if (q.start_date)      { conds.push('date >= ?');           params.push(q.start_date); }
    if (q.end_date)        { conds.push('date <= ?');           params.push(q.end_date); }
    // The log modals' status filter. Only the statuses the writers use; anything else is ignored.
    if (q.status && APPLIED_LOG_STATUSES.has(q.status)) { conds.push('status = ?'); params.push(q.status); }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM adv_applied_rule_logs ${where}`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, date, rule_type, rule_id, master_rule_id, advertising_type,
              campaign_id, campaign_name, ad_group_id, ad_group_name, target_id, target_text,
              targeting_expression_type, targeting_expression_value, keyword_id, keyword_text,
              match_type, asin, old_bid, new_bid, old_budget, new_budget, display_change_text,
              remark, marketplace_id, profile_id, marketplace_name, status, created_at
       FROM adv_applied_rule_logs ${where}
       -- Newest run first. created_at leads so the ordering still holds if ids
       -- ever stop tracking insertion order (a restored table, a second writer);
       -- id breaks the tie, since every row of one run shares a timestamp.
       ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);
    return { rows: rows as RowDataPacket[], total };
  },

  async getActionLogs(
    dbName: string,
    q: { marketplace_id?: string; start_date?: string; end_date?: string },
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id) { conds.push('marketplace_id = ?'); params.push(q.marketplace_id); }
    if (q.start_date)     { conds.push('date >= ?');          params.push(q.start_date); }
    if (q.end_date)       { conds.push('date <= ?');          params.push(q.end_date); }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const [rows] = await pool.query<RowDataPacket[]>(
      // Classified from `status` alone. The previous version OR'd in a
      // "display_change_text NOT LIKE '%Error%'" test, which made every dry_run row
      // satisfy BOTH arms and get counted as a success AND a failure at once; with
      // 'skipped' rows now written by the inventory guard it would have miscounted
      // those the same way. dry_run and skipped belong in neither column — one is a
      // preview, the other an explicit no-action.
      //
      // Legacy rows (status stored as int 0, or NULL, before the column was widened
      // to VARCHAR) count as successes: the old writers logged before calling Amazon,
      // so those rows recorded an applied change, and that is also the column they
      // already appeared in.
      `SELECT date,
              COUNT(*) AS total_executions,
              SUM(CASE WHEN status = 'success' OR status IS NULL OR status IN ('0', '') THEN 1 ELSE 0 END) AS success_count,
              SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_count
       FROM adv_applied_rule_logs ${where}
       GROUP BY date ORDER BY date DESC`,
      params,
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  async getTargetingList(
    dbName: string,
    marketplaceId: string,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT keyword, keyword_type, match_type, targeting, campaign_id, campaign_name
       FROM sp_targeting_report
       WHERE marketplace_id = ? AND ad_keyword_status = 'ENABLED'
       ORDER BY campaign_name, keyword
       LIMIT 500`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  /**
   * Distinct advertised ASINs, for the stock rule's product picker.
   *
   * Read from the advertising reports — the same tables the guard itself uses to
   * discover what is advertised — so the picker can only offer products the rule
   * could actually act on. A general product list would include listings that have
   * never been advertised, and picking one would produce a rule that quietly never
   * matches anything.
   *
   * NOT windowed by report_date. It was, by 60 days, and that was wrong twice over:
   * an ad that has been paused (by this rule, or by the seller) stops being
   * reported at all, and an account whose report sync is behind by more than the
   * window returned an empty picker while the Product Ads page — reading the very
   * same table without a date filter — showed a full list. This is a catalogue of
   * what has ever been advertised, not a performance view, and GROUP BY + LIMIT
   * bound it regardless.
   */
  async getAdvertisedAsinList(
    dbName: string,
    marketplaceId: string,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);

    // Sponsored Products and Sponsored Display, matching what a stock rule can
    // actually act on. Read as two plain queries and merged below rather than as
    // one UNION with a join: the two reports name their ASIN column differently
    // and SD carries two generations of it.
    const [spRows] = await pool.query<RowDataPacket[]>(
      `SELECT advertised_asin AS asin, MAX(advertised_sku) AS sku
       FROM sp_advertised_product_report
       WHERE marketplace_id = ?
         AND advertised_asin IS NOT NULL AND advertised_asin <> ''
       GROUP BY advertised_asin
       ORDER BY advertised_asin
       LIMIT 5000`,
      [marketplaceId],
    ).catch((err: Error) => {
      logger.warn(`getAdvertisedAsinList: SP query failed for marketplace=${marketplaceId}: ${err.message}`);
      return [[] as RowDataPacket[], null];
    });

    const sdAsin = `COALESCE(NULLIF(asin, ''), NULLIF(promoted_asin, '0'))`;
    const sdSku = `COALESCE(NULLIF(sku, ''), NULLIF(promoted_sku, '0'))`;
    const [sdRows] = await pool.query<RowDataPacket[]>(
      `SELECT ${sdAsin} AS asin, MAX(${sdSku}) AS sku
       FROM sd_product_ads_report
       WHERE marketplace_id = ?
         AND ${sdAsin} IS NOT NULL AND ${sdAsin} <> ''
       GROUP BY ${sdAsin}
       ORDER BY 1
       LIMIT 5000`,
      [marketplaceId],
    ).catch((err: Error) => {
      logger.warn(`getAdvertisedAsinList: SD query failed for marketplace=${marketplaceId}: ${err.message}`);
      return [[] as RowDataPacket[], null];
    });

    const byAsin = new Map<string, { asin: string; sku: string | null; title: string | null; image: string | null }>();
    for (const r of [...(spRows as RowDataPacket[]), ...(sdRows as RowDataPacket[])]) {
      const asin = String(r['asin'] ?? '').trim().toUpperCase();
      if (!asin) continue;
      const existing = byAsin.get(asin);
      const sku = r['sku'] ? String(r['sku']) : null;
      if (existing) { if (!existing.sku && sku) existing.sku = sku; continue; }
      byAsin.set(asin, { asin, sku, title: null, image: null });
    }

    if (!byAsin.size) return [];

    // Titles are a separate lookup so a missing or unsynced listings report cannot
    // reduce the ASIN list — the ASIN alone is a poor label, but no label at all is
    // better than no product.
    const asins = [...byAsin.keys()];
    for (let i = 0; i < asins.length; i += 500) {
      const batch = asins.slice(i, i + 500);
      const [titleRows] = await pool.query<RowDataPacket[]>(
        `SELECT asin1 AS asin, MAX(item_name) AS title, MAX(NULLIF(image_url, '')) AS image
         FROM product_report_data
         WHERE marketplace_id = ? AND asin1 IN (${batch.map(() => '?').join(',')})
         GROUP BY asin1`,
        [marketplaceId, ...batch],
      ).catch((err: Error) => {
        logger.warn(`getAdvertisedAsinList: title lookup failed for marketplace=${marketplaceId}: ${err.message}`);
        return [[] as RowDataPacket[], null];
      });
      for (const r of titleRows as RowDataPacket[]) {
        const entry = byAsin.get(String(r['asin'] ?? '').trim().toUpperCase());
        if (entry && r['title']) entry.title = String(r['title']);
        // For the product pickers, so a seller recognises a product by its picture.
        if (entry && r['image']) entry.image = String(r['image']);
      }
    }

    return [...byAsin.values()].sort((a, b) => a.asin.localeCompare(b.asin)) as unknown as RowDataPacket[];
  },

  // ── Wave 5: Recommendation Alerts ─────────────────────────────────────────

  async getAlertCountsByType(
    dbName: string,
    marketplaceId: string,
  ): Promise<Record<string, number>> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT alert_type, COUNT(*) AS total
       FROM recommendation_alerts_history
       WHERE marketplace_id = ?
       GROUP BY alert_type`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    const result: Record<string, number> = {};
    for (const row of rows as RowDataPacket[]) {
      result[String(row['alert_type'] ?? '')] = Number(row['total'] ?? 0);
    }
    return result;
  },

  async deleteAlertsByType(
    dbName: string,
    marketplaceId: string,
    alertType: string,
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `DELETE FROM recommendation_alerts_history WHERE marketplace_id = ? AND alert_type = ?`,
      [marketplaceId, alertType],
    ).catch(() => null);
  },

  async listRecommendationAlerts(
    dbName: string,
    q: { marketplace_id?: string; alert_type?: string; is_read?: boolean | string; start_date?: string; end_date?: string; search?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id) { conds.push('marketplace_id = ?'); params.push(q.marketplace_id); }
    if (q.alert_type)     { conds.push('alert_type = ?');     params.push(q.alert_type); }
    if (q.start_date)     { conds.push('history_date >= ?');  params.push(q.start_date); }
    if (q.end_date)       { conds.push('history_date <= ?');  params.push(q.end_date); }
    if (q.is_read !== undefined) {
      const val = q.is_read === true || q.is_read === 'true' || q.is_read === '1' ? 1 : 0;
      conds.push('is_read = ?');
      params.push(val);
    }
    // json_data holds a different shape per alert type (ASIN/SKU/product name for
    // product alerts, campaign_name for campaign alerts, etc.) — a plain substring
    // match against the raw JSON text covers every type with one generic condition.
    if (q.search?.trim()) {
      conds.push('LOWER(json_data) LIKE ?');
      params.push(`%${q.search.trim().toLowerCase()}%`);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM recommendation_alerts_history ${where}`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    // Product-level alert types carry a parent_asin/asin1 (or asin) pair in json_data.
    // Sorting on the resolved parent first puts every child ASIN of the same variation
    // family on adjacent rows, so the UI can group them under one parent heading.
    // Every other alert type (campaign/billing/review-level) keeps the original
    // recency-only order — untouched by this.
    const orderBy = q.alert_type && PRODUCT_ALERT_TYPES_WITH_PARENT_ASIN.has(q.alert_type)
      ? `ORDER BY COALESCE(
           JSON_UNQUOTE(JSON_EXTRACT(json_data, '$.parent_asin')),
           JSON_UNQUOTE(JSON_EXTRACT(json_data, '$.asin1')),
           JSON_UNQUOTE(JSON_EXTRACT(json_data, '$.asin'))
         ) ASC, id DESC`
      : 'ORDER BY id DESC';

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, history_date, alert_type, column_name, previous_value, new_value,
              json_data, marketplace_id, is_send, is_read, status, created_at
       FROM recommendation_alerts_history ${where}
       ${orderBy} LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);
    return { rows: rows as RowDataPacket[], total };
  },

  async getUnreadAlertCounts(
    dbName: string,
    marketplaceId: string,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT alert_type, COUNT(*) AS unread_count
       FROM recommendation_alerts_history
       WHERE marketplace_id = ? AND is_read = 0
       GROUP BY alert_type`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  async markAlertsAsRead(
    dbName: string,
    marketplaceId: string,
    alertTypes?: string[],
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    if (alertTypes?.length) {
      await pool.query(
        `UPDATE recommendation_alerts_history
         SET is_read = 1, updated_at = NOW()
         WHERE marketplace_id = ? AND alert_type IN (?) AND is_read = 0`,
        [marketplaceId, alertTypes],
      ).catch(() => null);
    } else {
      await pool.query(
        `UPDATE recommendation_alerts_history
         SET is_read = 1, updated_at = NOW()
         WHERE marketplace_id = ? AND is_read = 0`,
        [marketplaceId],
      ).catch(() => null);
    }
  },

  // ── Wave 5: Campaign KPI Snapshot ─────────────────────────────────────────

  async getCampaignMetricsSnapshot(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    campaignId?: string,
    advertisingType?: string,
  ): Promise<{ sp: RowDataPacket[]; sb: RowDataPacket[]; sd: RowDataPacket[] }> {
    const pool = getTenantPool(dbName);
    const buildConds = (table: string, withCampaignId: boolean) => {
      const c = ['marketplace_id = ?', 'report_date BETWEEN ? AND ?'];
      if (withCampaignId && campaignId) c.push('campaign_id = ?');
      return c.join(' AND ');
    };
    const baseP = (withCampaignId: boolean): unknown[] => {
      const p: unknown[] = [marketplaceId, startDate, endDate];
      if (withCampaignId && campaignId) p.push(campaignId);
      return p;
    };

    const runSP = !advertisingType || advertisingType === 'SPONSORED_PRODUCTS';
    const runSB = !advertisingType || advertisingType === 'SPONSORED_BRANDS';
    const runSD = !advertisingType || advertisingType === 'SPONSORED_DISPLAY';

    // Read through (marketplace_id, report_date): MySQL often picks a full scan of the table
    // instead (account 593, 30 days: 6.4 s, 0.9 s with the hint, same rows; the agency "All
    // Clients" overview reads it for every client). A missing index only makes MySQL ignore it.
    const [sp] = runSP ? await pool.query<RowDataPacket[]>(
      `SELECT /*+ INDEX(sp_targeting_report \`idx-sp_targeting_report-marketplace_report_date\`) */ campaign_id, campaign_name,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(purchases7d),0) AS orders,
              ROUND(IFNULL(SUM(sales7d),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ${campaignKpiColumns(SP_7D_KPI)}
       FROM sp_targeting_report
       WHERE ${buildConds('sp_targeting_report', true)}
       GROUP BY campaign_id`,
      baseP(true),
    ).catch(() => [[] as RowDataPacket[], null]) : [[] as RowDataPacket[], null];

    const [sb] = runSB ? await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(purchases),0) AS orders,
              ROUND(IFNULL(SUM(sales),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ${campaignKpiColumns(SB_SD_KPI)}
       FROM sb_campaigns_report
       WHERE ${buildConds('sb_campaigns_report', true)}
       GROUP BY campaign_id`,
      baseP(true),
    ).catch(() => [[] as RowDataPacket[], null]) : [[] as RowDataPacket[], null];

    const [sd] = runSD ? await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(purchases),0) AS orders,
              ROUND(IFNULL(SUM(sales),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ${campaignKpiColumns(SB_SD_KPI)}
       FROM sd_campaigns_report
       WHERE ${buildConds('sd_campaigns_report', true)}
       GROUP BY campaign_id`,
      baseP(true),
    ).catch(() => [[] as RowDataPacket[], null]) : [[] as RowDataPacket[], null];

    return {
      sp: sp as RowDataPacket[],
      sb: sb as RowDataPacket[],
      sd: sd as RowDataPacket[],
    };
  },

  // ── Wave 6: Execution Logging ───────────────────────────────────────────────

  /**
   * Insert a new PENDING event into the tenant DB and atomically increment
   * `pending_reports` on the master `users` row so the Python schedulers
   * immediately pick this user up in the next cycle.
   *
   * Previously `createEventProcess` had no callers and never incremented
   * `pending_reports`, which meant users with freshly-created events were
   * permanently skipped by the scheduler (`pending_reports > 0` guard).
   *
   * @param userId  Master DB user ID — required so we can bump pending_reports.
   *                Pass the numeric or string user ID from the JWT / session.
   */
  async createEventProcess(
    dbName: string,
    userId: string | number,
    marketplaceId: string,
    eventName: string,
    eventType: string,
    priority: 'LOW' | 'MEDIUM' | 'HIGH' = 'MEDIUM',
    detail?: string,
  ): Promise<number | null> {
    const pool = getTenantPool(dbName);
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO system_event_processes
         (event_name, event_type, event_status, priority, marketplace_id, event_details, status, created_at, updated_at)
       VALUES (?, ?, 'PENDING', ?, ?, ?, 1, NOW(), NOW())`,
      [eventName, eventType, priority, marketplaceId, detail ?? null],
    ).catch(() => null as unknown as [ResultSetHeader, unknown]);

    const insertId = result?.insertId ?? null;

    // Increment pending_reports on master DB so the Python scheduler's
    // `pending_reports > 0` gate lets this user through on the next cycle.
    if (insertId !== null) {
      await userRepository.incrementPendingReports(userId, 1);
    }

    return insertId;
  },

  async updateEventStatus(
    dbName: string,
    eventId: number,
    status: 'PENDING' | 'SCHEDULED' | 'IN_PROGRESS' | 'DONE' | 'FAILED' | 'UNAUTHORIZED' | 'NOT_PROCESS',
    detail?: string,
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `UPDATE system_event_processes
       SET event_status = ?, event_details = COALESCE(?, event_details), updated_at = NOW()
       WHERE id = ?`,
      [status, detail ?? null, eventId],
    ).catch(() => null);
  },

  async getPendingEvents(
    dbName: string,
    marketplaceId: string,
    eventType?: string,
    limit = 50,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const conds = ['event_status IN (\'PENDING\', \'SCHEDULED\')', 'marketplace_id = ?'];
    const params: unknown[] = [marketplaceId];
    if (eventType) { conds.push('event_type = ?'); params.push(eventType); }
    params.push(limit);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM system_event_processes WHERE ${conds.join(' AND ')} ORDER BY created_at ASC LIMIT ?`,
      params,
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  async getFailedEvents(
    dbName: string,
    marketplaceId: string,
    maxRetries = 3,
    limit = 50,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM system_event_processes
       WHERE marketplace_id = ? AND (event_status = 'FAILED' OR retry_count >= ?)
       ORDER BY updated_at ASC LIMIT ?`,
      [marketplaceId, maxRetries, limit],
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  async incrementEventRetry(dbName: string, eventId: number): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `UPDATE system_event_processes SET retry_count = retry_count + 1, updated_at = NOW() WHERE id = ?`,
      [eventId],
    ).catch(() => null);
  },

  // ── Wave 8: Keyword Targeting ──────────────────────────────────────────────

  async listKeywords(
    dbName: string,
    q: { marketplace_id: string; profile_id?: string; campaign_id?: string; ad_group_id?: string; keyword?: string; match_type?: string; start_date?: string; end_date?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const spc = spCols();
    const pool = getTenantPool(dbName);
    const k = kpiSql(spc);
    const conds: string[] = ['marketplace_id = ?'];
    const params: unknown[] = [q.marketplace_id];

    if (q.profile_id)  { conds.push('profile_id = ?');  params.push(q.profile_id); }
    if (q.campaign_id) { conds.push('campaign_id = ?'); params.push(q.campaign_id); }
    if (q.ad_group_id) { conds.push('ad_group_id = ?'); params.push(q.ad_group_id); }
    if (q.keyword)     { conds.push('keyword LIKE ?');  params.push(`%${q.keyword}%`); }
    if (q.match_type)  { conds.push('match_type = ?');  params.push(q.match_type); }
    if (q.start_date && q.end_date) {
      conds.push('report_date BETWEEN ? AND ?');
      params.push(q.start_date, q.end_date);
    }

    const where = `WHERE ${conds.join(' AND ')}`;

    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM sp_targeting_report ${where}`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT keyword_id, keyword, keyword_type, match_type, targeting, ad_keyword_status,
              campaign_id, campaign_name, ad_group_id,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales,
              IFNULL(SUM(${spc.orders}),0) AS orders,
              ${k.cpc()} AS CPC,
              ${k.ctr()} AS CTR,
              ${k.acos()} AS ACoS
       FROM sp_targeting_report ${where}
       GROUP BY keyword_id ORDER BY SUM(cost) DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);

    return { rows: rows as RowDataPacket[], total };
  },

  async listSearchTerms(
    dbName: string,
    q: {
      marketplace_id: string; campaign_id?: string; keyword?: string; search_term?: string;
      start_date?: string; end_date?: string; order_column?: string; order_value?: string;
      metric_filter?: MetricFilter[];
      campaign_state?: string | string[]; match_type?: string | string[];
      keyword_state?: string | string[]; targeting_type?: string | string[];
      campaign_type?: string | string[];
    },
    limit: number,
    offset: number,
    opts: {
      /**
       * Read Sponsored Brands search terms alongside Sponsored Products.
       *
       * On for the harvest tab, off for the negative tab: there is no Amazon route here for
       * SB negative keywords, so listing SB terms there would offer an action that cannot be
       * carried out.
       */
      includeSb?: boolean;
      /**
       * Hide terms that already exist as a keyword in a manual campaign.
       *
       * Done HERE, in the query, rather than after the page comes back — filtering a fetched
       * page would leave it with three rows where ten were asked for, and a total that counts
       * rows the seller can never see.
       */
      hideExisting?: boolean;
    } = {},
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    // The search-term source aliases every ad type to the SP 7-day column names.
    const k = kpiSql({ alias: 's', sales: 'sales7d', orders: 'purchases7d' });
    const SAFE_COLS = new Set(['search_term', 'clicks', 'spend', 'sales', 'orders', 'ACoS', 'CTR']);
    // The marketplace is applied inside each UNION branch (see searchTermSource); the outer
    // WHERE starts from a tautology so the optional filters below can all be ANDed on.
    const conds: string[] = ['1 = 1'];
    const params: unknown[] = [];

    // Accepts either a single value or an array (multi-select) — normalizes both to an IN(...)
    // list. No-ops (adds nothing) for undefined/null/empty, exactly like the plain `if` checks
    // below it for the other fields — an absent filter never narrows the result set.
    const addInClause = (col: string, val: string | string[] | undefined): void => {
      if (val === undefined || val === null) return;
      const values = (Array.isArray(val) ? val : [val]).filter((v) => v !== '' && v != null);
      if (!values.length) return;
      conds.push(`${col} IN (${values.map(() => '?').join(',')})`);
      params.push(...values);
    };

    if (q.campaign_id)  { conds.push('s.campaign_id = ?');   params.push(q.campaign_id); }
    if (q.keyword)      { conds.push('s.keyword LIKE ?');     params.push(`%${q.keyword}%`); }
    if (q.search_term)  { conds.push('s.search_term LIKE ?'); params.push(`%${q.search_term}%`); }
    // The date range is applied inside each UNION branch, where the report tables' own indexes
    // can serve it — see searchTermSource.
    addInClause('s.campaign_status', q.campaign_state);
    addInClause('s.match_type', q.match_type);
    addInClause('s.ad_keyword_status', q.keyword_state);
    // Ad type, now that the source holds more than one. Previously accepted and ignored,
    // because the only table read was Sponsored-Products-only.
    addInClause('s.campaign_type', q.campaign_type);
    // targeting_type isn't a column on sp_search_term_report — AUTO/MANUAL lives on
    // all_campaign_list, scoped by marketplace + campaign_id (same source the response's
    // own source_targeting_type already resolves from — see getCampaignTargetingMap above).
    {
      const targetingValues = q.targeting_type === undefined || q.targeting_type === null
        ? []
        : (Array.isArray(q.targeting_type) ? q.targeting_type : [q.targeting_type]).filter((v) => v !== '' && v != null);
      if (targetingValues.length) {
        // Auto/Manual is a Sponsored Products idea — SB campaigns carry no targeting setting
        // at all. Applied to every row, the negative tab's default "Manual" filter would drop
        // every SB term; so it narrows SP rows only and lets SB rows through.
        conds.push(
          `(s.campaign_type <> 'SPONSORED_PRODUCTS' OR s.campaign_id IN (SELECT campaign_id FROM all_campaign_list ` +
          `WHERE marketplace_id = ? AND targeting_settings IN (${targetingValues.map(() => '?').join(',')})))`,
        );
        params.push(q.marketplace_id, ...targetingValues);
      }
    }

    const col = q.order_column && SAFE_COLS.has(q.order_column) ? q.order_column : 'spend';
    const dir = q.order_value === 'SORT_ASC' ? 'ASC' : 'DESC';
    // Server-side performance-threshold filter (e.g. orders >= 2 AND ACoS <= 30) so the DB
    // returns only qualifying terms instead of the caller having to review thousands.
    // The 'sp' map serves both ad types: the SB branch renames its columns to the SP names.
    const { clause: having, params: havingParams } = buildHavingClause(q.metric_filter ?? [], 'sp');
    // One row per term PER source campaign/ad group — harvesting promotes a term into the
    // campaign/ad group where it actually performed.
    const groupBy = 'GROUP BY s.search_term, s.campaign_id, s.ad_group_id, s.campaign_type';

    const run = async (withSb: boolean): Promise<{ rows: RowDataPacket[]; total: number }> => {
      const { from, fromParams } = searchTermSource(q, withSb, opts.hideExisting === true);
      const allConds = opts.hideExisting ? [...conds, 'ex.kw IS NULL'] : conds;
      const where = `WHERE ${allConds.join(' AND ')}`;

      // Count must reflect the WHERE + HAVING, over the same grouping.
      const [countRows] = await pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS total FROM (
           SELECT 1 FROM ${from} ${where} ${groupBy} ${having}
         ) t`,
        [...fromParams, ...params, ...havingParams],
      );
      const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT s.search_term, s.campaign_id, s.ad_group_id, s.campaign_type,
                MAX(s.keyword) AS keyword, MAX(s.match_type) AS match_type,
                MAX(s.campaign_name) AS campaign_name, MAX(s.ad_group_name) AS ad_group_name,
                IFNULL(SUM(s.impressions),0) AS impressions,
                IFNULL(SUM(s.clicks),0) AS clicks,
                ROUND(IFNULL(SUM(s.cost),0),2) AS spend,
                ROUND(IFNULL(SUM(s.sales7d),0),2) AS sales,
                IFNULL(SUM(s.purchases7d),0) AS orders,
                ${k.cpc()} AS CPC,
                ${k.ctr()} AS CTR,
                ${k.acos()} AS ACoS
         FROM ${from} ${where}
         ${groupBy} ${having} ORDER BY ${col} ${dir} LIMIT ? OFFSET ?`,
        [...fromParams, ...params, ...havingParams, limit, offset],
      );
      return { rows: rows as RowDataPacket[], total };
    };

    const includeSb = opts.includeSb === true;
    try {
      return await run(includeSb);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // A tenant missing the SB report table must still get its SP terms. Anything else is a
      // real failure and is logged rather than swallowed: an empty list on this page reads as
      // "you have no search terms", which is a much worse thing to be told wrongly.
      if (includeSb && /sb_search_term_report|doesn't exist|ER_NO_SUCH_TABLE/i.test(msg)) {
        try { return await run(false); } catch { /* fall through to the log below */ }
      }
      logger.warn(`listSearchTerms failed for ${dbName}: ${msg}`);
      return { rows: [], total: 0 };
    }
  },

  /**
   * Record keywords/negatives created from the manual Keyword Harvesting page so the UI can
   * still show them as "Harvested" after a refresh (the in-memory flag is lost otherwise).
   * Reuses adv_applied_rule_logs with rule_id = 0 to mark a manual (non-rule) action — the
   * Action Log always filters by a specific rule_id, so these rows never pollute a rule's log.
   */
  async logHarvestedKeywords(
    dbName: string,
    rows: Array<{
      marketplace_id: string; campaign_id: string; ad_group_id: string;
      keyword_text: string; match_type: string; bid?: number; is_negative?: boolean;
      advertising_type?: string;
    }>,
  ): Promise<void> {
    if (!rows.length) return;
    const pool = getTenantPool(dbName);
    await ensureAppliedRuleLogSchema(pool);
    const today = new Date().toISOString().slice(0, 10);
    const values = rows.map(() =>
      `(?, 'search_term', 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'success', UNIX_TIMESTAMP()*1000, UNIX_TIMESTAMP()*1000)`,
    ).join(',');
    const params: unknown[] = [];
    for (const r of rows) {
      params.push(
        today, r.advertising_type ?? 'SPONSORED_PRODUCTS',
        r.campaign_id, r.ad_group_id, r.keyword_text, r.match_type,
        r.bid ?? 0,
        r.is_negative ? `Manual: negate "${r.keyword_text}"` : `Manual: harvest "${r.keyword_text}"`,
        'manual',
        // marketplace_id is REQUIRED — getHarvestedTermsInfo filters on it, so omitting it
        // would make every logged harvest invisible to the "already harvested" check.
        r.marketplace_id,
      );
    }
    await pool.query(
      `INSERT INTO adv_applied_rule_logs
         (date, rule_type, rule_id, master_rule_id, advertising_type,
          campaign_id, ad_group_id, keyword_text, match_type, new_bid,
          display_change_text, remark, marketplace_id, status, created_at, updated_at)
       VALUES ${values}`,
      params,
    ).catch(() => null); // logging must never fail the user's create
  },

  /**
   * Every keyword Bid Bison added — or every search term it blocked — for one marketplace,
   * for the download on the Keyword Harvesting page.
   *
   * Both routes count: the automatic harvester (Autopilot or a rule) and the seller pressing
   * Harvest / Negate on the page itself. Both are written to adv_applied_rule_logs with
   * rule_type 'search_term'; a manual row carries remark = 'manual'.
   *
   * Keywords and negatives are told apart by the sentence each writer records — automatic
   * negations begin "Negate ", manual ones "Manual: negate ". Kept to this one predicate so
   * the two files cannot both claim, or both miss, the same row.
   *
   * `reverted` rows are included and labelled: a negative the seller later removed was still
   * something Bid Bison did, and dropping it would make the file disagree with the log.
   *
   * Bounded by the log itself, which keeps sixty days.
   */
  async listHarvestedForExport(
    dbName: string,
    marketplaceId: string,
    kind: 'keyword' | 'negative',
    startDate: string,
    endDate: string,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const isNegate = negateLogSql('l');
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT l.date, l.created_at, l.remark, l.status,
              m.name AS rule_name,
              l.campaign_id,
              COALESCE(NULLIF(l.campaign_name, ''), c.campaign_name) AS campaign_name,
              l.ad_group_id,
              COALESCE(NULLIF(l.ad_group_name, ''), g.ad_group_name) AS ad_group_name,
              l.keyword_text, l.match_type, l.new_bid
         FROM adv_applied_rule_logs l
         LEFT JOIN master_rule_data m ON m.id = l.master_rule_id AND l.master_rule_id > 0
         -- Manual rows are written without campaign or ad group names; the synced lists
         -- supply them, so the file names things the way the seller's console does.
         LEFT JOIN (
           SELECT campaign_id, MAX(campaign_name) AS campaign_name
             FROM all_campaign_list WHERE marketplace_id = ? GROUP BY campaign_id
         ) c ON c.campaign_id = l.campaign_id
         LEFT JOIN (
           SELECT ad_group_id, MAX(ad_group_name) AS ad_group_name
             FROM all_targeting_list WHERE marketplace_id = ? GROUP BY ad_group_id
         ) g ON g.ad_group_id = l.ad_group_id
        WHERE l.marketplace_id = ?
          AND l.rule_type = 'search_term'
          AND l.status IN ('success', 'reverted')
          AND l.date BETWEEN ? AND ?
          AND ${kind === 'negative' ? isNegate : `NOT ${isNegate}`}
        ORDER BY l.date DESC, l.id DESC
        LIMIT 50000`,
      [marketplaceId, marketplaceId, marketplaceId, startDate, endDate],
    );
    return rows as RowDataPacket[];
  },

  /**
   * For a set of search terms, report which are already harvested (via our log) and which
   * already exist as a keyword on Amazon (via all_targeting_list). Used to mark rows in the
   * Keyword Harvesting table so a term is not harvested twice.
   * Matching is by keyword text per marketplace (case-insensitive).
   */
  async getHarvestedTermsInfo(
    dbName: string,
    marketplaceId: string,
    terms: string[],
  ): Promise<{
    harvested: Set<string>;
    existing: Map<string, {
      matchTypes: string[];
      campaignName: string | null;
      placements: Array<{ campaignId: string; matchType: string }>;
    }>;
  }> {
    const harvested = new Set<string>();
    const existing = new Map<string, {
      matchTypes: string[];
      campaignName: string | null;
      placements: Array<{ campaignId: string; matchType: string }>;
    }>();
    if (!terms.length) return { harvested, existing };
    const pool = getTenantPool(dbName);
    const ph = terms.map(() => '?').join(',');
    const lower = terms.map((t) => String(t).toLowerCase());

    const [logRows] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT LOWER(keyword_text) AS kw FROM adv_applied_rule_logs
       WHERE marketplace_id = ? AND rule_type = 'search_term' AND status = 'success'
         AND LOWER(keyword_text) IN (${ph})`,
      [marketplaceId, ...lower],
    ).catch(() => [[] as RowDataPacket[], null]);
    for (const r of logRows as RowDataPacket[]) harvested.add(String(r['kw'] ?? ''));

    // The existing-keyword text lives in `targeting` for synced rows; `keyword` is legacy and
    // is NULL on real tenants. COALESCE covers both so this check actually matches.
    // Report WHICH match types already exist (and an example campaign) rather than a plain
    // boolean: an existing PHRASE keyword must not block harvesting the same term as EXACT.
    // Group by campaign too: a term existing as EXACT in campaign A must NOT block harvesting
    // it into campaign B (a legitimately different keyword). Callers scope the duplicate check
    // to the campaign they are actually harvesting into.
    //
    // Two sources: the report-derived all_targeting_list (only keywords that served in the
    // last 30 days) and the complete keyword list bid-sync mirrors from Amazon
    // (advertising_keyword_targeting), so a keyword with no recent impressions still
    // counts as existing. Archived keywords are not existing ones in either.
    //
    // ASIN terms are matched against PRODUCT targets instead (report-derived asin="B0…" and
    // the targeting-clause mirror), reported with match type ASIN_SAME_AS so the page can
    // scope its duplicate check to the campaign exactly as it does for keywords.
    const asinLower = lower.filter((t) => /^b0[a-z0-9]{8}$/.test(t.trim()));
    const aph = asinLower.map(() => '?').join(',');
    const asinTargetsSql = asinLower.length
      ? `UNION ALL
         SELECT ${asinFromTargetingSql('targeting')} AS kw, campaign_id, 'ASIN_SAME_AS' AS match_type, campaign_name
         FROM all_targeting_list
         WHERE marketplace_id = ? AND match_type = 'TARGETING_EXPRESSION'
           AND COALESCE(UPPER(ad_keyword_status), '') <> 'ARCHIVED'
           AND ${asinFromTargetingSql('targeting')} IN (${aph})
         UNION ALL
         SELECT LOWER(TRIM(p.targeting_expression_value)) AS kw, p.campaign_id, 'ASIN_SAME_AS' AS match_type,
                (SELECT c.campaign_name FROM all_campaign_list c
                  WHERE c.campaign_id = p.campaign_id AND c.marketplace_id = p.marketplace_id
                  LIMIT 1) AS campaign_name
         FROM advertising_product_targeting p
         WHERE p.marketplace_id = ? AND UPPER(p.targeting_expression_type) = 'ASIN_SAME_AS'
           AND COALESCE(UPPER(p.product_targeting_state), '') <> 'ARCHIVED'
           AND LOWER(TRIM(p.targeting_expression_value)) IN (${aph})`
      : '';
    const asinTargetsParams = asinLower.length
      ? [marketplaceId, ...asinLower, marketplaceId, ...asinLower]
      : [];
    const [kwRows] = await pool.query<RowDataPacket[]>(
      `SELECT kw, campaign_id, match_type, MAX(campaign_name) AS campaign_name FROM (
         SELECT LOWER(TRIM(COALESCE(NULLIF(keyword, ''), targeting))) AS kw,
                campaign_id, match_type, campaign_name
         FROM all_targeting_list
         WHERE marketplace_id = ?
           AND COALESCE(NULLIF(keyword, ''), targeting) IS NOT NULL
           AND match_type IN ('EXACT', 'PHRASE', 'BROAD')
           AND COALESCE(UPPER(ad_keyword_status), '') <> 'ARCHIVED'
           AND LOWER(TRIM(COALESCE(NULLIF(keyword, ''), targeting))) IN (${ph})
         UNION ALL
         SELECT LOWER(TRIM(k.keyword_text)) AS kw, k.campaign_id, k.match_type,
                (SELECT c.campaign_name FROM all_campaign_list c
                  WHERE c.campaign_id = k.campaign_id AND c.marketplace_id = k.marketplace_id
                  LIMIT 1) AS campaign_name
         FROM advertising_keyword_targeting k
         WHERE k.marketplace_id = ?
           AND k.match_type IN ('EXACT', 'PHRASE', 'BROAD')
           AND COALESCE(UPPER(k.state), '') <> 'ARCHIVED'
           AND LOWER(TRIM(k.keyword_text)) IN (${ph})
         ${asinTargetsSql}
       ) known
       GROUP BY kw, campaign_id, match_type`,
      [marketplaceId, ...lower, marketplaceId, ...lower, ...asinTargetsParams],
    ).catch(() => [[] as RowDataPacket[], null]);
    for (const r of kwRows as RowDataPacket[]) {
      const kw = String(r['kw'] ?? '');
      const mt = String(r['match_type'] ?? '').toUpperCase();
      const cid = String(r['campaign_id'] ?? '');
      const prev = existing.get(kw) ?? { matchTypes: [], campaignName: null, placements: [] };
      if (mt && !prev.matchTypes.includes(mt)) prev.matchTypes.push(mt);
      if (mt && cid) prev.placements.push({ campaignId: cid, matchType: mt });
      if (!prev.campaignName && r['campaign_name']) prev.campaignName = String(r['campaign_name']);
      existing.set(kw, prev);
    }

    return { harvested, existing };
  },

  // Map campaign_id -> targeting_settings ('AUTO' | 'MANUAL') for a set of campaigns.
  // Used to flag auto-sourced search terms (which cannot be harvested into their source
  // ad group). Separate lookup (not a JOIN) so it never inflates the search-term SUM metrics.
  async getCampaignTargetingMap(
    dbName: string,
    marketplaceId: string,
    campaignIds: string[],
  ): Promise<Record<string, string>> {
    if (!campaignIds.length) return {};
    const pool = getTenantPool(dbName);
    const ph = campaignIds.map(() => '?').join(',');
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, MAX(targeting_settings) AS targeting_settings
       FROM all_campaign_list
       WHERE marketplace_id = ? AND campaign_id IN (${ph})
       GROUP BY campaign_id`,
      [marketplaceId, ...campaignIds],
    ).catch(() => [[] as RowDataPacket[], null]);
    const map: Record<string, string> = {};
    for (const r of rows as RowDataPacket[]) {
      if (r['campaign_id'] != null) map[String(r['campaign_id'])] = String(r['targeting_settings'] ?? '');
    }
    return map;
  },

  // ── Negative keywords / targets: sync, list, delete ────────────────────────

  /**
   * Upsert one sync run's negatives, keyed on the Amazon-issued id.
   *
   * `last_synced_at` is stamped on every row this run saw — including rows that already
   * existed — because it is what softDeleteNegativesMissingFromSync uses to tell "still on
   * Amazon" from "removed outside Bid-Bison". A row that reappears after being soft-deleted
   * (re-added in Seller Central) has `deleted_at` cleared, so it shows up in the list again.
   *
   * The ON DUPLICATE KEY UPDATE only dedupes once uq_neg_*_identity exists; the migration
   * creates it, and the tables ship empty so it can never fail on pre-existing duplicates.
   */
  async upsertNegatives(
    dbName: string,
    marketplaceId: string,
    profileId: string | null,
    rows: AmazonNegativeRow[],
    syncedAt: number,
  ): Promise<number> {
    if (!rows.length) return 0;
    const pool = getTenantPool(dbName);
    const BATCH = 200;
    let written = 0;

    const keywords = rows.filter(r => r.entity === 'keyword');
    const targets = rows.filter(r => r.entity === 'target');

    for (let i = 0; i < keywords.length; i += BATCH) {
      const batch = keywords.slice(i, i + BATCH);
      const values = batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(',');
      const params = batch.flatMap(r => [
        r.advertising_type ?? 'SPONSORED_PRODUCTS', r.level, r.campaign_id, r.ad_group_id, r.amazon_id,
        r.keyword_text, r.match_type, r.state, marketplaceId, profileId,
        syncedAt, syncedAt, syncedAt,
      ]);
      const [res] = await pool.query(
        `INSERT INTO advertising_negative_keywords
           (advertising_type, level, campaign_id, ad_group_id, keyword_id,
            keyword_text, match_type, state, marketplace_id, profile_id,
            last_synced_at, created_at, updated_at)
         VALUES ${values}
         ON DUPLICATE KEY UPDATE
           advertising_type=VALUES(advertising_type),
           level=VALUES(level), campaign_id=VALUES(campaign_id), ad_group_id=VALUES(ad_group_id),
           keyword_text=VALUES(keyword_text), match_type=VALUES(match_type), state=VALUES(state),
           profile_id=VALUES(profile_id), last_synced_at=VALUES(last_synced_at),
           updated_at=VALUES(updated_at), deleted_at=NULL`,
        params,
      ).catch((err: Error) => {
        logger.warn(`upsertNegatives(keywords): batch failed for ${dbName}: ${err.message}`);
        return [null];
      });
      if (res) written += batch.length;
    }

    for (let i = 0; i < targets.length; i += BATCH) {
      const batch = targets.slice(i, i + BATCH);
      const values = batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(',');
      const params = batch.flatMap(r => [
        'SPONSORED_PRODUCTS', r.level, r.campaign_id, r.ad_group_id, r.amazon_id,
        r.expression_type, r.expression_value, r.state, marketplaceId, profileId,
        syncedAt, syncedAt, syncedAt,
      ]);
      const [res] = await pool.query(
        `INSERT INTO advertising_negative_product_targeting
           (advertising_type, level, campaign_id, ad_group_id, target_id,
            expression_type, expression_value, state, marketplace_id, profile_id,
            last_synced_at, created_at, updated_at)
         VALUES ${values}
         ON DUPLICATE KEY UPDATE
           level=VALUES(level), campaign_id=VALUES(campaign_id), ad_group_id=VALUES(ad_group_id),
           expression_type=VALUES(expression_type), expression_value=VALUES(expression_value),
           state=VALUES(state), profile_id=VALUES(profile_id),
           last_synced_at=VALUES(last_synced_at), updated_at=VALUES(updated_at), deleted_at=NULL`,
        params,
      ).catch((err: Error) => {
        logger.warn(`upsertNegatives(targets): batch failed for ${dbName}: ${err.message}`);
        return [null];
      });
      if (res) written += batch.length;
    }

    return written;
  },

  /**
   * Soft-delete rows this sync run did not see — negatives removed on Amazon's side
   * (Seller Central, or another tool).
   *
   * Only ever called after a resource listed cleanly end to end. A partially-failed listing
   * would look identical to "everything was removed", and would wipe the user's whole list.
   *
   * Scoped to one ad type: SP and SB are listed by different endpoints, so a clean SP pass
   * says nothing about the SB rows (rows from before the column was filled count as SP).
   */
  async softDeleteNegativesMissingFromSync(
    dbName: string,
    marketplaceId: string,
    entity: NegativeEntity,
    syncedAt: number,
    advertisingType: NegativeAdType = 'SPONSORED_PRODUCTS',
  ): Promise<number> {
    const pool = getTenantPool(dbName);
    const table = entity === 'keyword'
      ? 'advertising_negative_keywords'
      : 'advertising_negative_product_targeting';
    const [res] = await pool.query(
      `UPDATE ${table}
       SET deleted_at = ?, updated_at = ?
       WHERE marketplace_id = ?
         AND COALESCE(advertising_type, 'SPONSORED_PRODUCTS') = ?
         AND deleted_at IS NULL
         AND (last_synced_at IS NULL OR last_synced_at < ?)`,
      [syncedAt, syncedAt, marketplaceId, advertisingType, syncedAt],
    ).catch((err: Error) => {
      logger.warn(`softDeleteNegativesMissingFromSync(${entity}) failed for ${dbName}: ${err.message}`);
      return [null];
    });
    return res ? ((res as ResultSetHeader).affectedRows ?? 0) : 0;
  },

  /**
   * The manage-negatives list: both tables unioned into one row shape, newest first.
   *
   * Row ids are namespaced (`k-12` / `t-12`) because the two tables have independent
   * auto-increments — a bare numeric id would be ambiguous the moment the user ticks one
   * of each and hits delete.
   *
   * The tiebreak is `value`, deliberately NOT `id`. Every row from one sync shares a single
   * `created_at`, so the tiebreak decides the entire order — and the namespaced id is a
   * string, so `id DESC` sorted every 't-…' ahead of every 'k-…'. On a real account that
   * put 553 product targets in front of the first negative keyword: 56 pages of ASINs, and
   * a user reasonably concluding their keywords were missing. Sorting on the value itself
   * interleaves the two kinds the way the reader expects.
   */
  async listNegativeTargeting(
    dbName: string,
    q: {
      marketplace_id: string; entity?: string; level?: string;
      campaign_id?: string; ad_group_id?: string; match_type?: string; search?: string;
      added_by?: string;
    },
    limit: number,
    offset: number,
    /** Autopilot's own rule ids, for the "Added by" filter. */
    owned: number[] = [],
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);

    const keywordSelect = `
      SELECT CONCAT('k-', nk.id) AS id, 'keyword' AS entity, nk.level AS level,
             nk.keyword_id AS amazon_id, nk.keyword_text AS value,
             nk.match_type AS match_type, NULL AS expression_type,
             nk.state AS state, nk.campaign_id AS campaign_id, nk.ad_group_id AS ad_group_id,
             nk.created_at AS created_at, nk.last_synced_at AS last_synced_at,
             COALESCE(nk.advertising_type, 'SPONSORED_PRODUCTS') AS advertising_type
      FROM advertising_negative_keywords nk
      WHERE nk.marketplace_id = ? AND nk.deleted_at IS NULL`;

    const targetSelect = `
      SELECT CONCAT('t-', nt.id) AS id, 'target' AS entity, nt.level AS level,
             nt.target_id AS amazon_id,
             COALESCE(nt.resolved_expression_value, nt.expression_value) AS value,
             NULL AS match_type, nt.expression_type AS expression_type,
             nt.state AS state, nt.campaign_id AS campaign_id, nt.ad_group_id AS ad_group_id,
             nt.created_at AS created_at, nt.last_synced_at AS last_synced_at,
             'SPONSORED_PRODUCTS' AS advertising_type
      FROM advertising_negative_product_targeting nt
      WHERE nt.marketplace_id = ? AND nt.deleted_at IS NULL`;

    const parts: string[] = [];
    const unionParams: unknown[] = [];
    const entity = (q.entity ?? 'all').toLowerCase();
    if (entity !== 'target') { parts.push(keywordSelect); unionParams.push(q.marketplace_id); }
    if (entity !== 'keyword') { parts.push(targetSelect); unionParams.push(q.marketplace_id); }
    const union = parts.join(' UNION ALL ');

    // Filters run OUTSIDE the union so each one is written once rather than per branch.
    const conds: string[] = [];
    const filterParams: unknown[] = [];
    if (q.level && q.level !== 'all') { conds.push('n.level = ?'); filterParams.push(q.level); }
    if (q.campaign_id) { conds.push('n.campaign_id = ?'); filterParams.push(q.campaign_id); }
    if (q.ad_group_id) { conds.push('n.ad_group_id = ?'); filterParams.push(q.ad_group_id); }
    if (q.match_type) { conds.push('n.match_type = ?'); filterParams.push(q.match_type); }
    if (q.search) { conds.push('n.value LIKE ?'); filterParams.push(`%${q.search}%`); }
    const addedBy = parseAddedBy(q.added_by);
    if (addedBy) {
      const f = addedBySql(addedBy, {
        entityType: `(CASE n.entity WHEN 'keyword' THEN 'negative_keyword' ELSE 'negative_target' END)`,
        amazonId: 'n.amazon_id', isKeyword: `n.entity = 'keyword'`, value: 'n.value',
      }, q.marketplace_id, owned);
      conds.push(f.sql); filterParams.push(...f.params);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM (${union}) n ${where}`,
      [...unionParams, ...filterParams],
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    // Names come from LEFT JOINs so a negative on a campaign we have not synced yet still
    // lists (with a blank name) instead of vanishing from the user's view.
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT n.*, c.campaign_name, ag.ad_group_name
       FROM (${union}) n
       LEFT JOIN all_campaign_list c
         ON c.campaign_id = n.campaign_id AND c.marketplace_id = ?
       LEFT JOIN advertising_campaign_ad_groups ag
         ON ag.ad_group_id = n.ad_group_id AND ag.marketplace_id = ?
       ${where}
       ORDER BY n.created_at DESC, n.value ASC, n.id ASC
       LIMIT ? OFFSET ?`,
      [...unionParams, q.marketplace_id, q.marketplace_id, ...filterParams, limit, offset],
    ).catch((err: Error) => {
      logger.warn(`listNegativeTargeting failed for ${dbName}: ${err.message}`);
      return [[] as RowDataPacket[], null];
    });

    return { rows: rows as RowDataPacket[], total };
  },

  /**
   * How many negatives of each kind match the current filters, ignoring the type filter itself.
   *
   * Shown above the table so "1 of 113 pages, all ASINs" reads as "you have 572 keywords and
   * 553 product targets" rather than as a broken list. Ignoring the entity filter is the
   * point: the counts have to stay visible while the user is filtered down to one type,
   * otherwise they cannot tell the other type exists.
   */
  async countNegativesByEntity(
    dbName: string,
    q: { marketplace_id: string; level?: string; campaign_id?: string; ad_group_id?: string; match_type?: string; search?: string; added_by?: string },
    owned: number[] = [],
  ): Promise<{ keyword: number; target: number }> {
    const pool = getTenantPool(dbName);
    const addedBy = parseAddedBy(q.added_by);

    const conds = (valueCol: string, matchCol: string | null): { sql: string; params: unknown[] } => {
      const parts = ['marketplace_id = ?', 'deleted_at IS NULL'];
      const params: unknown[] = [q.marketplace_id];
      if (addedBy) {
        // Table-qualified: inside the change_events subquery a bare column would be ambiguous.
        const kw = matchCol != null;
        const table = kw ? 'advertising_negative_keywords' : 'advertising_negative_product_targeting';
        const f = addedBySql(addedBy, {
          entityType: kw ? `'negative_keyword'` : `'negative_target'`,
          amazonId: `${table}.${kw ? 'keyword_id' : 'target_id'}`,
          isKeyword: kw ? '1 = 1' : '1 = 0',
          value: kw ? `${table}.keyword_text` : `${table}.expression_value`,
        }, q.marketplace_id, owned);
        parts.push(f.sql); params.push(...f.params);
      }
      if (q.level && q.level !== 'all') { parts.push('level = ?'); params.push(q.level); }
      if (q.campaign_id) { parts.push('campaign_id = ?'); params.push(q.campaign_id); }
      if (q.ad_group_id) { parts.push('ad_group_id = ?'); params.push(q.ad_group_id); }
      if (q.search) { parts.push(`${valueCol} LIKE ?`); params.push(`%${q.search}%`); }
      // A match-type filter can only ever describe keywords; targets have none, so under
      // that filter their count is zero rather than "unfiltered".
      if (q.match_type) {
        if (matchCol) { parts.push(`${matchCol} = ?`); params.push(q.match_type); }
        else parts.push('1 = 0');
      }
      return { sql: parts.join(' AND '), params };
    };

    const kw = conds('keyword_text', 'match_type');
    const tg = conds('COALESCE(resolved_expression_value, expression_value)', null);

    const [[kwRows], [tgRows]] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS c FROM advertising_negative_keywords WHERE ${kw.sql}`, kw.params,
      ).catch(() => [[] as RowDataPacket[]]),
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS c FROM advertising_negative_product_targeting WHERE ${tg.sql}`, tg.params,
      ).catch(() => [[] as RowDataPacket[]]),
    ]);

    return {
      keyword: Number((kwRows as RowDataPacket[])[0]?.['c'] ?? 0),
      target: Number((tgRows as RowDataPacket[])[0]?.['c'] ?? 0),
    };
  },

  /**
   * Resolve the list's namespaced row ids back to what a delete needs: which Amazon
   * resource the row belongs to, and its Amazon id.
   *
   * Scoped to the caller's marketplace and to rows that are not already deleted, so a
   * stale id from a browser tab left open cannot delete something the user is not looking at.
   */
  async getNegativesByIds(
    dbName: string,
    marketplaceId: string,
    ids: string[],
  ): Promise<NegativeDeleteTarget[]> {
    if (!ids.length) return [];
    const pool = getTenantPool(dbName);

    const keywordIds = ids.filter(i => i.startsWith('k-')).map(i => Number(i.slice(2))).filter(Number.isFinite);
    const targetIds = ids.filter(i => i.startsWith('t-')).map(i => Number(i.slice(2))).filter(Number.isFinite);
    const out: NegativeDeleteTarget[] = [];

    if (keywordIds.length) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT id, level, keyword_id, keyword_text, campaign_id, ad_group_id, match_type, profile_id,
                advertising_type
         FROM advertising_negative_keywords
         WHERE marketplace_id = ? AND deleted_at IS NULL AND id IN (${keywordIds.map(() => '?').join(',')})`,
        [marketplaceId, ...keywordIds],
      ).catch(() => [[] as RowDataPacket[], null]);
      for (const r of rows as RowDataPacket[]) {
        out.push({
          id: `k-${r['id']}`, row_id: Number(r['id']), entity: 'keyword',
          level: (String(r['level'] ?? 'AD_GROUP').toUpperCase() === 'CAMPAIGN' ? 'CAMPAIGN' : 'AD_GROUP'),
          amazon_id: String(r['keyword_id'] ?? ''), value: (r['keyword_text'] as string) ?? null,
          campaign_id: (r['campaign_id'] as string) ?? null, ad_group_id: (r['ad_group_id'] as string) ?? null,
          match_type: (r['match_type'] as string) ?? null,
          profile_id: (r['profile_id'] as string) ?? null,
          advertising_type: r['advertising_type'] === 'SPONSORED_BRANDS' ? 'SPONSORED_BRANDS' : 'SPONSORED_PRODUCTS',
        });
      }
    }

    if (targetIds.length) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT id, level, target_id, expression_value, resolved_expression_value, campaign_id, ad_group_id, profile_id
         FROM advertising_negative_product_targeting
         WHERE marketplace_id = ? AND deleted_at IS NULL AND id IN (${targetIds.map(() => '?').join(',')})`,
        [marketplaceId, ...targetIds],
      ).catch(() => [[] as RowDataPacket[], null]);
      for (const r of rows as RowDataPacket[]) {
        out.push({
          id: `t-${r['id']}`, row_id: Number(r['id']), entity: 'target',
          level: (String(r['level'] ?? 'AD_GROUP').toUpperCase() === 'CAMPAIGN' ? 'CAMPAIGN' : 'AD_GROUP'),
          amazon_id: String(r['target_id'] ?? ''),
          value: (r['resolved_expression_value'] as string) ?? (r['expression_value'] as string) ?? null,
          campaign_id: (r['campaign_id'] as string) ?? null, ad_group_id: (r['ad_group_id'] as string) ?? null,
          match_type: null,
          profile_id: (r['profile_id'] as string) ?? null,
          advertising_type: 'SPONSORED_PRODUCTS',
        });
      }
    }

    return out;
  },

  /** Stamp deleted_at on rows Amazon has confirmed removed. */
  async softDeleteNegativesByIds(
    dbName: string,
    entity: NegativeEntity,
    rowIds: number[],
  ): Promise<number> {
    if (!rowIds.length) return 0;
    const pool = getTenantPool(dbName);
    const table = entity === 'keyword'
      ? 'advertising_negative_keywords'
      : 'advertising_negative_product_targeting';
    const now = Math.floor(Date.now() / 1000);
    const [res] = await pool.query(
      `UPDATE ${table} SET deleted_at = ?, updated_at = ?
       WHERE id IN (${rowIds.map(() => '?').join(',')})`,
      [now, now, ...rowIds],
    ).catch((err: Error) => {
      logger.warn(`softDeleteNegativesByIds(${entity}) failed for ${dbName}: ${err.message}`);
      return [null];
    });
    return res ? ((res as ResultSetHeader).affectedRows ?? 0) : 0;
  },

  /**
   * Release the harvest table's "already negated" lock for terms whose negative was deleted.
   *
   * getHarvestedTermsInfo reads adv_applied_rule_logs rows with status='success' to grey out
   * a search term that has already been negated. Without this, deleting a negative would
   * leave that term permanently un-negatable — the user could remove the block but never
   * re-apply it. Flipping status to 'reverted' drops the row out of that check while keeping
   * the audit trail intact.
   */
  async revertNegativeHarvestLogs(
    dbName: string,
    marketplaceId: string,
    terms: Array<{ keyword_text: string; campaign_id: string | null }>,
  ): Promise<void> {
    const real = terms.filter(t => t.keyword_text);
    if (!real.length) return;
    const pool = getTenantPool(dbName);
    for (const t of real) {
      await pool.query(
        `UPDATE adv_applied_rule_logs
         SET status = 'reverted', updated_at = UNIX_TIMESTAMP()*1000
         WHERE marketplace_id = ? AND rule_type = 'search_term' AND status = 'success'
           AND remark = 'manual' AND LOWER(keyword_text) = ?
           ${t.campaign_id ? 'AND campaign_id = ?' : ''}`,
        t.campaign_id
          ? [marketplaceId, t.keyword_text.toLowerCase(), t.campaign_id]
          : [marketplaceId, t.keyword_text.toLowerCase()],
      ).catch(() => null); // audit bookkeeping must never fail the user's delete
    }
  },

  // ── Wave 8: Product Targeting ──────────────────────────────────────────────

  async listProductTargeting(
    dbName: string,
    q: { marketplace_id: string; campaign_id?: string; ad_group_id?: string; start_date?: string; end_date?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const spc = spCols();
    const pool = getTenantPool(dbName);
    const k = kpiSql(spc);
    const conds: string[] = ['marketplace_id = ?'];
    const params: unknown[] = [q.marketplace_id];

    if (q.campaign_id) { conds.push('campaign_id = ?'); params.push(q.campaign_id); }
    if (q.ad_group_id) { conds.push('ad_group_id = ?'); params.push(q.ad_group_id); }
    if (q.start_date && q.end_date) {
      conds.push('report_date BETWEEN ? AND ?');
      params.push(q.start_date, q.end_date);
    }

    const where = `WHERE ${conds.join(' AND ')} AND match_type IN ('TARGETING_EXPRESSION','TARGETING_EXPRESSION_PREDEFINED')`;

    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(DISTINCT targeting) AS total FROM sp_targeting_report ${where}`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT targeting, match_type, ad_keyword_status, campaign_id, campaign_name, ad_group_id,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales,
              IFNULL(SUM(${spc.orders}),0) AS orders,
              ${k.cpc()} AS CPC,
              ${k.acos()} AS ACoS
       FROM sp_targeting_report ${where}
       GROUP BY targeting ORDER BY SUM(cost) DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);

    return { rows: rows as RowDataPacket[], total };
  },

  async listProductSearchTerms(
    dbName: string,
    q: { marketplace_id: string; campaign_id?: string; asin?: string; start_date?: string; end_date?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const spc = spCols();
    const pool = getTenantPool(dbName);
    const conds: string[] = ['marketplace_id = ?'];
    const params: unknown[] = [q.marketplace_id];

    if (q.campaign_id) { conds.push('campaign_id = ?'); params.push(q.campaign_id); }
    if (q.asin)        { conds.push('asin LIKE ?');     params.push(`%${q.asin}%`); }
    if (q.start_date && q.end_date) {
      conds.push('report_date BETWEEN ? AND ?');
      params.push(q.start_date, q.end_date);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM sp_search_term_report ${where}`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT asin, search_term, keyword, match_type, campaign_id, campaign_name,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales,
              IFNULL(SUM(${spc.orders}),0) AS orders
       FROM sp_search_term_report ${where}
       GROUP BY asin, search_term ORDER BY SUM(cost) DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);

    return { rows: rows as RowDataPacket[], total };
  },

  // ── Wave 8: Product Analytics ──────────────────────────────────────────────

  async listProductList(
    dbName: string,
    q: { marketplace_id: string; asin?: string; sku?: string; state?: string; start_date?: string; end_date?: string; order_column?: string; order_value?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const spc = spCols();
    const pool = getTenantPool(dbName);
    const k = kpiSql({ alias: 'sp', sales: spc.sales, orders: spc.orders });
    const SAFE_COLS = new Set(['spend', 'ads_sales', 'ads_unit_sold', 'clicks', 'impressions', 'ACoS', 'CPC', 'CTR', 'units_sold', 'organic_sales', 'TACoS']);
    const conds: string[] = ['sp.marketplace_id = ?'];
    const params: unknown[] = [q.marketplace_id];

    if (q.asin)  { conds.push('sp.advertised_asin LIKE ?'); params.push(`%${q.asin}%`); }
    if (q.sku)   { conds.push('sp.advertised_sku LIKE ?');  params.push(`%${q.sku}%`); }
    if (q.state) { conds.push('sp.campaign_status = ?');    params.push(q.state); }
    if (q.start_date && q.end_date) {
      conds.push('sp.report_date BETWEEN ? AND ?');
      params.push(q.start_date, q.end_date);
    }

    const where = `WHERE ${conds.join(' AND ')}`;
    const col = q.order_column && SAFE_COLS.has(q.order_column) ? q.order_column : 'spend';
    const dir = q.order_value === 'SORT_ASC' ? 'ASC' : 'DESC';

    const ordWhereParts: string[] = [`marketplace_id = ?`, `item_status != 'Cancelled'`];
    const ordParams: unknown[] = [q.marketplace_id];
    if (q.start_date && q.end_date) {
      ordWhereParts.push('DATE(purchase_date) BETWEEN ? AND ?');
      ordParams.push(q.start_date, q.end_date);
    }
    const ordWhere = ordWhereParts.join(' AND ');

    // Only asked for a page past the end, where no row carries the window total.
    const countAll = async (): Promise<number> => {
      const [countRows] = await pool.query<RowDataPacket[]>(
        `SELECT COUNT(DISTINCT sp.advertised_asin) AS total
         FROM sp_advertised_product_report sp ${where}`, params,
      ).catch(listQueryFailed('listProductList count', dbName));
      return Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);
    };

    // Three steps, so the costly work touches only what it must:
    //  1. `a`: the window's report rows per ASIN, the order totals joined per ASIN, and the
    //     number of ASINs as a window column (what COUNT(DISTINCT advertised_asin) counts).
    //  2. `pg`: one page of it, ties broken by ASIN, with the ASIN's first report row in the
    //     window (lowest id) for the SKU, status and marketplace shown beside it.
    //  3. Product details and campaign names for that page only: index lookups per ASIN,
    //     instead of aggregating the whole catalogue on every request, and instead of a
    //     GROUP_CONCAT(DISTINCT) in step 1, which makes MySQL sort every report row of the
    //     window to group them (0.45 s of 0.7 s on account 192). The names read the same
    //     rows step 1 grouped: the same filters, and `<=>` so a NULL ASIN keeps its names.
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT pg.asin1, pg.seller_sku, pg.status,
              p.item_name, p.image_url, p.brand_name, p.price, p.parent_asin, p.fulfillment_channel,
              COALESCE(NULLIF(p.stock_quantity, 0), p.quantity, 0) AS stock_quantity, p.sales_rank, pg.marketplace_id,
              pg.impressions, pg.clicks, pg.spend, pg.ads_sales, pg.ads_unit_sold, pg.CPC, pg.CTR, pg.ACoS,
              pg.units_sold, pg.organic_sales, pg.TACoS, cn.campaign_names_raw, pg.total_rows
       FROM (
         SELECT a.*, f.advertised_sku AS seller_sku, f.campaign_status AS status, f.marketplace_id
         FROM (
           SELECT ${reportWindowHint('sp')} sp.advertised_asin AS asin1, MIN(sp.id) AS first_id,
                  IFNULL(SUM(sp.impressions),0) AS impressions,
                  IFNULL(SUM(sp.clicks),0) AS clicks,
                  ROUND(IFNULL(SUM(sp.cost),0),2) AS spend,
                  ROUND(IFNULL(SUM(sp.${spc.sales}),0),2) AS ads_sales,
                  IFNULL(SUM(sp.${spc.orders}),0) AS ads_unit_sold,
                  ${k.cpc()} AS CPC,
                  ${k.ctr()} AS CTR,
                  ${k.acos()} AS ACoS,
                  IFNULL(ord.total_units_sold, 0) AS units_sold,
                  ROUND(GREATEST(IFNULL(ord.total_ordered_sales, 0) - IFNULL(SUM(sp.${spc.sales}), 0), 0), 2) AS organic_sales,
                  ${ratioSql('SUM(sp.cost)', 'ord.total_ordered_sales', { scale: 100 })} AS TACoS,
                  COUNT(sp.advertised_asin) OVER () AS total_rows
           FROM sp_advertised_product_report sp
           LEFT JOIN (
             -- Cancellations dropped and duplicate order lines collapsed before
             -- anything is summed, for the same reasons getOrderSales does it: Amazon
             -- reports ordered product sales net of cancellations, and this table has
             -- no unique key on (amazon_order_id, sku), so a re-fetch can leave two
             -- rows for one line. Both errors inflate total_ordered_sales, and since
             -- organic_sales is total minus ad sales, they inflate organic by exactly
             -- the same amount while ads_sales stays correct, which is precisely the
             -- shape of "ads match Amazon but organic does not".
             SELECT asin,
                    SUM(quantity) AS total_units_sold,
                    ROUND(SUM(item_price), 2) AS total_ordered_sales
             FROM (
               SELECT asin, amazon_order_id, sku,
                      MAX(quantity) AS quantity, MAX(item_price) AS item_price
               FROM order_report_data
               WHERE ${ordWhere}
                 AND COALESCE(order_status, '') NOT LIKE 'Cancel%'
                 AND COALESCE(item_status, '')  NOT LIKE 'Cancel%'
               GROUP BY asin, amazon_order_id, sku
             ) _ord_lines
             GROUP BY asin
           ) ord ON ord.asin = sp.advertised_asin
           ${where}
           GROUP BY sp.advertised_asin
         ) a
         JOIN sp_advertised_product_report f ON f.id = a.first_id
         ORDER BY a.${col} ${dir}, a.asin1 LIMIT ? OFFSET ?
       ) pg
       LEFT JOIN LATERAL (
         SELECT MAX(item_name) AS item_name, MAX(image_url) AS image_url,
                MAX(brand_name) AS brand_name, MAX(price) AS price,
                MAX(stock_quantity) AS stock_quantity, MAX(quantity) AS quantity,
                MAX(sales_rank) AS sales_rank, MAX(marketplace) AS marketplace,
                MAX(NULLIF(parent_asin, '')) AS parent_asin,
                MAX(NULLIF(fulfillment_channel, '')) AS fulfillment_channel
         FROM product_report_data
         WHERE marketplace_id = ? AND asin1 = pg.asin1
       ) p ON TRUE
       LEFT JOIN LATERAL (
         SELECT GROUP_CONCAT(DISTINCT sp.campaign_name ORDER BY sp.campaign_name SEPARATOR '|||') AS campaign_names_raw
         FROM sp_advertised_product_report sp
         ${where} AND sp.advertised_asin <=> pg.asin1
       ) cn ON TRUE
       ORDER BY pg.${col} ${dir}, pg.asin1`,
      [...ordParams, ...params, limit, offset, q.marketplace_id, ...params],
    ).catch(listQueryFailed('listProductList', dbName));

    return withWindowTotal(rows as RowDataPacket[], offset, countAll);
  },

  async listProductAds(
    dbName: string,
    q: { marketplace_id: string; profile_id?: string; campaign_id?: string; asin?: string; search?: string; ad_group_name?: string; campaign_name?: string; campaign_status?: string; campaign_type?: string; is_advertised?: string; metric_filter?: Array<{ attribute?: string; operator?: string; value?: string | number }>; start_date?: string; end_date?: string; order_column?: string; order_value?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const spc = spCols();
    const pool = getTenantPool(dbName);
    const k = kpiSql(spc);
    const SAFE_COLS = new Set(['spend', 'sales14d', 'clicks', 'impressions', 'ACoS', 'CPC', 'CPM', 'CTR', 'RoAS', 'RoAS_per', 'SPC', 'SPM', 'orders', 'price', 'item_name', 'ad_group_name', 'campaign_name']);
    const conds: string[] = ['marketplace_id = ?'];
    const params: unknown[] = [q.marketplace_id];

    if (q.profile_id)     { conds.push('profile_id = ?');         params.push(q.profile_id); }
    if (q.campaign_id)    { conds.push('campaign_id = ?');        params.push(q.campaign_id); }
    if (q.asin)           { conds.push('advertised_asin LIKE ?'); params.push(`%${q.asin}%`); }
    if (q.ad_group_name)  { conds.push('ad_group_name LIKE ?');   params.push(`%${q.ad_group_name}%`); }
    if (q.campaign_name)  { conds.push('campaign_name LIKE ?');   params.push(`%${q.campaign_name}%`); }
    if (q.campaign_status){ conds.push('campaign_status = ?');    params.push(q.campaign_status); }
    if (q.search) {
      // Product Name / ASIN / SKU — item_name lives on the joined product table `p`.
      conds.push('(advertised_asin LIKE ? OR advertised_sku LIKE ? OR p.item_name LIKE ?)');
      const like = `%${q.search}%`;
      params.push(like, like, like);
    }
    // This report holds Sponsored Products only; any other campaign type has no rows here.
    if (q.campaign_type && q.campaign_type !== 'SPONSORED_PRODUCTS') { conds.push('1 = 0'); }
    // "Non Advertised" products never appear in the advertised-product report.
    if (q.is_advertised && q.is_advertised !== 'Advertised') { conds.push('campaign_name IS NULL'); }
    if (q.start_date && q.end_date) {
      conds.push('report_date BETWEEN ? AND ?');
      params.push(q.start_date, q.end_date);
    }

    const where = `WHERE ${conds.join(' AND ')}`;
    const col = q.order_column && SAFE_COLS.has(q.order_column) ? q.order_column : 'spend';
    const dir = q.order_value === 'SORT_ASC' ? 'ASC' : 'DESC';

    // Metric filter → HAVING on the aggregated columns. Attribute must be a known key and
    // operator/value are whitelisted/coerced so nothing user-supplied reaches SQL verbatim.
    const METRIC_EXPR: Record<string, string> = {
      clicks:       'SUM(clicks)',
      impressions:  'SUM(impressions)',
      spend:        'SUM(cost)',
      sales:        `SUM(${spc.sales})`,
      sales14d:     `SUM(${spc.sales})`,
      unit_ordered: `SUM(${spc.orders})`,
      // Bare ratios: the loop below adds the ROUND(IFNULL(...,0),2) every entry gets.
      ACoS:         k.acos(BARE),
      total_acos:   k.acos(BARE),
      RoAS:         k.roas(BARE),
      RoAS_per:     k.roasPercent(BARE),
      CPC:          k.cpc(BARE),
      CPM:          k.cpm(BARE),
      CTR:          k.ctr(BARE),
      SPC:          k.spc(BARE),
      SPM:          k.spm(BARE),
      CVR:          k.cvr(BARE),
    };
    const ALLOWED_OPS = new Set(['>=', '<=', '>', '<', '=', '==']);
    const havingParts: string[] = [];
    for (const m of q.metric_filter ?? []) {
      const expr = m.attribute ? METRIC_EXPR[m.attribute] : undefined;
      const op = m.operator === '==' ? '=' : m.operator;
      const val = Number(m.value);
      if (expr && m.operator && ALLOWED_OPS.has(m.operator) && Number.isFinite(val)) {
        havingParts.push(`ROUND(IFNULL(${expr},0),2) ${op} ${val}`);
      }
    }
    const having = havingParts.length ? `HAVING ${havingParts.join(' AND ')}` : '';

    // Product metadata per ASIN. Aggregate per ASIN (matching the /product-list query)
    // rather than taking the newest (MAX(id)) row: each merchant-listings ingestion inserts
    // a fresh, image-less row, so the newest row's image_url is often blank —
    // MAX(NULLIF(image_url,'')) keeps the best non-empty image that exists on ANY row for
    // the ASIN. The leading `?` of productByAsin binds its marketplace_id.
    const productCols = `MAX(item_name) AS item_name,
                MAX(NULLIF(image_url, '')) AS image_url,
                MAX(price) AS price,
                MAX(NULLIF(parent_asin, '')) AS parent_asin`;
    const productByAsin = `(
         SELECT asin1,
                ${productCols}
         FROM product_report_data
         WHERE marketplace_id = ?
         GROUP BY asin1
       )`;

    // Only a search reads `p.item_name` per report row; every other filter leaves the
    // product catalogue out of the scan (one row per ASIN can't change the ads).
    const searchJoin = q.search ? `LEFT JOIN ${productByAsin} p ON p.asin1 = advertised_asin` : '';
    const scanParams = q.search ? [q.marketplace_id, ...params] : [...params];

    // Only asked for a page past the end, where no row carries the window total.
    // A HAVING clause filters grouped rows, so the total must count groups that survive it
    // (wrap the grouped query); without it a plain COUNT(DISTINCT ad_id) is enough.
    const countAll = async (): Promise<number> => {
      const countSql = having
        ? `SELECT COUNT(*) AS total FROM (
             SELECT ad_id FROM sp_advertised_product_report ${searchJoin} ${where}
             GROUP BY ad_id ${having}
           ) t`
        : `SELECT COUNT(DISTINCT ad_id) AS total FROM sp_advertised_product_report ${searchJoin} ${where}`;
      const [countRows] = await pool.query<RowDataPacket[]>(
        countSql, scanParams,
      ).catch(listQueryFailed('listProductAds count', dbName));
      return Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);
    };

    // Sorting by price or name needs every ad's product before the page is cut; any
    // other sort cuts the page first and looks the products up for that page only.
    const sortsByProduct = col === 'price' || col === 'item_name';
    const sortExpr = sortsByProduct ? `ps.${col}`
      : col === 'campaign_name' || col === 'ad_group_name' ? `f.${col}`
      : `a.${col}`;

    // Three steps, as in listProductList:
    //  1. `a`: the window's report rows per ad, HAVING applied, and the number of ads as a
    //     window column: COUNT(*) once HAVING applies, else the non-NULL ad ids, exactly what
    //     the count query (countAll) returns.
    //  2. `pg`: one page of it, ties broken by ad id, with the ad's first report row in the
    //     window (lowest id) for its names, ids and campaign state.
    //  3. Product details and ad group state for that page only. The ad group state stays a
    //     scalar subquery, never a JOIN: advertising_campaign_ad_groups may hold two rows for
    //     one ad group. A product ad whose ad group is paused is not running, however ENABLED
    //     the ad itself is, so the UI needs all three levels to state that honestly.
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT pg.ad_id, pg.asin, pg.sku, pg.campaign_status,
              (SELECT ag.ad_group_state FROM advertising_campaign_ad_groups ag
                WHERE ag.ad_group_id = pg.ad_group_id LIMIT 1) AS ad_group_state,
              'SPONSORED_PRODUCTS' AS campaign_type,
              pg.campaign_id, pg.campaign_name, pg.ad_group_id, pg.ad_group_name, pg.marketplace,
              p.item_name, p.image_url, p.price, p.parent_asin,
              pg.impressions, pg.clicks, pg.spend, pg.sales14d, pg.orders,
              pg.ACoS, pg.CPC, pg.CPM, pg.CTR, pg.RoAS, pg.RoAS_per, pg.SPC, pg.SPM,
              pg.total_rows
       FROM (
         SELECT a.*, ${sortExpr} AS sort_value,
                f.advertised_asin AS asin, f.advertised_sku AS sku, f.campaign_status,
                f.campaign_id, f.campaign_name, f.ad_group_id, f.ad_group_name, f.marketplace
         FROM (
           SELECT ${reportWindowHint('sp_advertised_product_report')} ad_id, MIN(id) AS first_id,
                  IFNULL(SUM(impressions),0) AS impressions,
                  IFNULL(SUM(clicks),0) AS clicks,
                  ROUND(IFNULL(SUM(cost),0),2) AS spend,
                  ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales14d,
                  IFNULL(SUM(${spc.orders}),0) AS orders,
                  ${k.acos()} AS ACoS,
                  ${k.cpc()} AS CPC,
                  ${k.cpm()} AS CPM,
                  ${k.ctr()} AS CTR,
                  ${k.roas()} AS RoAS,
                  ${k.roasPercent()} AS RoAS_per,
                  ${k.spc()} AS SPC,
                  ${k.spm()} AS SPM,
                  ${having ? 'COUNT(*)' : 'COUNT(ad_id)'} OVER () AS total_rows
           FROM sp_advertised_product_report
           ${searchJoin}
           ${where}
           GROUP BY ad_id ${having}
         ) a
         JOIN sp_advertised_product_report f ON f.id = a.first_id
         ${sortsByProduct ? `LEFT JOIN ${productByAsin} ps ON ps.asin1 = f.advertised_asin` : ''}
         ORDER BY sort_value ${dir}, a.ad_id LIMIT ? OFFSET ?
       ) pg
       LEFT JOIN LATERAL (
         SELECT ${productCols}
         FROM product_report_data
         WHERE marketplace_id = ? AND asin1 = pg.asin
       ) p ON TRUE
       ORDER BY pg.sort_value ${dir}, pg.ad_id`,
      [...scanParams, ...(sortsByProduct ? [q.marketplace_id] : []), limit, offset, q.marketplace_id],
    ).catch(listQueryFailed('listProductAds', dbName));

    return withWindowTotal(rows as RowDataPacket[], offset, countAll);
  },

  // ── Per-product ad state (advertising_product_ads) ─────────────────────────
  //
  // Deliberately kept OUT of the listProductAds query above. That query SUMs report
  // metrics grouped by ad_id, so LEFT JOINing a table that can hold more than one row
  // per ad id — the legacy PHP app wrote here and may have left duplicates — would
  // silently multiply spend, clicks and sales on the rows it matched. Reading the
  // states in a separate keyed lookup keeps the metrics query exactly as it was.

  /**
   * Current local state for each of the given ad ids, plus when it was last written.
   *
   * `updated_at` comes back with the state because the caller uses it to decide whether
   * to re-check Amazon: a row nobody has refreshed in hours is worth revalidating, a
   * fresh one is not.
   */
  async getProductAdStates(
    dbName: string,
    marketplaceId: string,
    adIds: string[],
  ): Promise<Map<string, { state: string | null; updated_at: number }>> {
    const out = new Map<string, { state: string | null; updated_at: number }>();
    const ids = [...new Set(adIds.map(id => String(id ?? '').trim()).filter(Boolean))];
    if (!ids.length) return out;

    const pool = getTenantPool(dbName);
    const placeholders = ids.map(() => '?').join(',');
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT product_ad_id, product_ads_state, updated_at
         FROM advertising_product_ads
        WHERE marketplace_id = ? AND product_ad_id IN (${placeholders})
        ORDER BY id ASC`,
      [marketplaceId, ...ids],
    ).catch(() => [[] as RowDataPacket[], null]);

    // Highest id wins — with duplicates possible, the most recently inserted row is
    // the one the app itself wrote.
    for (const r of rows as RowDataPacket[]) {
      out.set(String(r['product_ad_id']), {
        state: (r['product_ads_state'] as string | null) || null,
        updated_at: Number(r['updated_at'] ?? 0),
      });
    }
    return out;
  },

  /**
   * Every product ad carrying this ASIN in one marketplace, with the ad group and
   * campaign it sits in.
   *
   * Amazon has no "SKU" entity — a SKU being advertised is N independent product ads,
   * one per ad group it was added to. This is what turns "pause this SKU" into the set
   * of ad ids that actually has to be sent. The advertised-product report is the source
   * because it is the same set the list renders, so the count shown in the confirmation
   * matches what the user can see.
   *
   * Deliberately NOT date-filtered: "all ads for this SKU" has to mean all of them, not
   * only the ones that happened to serve in the last 30 days.
   */
  async listProductAdsByAsin(
    dbName: string,
    marketplaceId: string,
    asin: string,
  ): Promise<Array<{ ad_id: string; asin: string; sku: string | null; campaign_id: string | null; ad_group_id: string | null }>> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ad_id,
              MAX(advertised_asin) AS asin,
              MAX(advertised_sku)  AS sku,
              MAX(campaign_id)     AS campaign_id,
              MAX(ad_group_id)     AS ad_group_id
         FROM sp_advertised_product_report
        WHERE marketplace_id = ? AND advertised_asin = ?
        GROUP BY ad_id`,
      [marketplaceId, asin],
    ).catch(() => [[] as RowDataPacket[], null]);

    return (rows as RowDataPacket[]).map(r => ({
      ad_id:        String(r['ad_id']),
      asin:         String(r['asin'] ?? ''),
      sku:          (r['sku'] as string | null) ?? null,
      campaign_id:  (r['campaign_id'] as string | null) ?? null,
      ad_group_id:  (r['ad_group_id'] as string | null) ?? null,
    }));
  },

  /**
   * Local state plus what last set it, for a set of ad ids.
   *
   * `state_source` is the part that matters to a SKU-level enable: an ad whose last
   * change was 'manual' was switched off deliberately and must stay off.
   */
  async getProductAdStateSources(
    dbName: string,
    marketplaceId: string,
    adIds: string[],
  ): Promise<Map<string, { state: string | null; source: string | null }>> {
    const out = new Map<string, { state: string | null; source: string | null }>();
    const ids = [...new Set(adIds.map(id => String(id ?? '').trim()).filter(Boolean))];
    if (!ids.length) return out;

    const pool = getTenantPool(dbName);
    const placeholders = ids.map(() => '?').join(',');
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT product_ad_id, product_ads_state, state_source
         FROM advertising_product_ads
        WHERE marketplace_id = ? AND product_ad_id IN (${placeholders})
        ORDER BY id ASC`,
      [marketplaceId, ...ids],
    ).catch(() => [[] as RowDataPacket[], null]);

    for (const r of rows as RowDataPacket[]) {
      out.set(String(r['product_ad_id']), {
        state:  (r['product_ads_state'] as string | null) || null,
        source: (r['state_source'] as string | null) || null,
      });
    }
    return out;
  },

  /** Creates rows for ad ids that have no local row yet. Caller must know they are absent. */
  async insertProductAdStates(dbName: string, entries: ProductAdStateEntry[]): Promise<void> {
    if (!entries.length) return;
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    const values = entries.map(e => [
      e.advertising_type ?? 'SPONSORED_PRODUCTS',
      e.campaign_id ?? null,
      e.ad_group_id ?? null,
      e.product_ad_id,
      e.state,
      e.sku ?? null,
      e.asin ?? null,
      e.marketplace_id,
      e.state_source ?? null,
      now,
      now,
    ]);
    await pool.query(
      `INSERT INTO advertising_product_ads
         (advertising_type, campaign_id, ad_group_id, product_ad_id, product_ads_state,
          sku, asin, marketplace_id, state_source, created_at, updated_at)
       VALUES ?`,
      [values],
    ).catch((err: unknown) => {
      // A state we failed to cache is a "—" in the UI, never a failed page.
      logger.warn(`insertProductAdStates(${dbName}): ${(err as Error).message}`);
      return null;
    });
  },

  /**
   * Writes the state onto every local row for this ad id.
   *
   * Every row on purpose: if legacy duplicates exist they all converge on the value
   * Amazon just confirmed, instead of leaving a stale one behind for the next reader
   * to pick up. Identity columns are only filled in where they are still empty, so a
   * caller that does not know the campaign/ad group cannot blank out what we have.
   */
  async updateProductAdState(dbName: string, entry: ProductAdStateEntry): Promise<number> {
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE advertising_product_ads
          SET product_ads_state = ?,
              updated_at        = ?,
              -- Only a deliberate action stamps the source. A hydration passes null and
              -- leaves whatever set the state last in place, so re-reading Amazon never
              -- erases the record of who paused an ad.
              state_source      = COALESCE(?, state_source),
              campaign_id       = COALESCE(NULLIF(campaign_id, ''), ?),
              ad_group_id       = COALESCE(NULLIF(ad_group_id, ''), ?),
              asin              = COALESCE(NULLIF(asin, ''), ?),
              sku               = COALESCE(NULLIF(sku, ''), ?)
        WHERE marketplace_id = ? AND product_ad_id = ?`,
      [
        entry.state, now, entry.state_source ?? null,
        entry.campaign_id ?? null, entry.ad_group_id ?? null,
        entry.asin ?? null, entry.sku ?? null,
        entry.marketplace_id, entry.product_ad_id,
      ],
    );
    return res.affectedRows;
  },

  // ── Wave 8: Placement Report ───────────────────────────────────────────────

  async listPlacementReport(
    dbName: string,
    q: { marketplace_id: string; profile_id?: string; campaign_id?: string; campaign_state?: string; advertising_type?: string; search?: string; start_date?: string; end_date?: string; order_column?: string; order_value?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number; sumData: RowDataPacket | null; byPlacement: RowDataPacket[] }> {
    const spc = spCols();
    const pool = getTenantPool(dbName);
    const k = kpiSql(spc);
    const ORDER_EXPR: Record<string, string> = {
      spend:                  'SUM(cost)',
      impressions:            'SUM(impressions)',
      clicks:                 'SUM(clicks)',
      sales14d:               `SUM(${spc.sales})`,
      // Sort keys: bare ratios, so a row with no sales sorts as NULL, not 0.
      ACoS:                   k.acos(BARE),
      RoAS:                   k.roas(BARE),
      CPC:                    k.cpc(BARE),
      CTR:                    k.ctr(BARE),
      placement_classification: 'placement_classification',
      campaign_name:          'MAX(campaign_name)',
    };
    const conds: string[] = ['marketplace_id = ?'];
    const params: unknown[] = [q.marketplace_id];

    if (q.profile_id)      { conds.push('profile_id = ?');                  params.push(q.profile_id); }
    if (q.campaign_id)     { conds.push('campaign_id = ?');                 params.push(q.campaign_id); }
    if (q.campaign_state)  { conds.push('campaign_status = ?');             params.push(q.campaign_state); }
    if (q.search)          { conds.push('placement_classification LIKE ?'); params.push(`%${q.search}%`); }
    if (q.start_date && q.end_date) {
      conds.push('report_date BETWEEN ? AND ?');
      params.push(q.start_date, q.end_date);
    }

    const where = `WHERE ${conds.join(' AND ')}`;
    const orderExpr = (q.order_column && ORDER_EXPR[q.order_column]) ? ORDER_EXPR[q.order_column] : ORDER_EXPR['spend'];
    const dir = q.order_value === 'SORT_ASC' ? 'ASC' : 'DESC';

    // The list is one row per (campaign, placement), so that is what the count counts. Counting
    // the raw table counted one row per report DAY — a 30-day range showed "Total 1597" for a few
    // dozen placements and the pager offered pages that came back empty.
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM (
         SELECT 1 FROM sp_campaign_placement_report ${where}
         GROUP BY campaign_id, placement_classification
       ) g`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    // The ratio columns of the per-row list; the summary row adds CVR.
    const placementKpis = `
              ${k.cpc()} AS CPC,
              ${k.ctr()} AS CTR,
              ${k.cpm()} AS CPM,
              ${k.spm()} AS SPM,
              ${k.spc()} AS SPC,
              ${k.acos()} AS ACoS,
              ${k.roas()} AS RoAS,
              ${k.roasPercent()} AS RoAS_per`;

    // Totals for the summary row, over the whole filtered range (not just this page). Ratios are
    // computed from the summed numerators/denominators — averaging the per-row ratios would
    // weight a 1-click placement the same as a 1,000-click one. The sales/orders columns here
    // MUST stay the same ones the per-row query below reads, or the Total row won't add up.
    const [sumRows] = await pool.query<RowDataPacket[]>(
      `SELECT IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales14d,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales,
              ROUND(IFNULL(SUM(${spc.orders}),0),0) AS orders,${placementKpis},
              ${k.cvr()} AS CVR
       FROM sp_campaign_placement_report ${where}`,
      params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const sumData = (sumRows as RowDataPacket[])[0] ?? null;

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, MAX(campaign_name) AS campaign_name,
              MAX(campaign_status) AS campaign_status, placement_classification,
              -- column not present in live sp_campaign_placement_report tables (schema
              -- drift); referencing it threw ER_BAD_FIELD_ERROR which the .catch below
              -- swallowed, leaving the page blank. No data source for it (advertising_campaigns
              -- is empty), so return NULL until ingestion populates targeting type.
              NULL AS campaign_targeting_type,
              'SPONSORED_PRODUCTS' AS campaign_type,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales14d,
              ROUND(IFNULL(SUM(${spc.orders}),0),0) AS orders,${placementKpis}
       FROM sp_campaign_placement_report
       ${where}
       GROUP BY campaign_id, placement_classification
       ORDER BY ${orderExpr} ${dir} LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);

    // The same filtered period per placement: Top of search, Rest of search ("Other"), Product
    // pages ("Detail Page") and Off Amazon (creator / off-Amazon inventory, where placement
    // adjustments do not apply), so off-Amazon spend shows next to the others.
    const [placementRows] = await pool.query<RowDataPacket[]>(
      `SELECT placement_classification,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(${spc.sales}),0),2) AS sales,
              ROUND(IFNULL(SUM(${spc.orders}),0),0) AS orders,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(impressions),0) AS impressions
         FROM sp_campaign_placement_report ${where}
        GROUP BY placement_classification`,
      params,
    ).catch(() => [[] as RowDataPacket[], null]);

    return { rows: rows as RowDataPacket[], total, sumData, byPlacement: placementRows as RowDataPacket[] };
  },

  // ── Wave 8: Day-Parting ─────────────────────────────────────────────────────

  async listDayparting(
    dbName: string,
    q: { marketplace_id: string; campaign_id?: string; status?: string },
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id) { conds.push('marketplace_id = ?'); params.push(q.marketplace_id); }
    if (q.status !== undefined && q.status !== null) { conds.push('status = ?'); params.push(q.status); }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

    const [rows] = await pool.query<RowDataPacket[]>(
      // SELECT * so `source` / `autopilot_plan_id` come through on tenants that have them
      // without failing (and emptying the list) on one the backfill has not reached yet.
      `SELECT * FROM day_parting_data ${where} ORDER BY id DESC`,
      params,
    ).catch(() => [[] as RowDataPacket[], null]);

    const result: RowDataPacket[] = [];
    for (const row of rows as RowDataPacket[]) {
      const [campaigns] = await pool.query<RowDataPacket[]>(
        `SELECT id, campaign_id, campaign_name, ad_group_id, keyword_type, keyword, marketplace_id
         FROM day_parting_campaign WHERE day_parting_id = ?`,
        [row['id']],
      ).catch(() => [[] as RowDataPacket[], null]);
      result.push({ ...row, campaign_list: campaigns as RowDataPacket[] } as RowDataPacket);
    }

    return result;
  },

  async getDaypartingById(dbName: string, id: number): Promise<RowDataPacket | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM day_parting_data WHERE id = ?`,
      [id],
    ).catch(() => [[] as RowDataPacket[], null]);
    return (rows as RowDataPacket[])[0] ?? null;
  },

  async createDayparting(
    dbName: string,
    data: {
      name: string; campaign_type: string; marketplace_id: string;
      days_data: string; timing_data: string;
      campaign_list: Array<{ campaign_id: string; campaign_name?: string; marketplace_id?: string; ad_group?: unknown[]; keyword_type?: unknown[]; keyword?: unknown[] }>;
      dayparting_configuration: Array<{ day_name: string; time_value: string; cell_value: number }>;
      // Autopilot-owned schedules only.
      source?: 'manual' | 'autopilot';
      autopilot_plan_id?: number | null;
      bid_ceiling?: number | null;
      bid_floor?: number | null;
    },
  ): Promise<number> {
    const pool = getTenantPool(dbName);
    const now = Date.now();

    // The autopilot columns are named only for autopilot rows, so a manual save never depends
    // on the startup backfill having reached this tenant yet.
    const isAutopilot = data.source === 'autopilot';
    const [result] = await pool.query<ResultSetHeader>(
      isAutopilot
        ? `INSERT INTO day_parting_data (name, campaign_type, marketplace_id, days_data, timing_data, created_at, updated_at, status, source, autopilot_plan_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'autopilot', ?)`
        : `INSERT INTO day_parting_data (name, campaign_type, marketplace_id, days_data, timing_data, created_at, updated_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
      isAutopilot
        ? [data.name, data.campaign_type, data.marketplace_id, data.days_data, data.timing_data, now, now, data.autopilot_plan_id ?? null]
        : [data.name, data.campaign_type, data.marketplace_id, data.days_data, data.timing_data, now, now],
    );
    const dayPartingId = result.insertId;

    for (const c of data.campaign_list) {
      await pool.query(
        `INSERT INTO day_parting_campaign (day_parting_id, campaign_id, campaign_name, campaign_type, ad_group_id, keyword_type, keyword, marketplace_id, created_at, updated_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        [dayPartingId, c.campaign_id, c.campaign_name ?? null, data.campaign_type,
         JSON.stringify(c.ad_group ?? []), JSON.stringify(c.keyword_type ?? []), JSON.stringify(c.keyword ?? []),
         c.marketplace_id ?? data.marketplace_id, now, now],
      ).catch(() => null);
    }

    for (const cfg of data.dayparting_configuration) {
      await pool.query(
        `INSERT INTO day_parting_configuration (day_parting_id, day_name, time_value, cell_value, marketplace_id, created_at, updated_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
        [dayPartingId, cfg.day_name, cfg.time_value, cfg.cell_value, data.marketplace_id, now, now],
      ).catch(() => null);
    }

    // Bridge: write to adv_day_parting so the execution worker picks it up.
    // A new schedule is created with day_parting_data.status = 0 (off), so the bridge must be
    // PAUSED to match — hardcoding 'ACTIVE' here meant every schedule started executing the
    // moment it was saved, regardless of the toggle the user saw.
    await syncAdvDaypartingRows(pool, {
      campaigns: data.campaign_list,
      defaultMarketplaceId: data.marketplace_id,
      config: data.dayparting_configuration,
      active: false,
      bidCeiling: data.bid_ceiling ?? null,
      bidFloor: data.bid_floor ?? null,
    });

    return dayPartingId;
  },

  async updateDayparting(
    dbName: string,
    id: number,
    data: {
      name?: string; campaign_type?: string; marketplace_id?: string;
      days_data?: string; timing_data?: string; status?: number | string;
      campaign_list?: Array<{ campaign_id: string; campaign_name?: string; marketplace_id?: string; ad_group?: unknown[]; keyword_type?: unknown[]; keyword?: unknown[] }>;
      dayparting_configuration?: Array<{ day_name: string; time_value: string; cell_value: number }>;
    },
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    const now = Date.now();
    const sets: string[] = ['updated_at = ?'];
    const params: unknown[] = [now];

    if (data.name !== undefined)         { sets.push('name = ?');          params.push(data.name); }
    if (data.campaign_type !== undefined) { sets.push('campaign_type = ?'); params.push(data.campaign_type); }
    if (data.days_data !== undefined)    { sets.push('days_data = ?');     params.push(data.days_data); }
    if (data.timing_data !== undefined)  { sets.push('timing_data = ?');   params.push(data.timing_data); }
    if (data.status !== undefined)       { sets.push('status = ?');        params.push(isActiveStatus(data.status) ? 1 : 0); }

    await pool.query(
      `UPDATE day_parting_data SET ${sets.join(', ')} WHERE id = ?`,
      [...params, id],
    ).catch(() => null);

    // The Status switch on the Day-Parting screen lands here, not on /toggle: it sends a
    // status-only PUT. Propagate to the bridge or the switch controls nothing that runs.
    if (data.status !== undefined) {
      await setAdvDaypartingStatus(pool, id, isActiveStatus(data.status));
    }
    // Switching off, or re-saving (which re-inserts the bridge rows), orphans the bids this
    // schedule moved. Put them back now rather than at the next hourly sweep.
    if ((data.status !== undefined && !isActiveStatus(data.status)) || data.dayparting_configuration !== undefined) {
      void daypartingRestoreService.restoreOrphanedBids(dbName).catch((err: unknown) => logger.warn(`dayparting restore failed db=${dbName}: ${err instanceof Error ? err.message : String(err)}`));
    }

    if (data.campaign_list !== undefined) {
      await pool.query(`DELETE FROM day_parting_campaign WHERE day_parting_id = ?`, [id]).catch(() => null);
      for (const c of data.campaign_list) {
        await pool.query(
          `INSERT INTO day_parting_campaign (day_parting_id, campaign_id, campaign_name, campaign_type, ad_group_id, keyword_type, keyword, marketplace_id, created_at, updated_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
          [id, c.campaign_id, c.campaign_name ?? null, data.campaign_type ?? null,
           JSON.stringify(c.ad_group ?? []), JSON.stringify(c.keyword_type ?? []), JSON.stringify(c.keyword ?? []),
           c.marketplace_id ?? data.marketplace_id ?? null, now, now],
        ).catch(() => null);
      }
    }

    if (data.dayparting_configuration !== undefined) {
      await pool.query(`DELETE FROM day_parting_configuration WHERE day_parting_id = ?`, [id]).catch(() => null);
      for (const cfg of data.dayparting_configuration) {
        await pool.query(
          `INSERT INTO day_parting_configuration (day_parting_id, day_name, time_value, cell_value, marketplace_id, created_at, updated_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
          [id, cfg.day_name, cfg.time_value, cfg.cell_value, data.marketplace_id ?? null, now, now],
        ).catch(() => null);
      }

      // Bridge: keep adv_day_parting in sync if campaigns are also being updated.
      // The bridge status is taken from day_parting_data, NOT hardcoded — otherwise saving an
      // edit to a switched-off schedule silently re-armed the executor. That is exactly how a
      // remediated account could start decaying bids again an hour after being fixed.
      if (data.campaign_list !== undefined) {
        const [statusRows] = await pool.query<RowDataPacket[]>(
          `SELECT status FROM day_parting_data WHERE id = ?`, [id],
        ).catch(() => [[] as RowDataPacket[], null]);
        const isActive = Number((statusRows as RowDataPacket[])[0]?.['status'] ?? 0) === 1;

        await syncAdvDaypartingRows(pool, {
          campaigns: data.campaign_list,
          defaultMarketplaceId: data.marketplace_id,
          config: data.dayparting_configuration,
          active: isActive,
        });
      }
    }
  },

  async toggleDaypartingStatus(dbName: string, id: number, status: string): Promise<void> {
    const pool = getTenantPool(dbName);
    const now = Date.now();
    const active = isActiveStatus(status);

    await pool.query(
      `UPDATE day_parting_data SET status = ?, updated_at = ? WHERE id = ?`,
      [active ? 1 : 0, now, id],
    ).catch(() => null);

    // Propagate to the table the executor actually reads. Without this the toggle was purely
    // cosmetic in BOTH directions: switching a schedule off left it running, and switching one
    // on did nothing (confirmed in production).
    await setAdvDaypartingStatus(pool, id, active);
    if (!active) void daypartingRestoreService.restoreOrphanedBids(dbName).catch((err: unknown) => logger.warn(`dayparting restore failed db=${dbName}: ${err instanceof Error ? err.message : String(err)}`));
  },

  async deleteDayparting(dbName: string, id: number): Promise<void> {
    const pool = getTenantPool(dbName);
    // Remove adv_day_parting rows for all campaigns in this schedule
    const [camps] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, marketplace_id FROM day_parting_campaign WHERE day_parting_id = ?`, [id],
    ).catch(() => [[] as RowDataPacket[], null]);
    for (const c of (camps as RowDataPacket[])) {
      await pool.query(
        `DELETE FROM adv_day_parting WHERE campaign_id = ? AND marketplace_id = ?`,
        [c['campaign_id'], c['marketplace_id']],
      ).catch(() => null);
    }
    await pool.query(`DELETE FROM day_parting_configuration WHERE day_parting_id = ?`, [id]).catch(() => null);
    await pool.query(`DELETE FROM day_parting_campaign WHERE day_parting_id = ?`, [id]).catch(() => null);
    await pool.query(`DELETE FROM day_parting_data WHERE id = ?`, [id]).catch(() => null);
    void daypartingRestoreService.restoreOrphanedBids(dbName).catch((err: unknown) => logger.warn(`dayparting restore failed db=${dbName}: ${err instanceof Error ? err.message : String(err)}`));
  },

  // ── Wave 8: Portfolio campaign listing ────────────────────────────────────

  async listPortfolioCampaigns(
    dbName: string,
    q: { marketplace_id: string; profile_id?: string; portfolio_id?: string; start_date?: string; end_date?: string },
  ): Promise<RowDataPacket[]> {
    const spc = spCols();
    const pool = getTenantPool(dbName);
    const conds: string[] = ['c.marketplace_id = ?'];
    const params: unknown[] = [q.marketplace_id];

    if (q.profile_id)   { conds.push('c.profile_id = ?');    params.push(q.profile_id); }
    if (q.portfolio_id) { conds.push('c.portfolio_id = ?'); params.push(q.portfolio_id); }
    else                { conds.push('c.portfolio_id IS NOT NULL'); }

    // Performance subquery params (start_date / end_date)
    const sd = q.start_date || '1970-01-01';
    const ed = q.end_date   || '9999-12-31';
    // The subquery leaves a ratio NULL when its denominator is 0; the outer IFNULL defaults it.
    const k = kpiSql(spc);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT c.id, c.campaign_id, c.campaign_name, c.ad_type, c.state, c.bid_strategy,
              c.budget_type, c.budget_amount, c.portfolio_id, c.targeting_settings,
              c.start_date, c.end_date, c.marketplace_id, c.profile_id,
              IFNULL(p.clicks, 0)      AS clicks,
              IFNULL(p.impressions, 0) AS impressions,
              ROUND(IFNULL(p.cost, 0), 2)      AS cost,
              ROUND(IFNULL(p.sales14d, 0), 2)  AS sales14d,
              ROUND(IFNULL(p.acos, 0), 2)      AS acos,
              ROUND(IFNULL(p.cpc, 0), 4)       AS CPC,
              ROUND(IFNULL(p.ctr, 0), 2)       AS CTR,
              ROUND(IFNULL(p.roas, 0), 2)      AS RoAS
       FROM all_campaign_list c
       LEFT JOIN (
         SELECT campaign_id,
                SUM(clicks)      AS clicks,
                SUM(impressions) AS impressions,
                SUM(cost)        AS cost,
                SUM(${spc.sales})    AS sales14d,
                ${k.acos({ ifNull: null })} AS acos,
                ${k.cpc({ ifNull: null, round: 4 })} AS cpc,
                ${k.ctr({ ifNull: null })} AS ctr,
                ${k.roas({ ifNull: null })} AS roas
         FROM sp_targeting_report
         WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?
         GROUP BY campaign_id
       ) p ON p.campaign_id = c.campaign_id
       WHERE ${conds.join(' AND ')}
       ORDER BY c.campaign_name`,
      [q.marketplace_id, sd, ed, ...params],
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  // ── Wave 10: AI Optimization ────────────────────────────────────────────────

  // Daily KPI history for a campaign (or all campaigns) used for trend analysis
  async getKpiHistory(
    dbName: string,
    marketplaceId: string,
    days: number,
    campaignId?: string,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [
      'marketplace_id = ?',
      `report_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)`,
    ];
    const params: unknown[] = [marketplaceId, days];

    if (campaignId) { conds.push('campaign_id = ?'); params.push(campaignId); }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name, report_date,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(sales7d),0),2) AS sales,
              IFNULL(SUM(purchases7d),0) AS orders,
              ${campaignKpiColumns(SP_7D_KPI)}
       FROM sp_targeting_report
       WHERE ${conds.join(' AND ')}
       GROUP BY campaign_id, report_date
       ORDER BY report_date ASC`,
      params,
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  // Top campaigns by spend — used to build AI optimization context
  async getTopCampaignsBySpend(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    limit = 20,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT t.campaign_id, t.campaign_name,
              c.ad_type,
              IFNULL(SUM(t.impressions),0) AS impressions,
              IFNULL(SUM(t.clicks),0) AS clicks,
              IFNULL(SUM(t.purchases7d),0) AS orders,
              ROUND(IFNULL(SUM(t.sales7d),0),2) AS sales,
              ROUND(IFNULL(SUM(t.cost),0),2) AS spend,
              ${campaignKpiColumns(kpiSql({ alias: 't', sales: 'sales7d', orders: 'purchases7d' }))}
       FROM sp_targeting_report t
       LEFT JOIN all_campaign_list c ON c.campaign_id = t.campaign_id AND c.marketplace_id = t.marketplace_id
       WHERE t.marketplace_id = ? AND t.report_date BETWEEN ? AND ?
       GROUP BY t.campaign_id
       ORDER BY SUM(t.cost) DESC
       LIMIT ?`,
      [marketplaceId, startDate, endDate, limit],
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  // Save AI-generated recommendation / optimization record
  async saveAiRecord(
    dbName: string,
    data: {
      alertType:     string;
      marketplaceId: string;
      message:       string;
      metaData:      string;
    },
  ): Promise<number> {
    const pool = getTenantPool(dbName);
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO recommendation_alerts_history
         (alert_type, marketplace_id, message, meta_data, is_read, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, NOW(), NOW())`,
      [data.alertType, data.marketplaceId, data.message, data.metaData],
    ).catch(() => [{ insertId: 0 } as ResultSetHeader]);
    return (result as ResultSetHeader).insertId;
  },

  // Retrieve AI-generated records (optimization history)
  async getAiHistory(
    dbName: string,
    marketplaceId: string,
    alertTypePrefix: string,
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [
      'marketplace_id = ?',
      'alert_type LIKE ?',
    ];
    const params: unknown[] = [marketplaceId, `${alertTypePrefix}%`];

    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM recommendation_alerts_history WHERE ${conds.join(' AND ')}`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, alert_type, marketplace_id, message, meta_data, is_read, created_at
       FROM recommendation_alerts_history
       WHERE ${conds.join(' AND ')}
       ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);

    return { rows: rows as RowDataPacket[], total };
  },

  // ── Wave 9: Portfolio upsert ──────────────────────────────────────────────

  /** The stored cap columns of one portfolio, in the shape upsertPortfolio takes (a rename keeps them). */
  async portfolioBudgetOf(dbName: string, portfolioId: string): Promise<{
    in_budget?: number; amount?: number; start_date?: string; end_date?: string; currency_code?: string; policy?: string;
  }> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT in_budget, amount, start_date, end_date, currency_code, policy
         FROM campaign_portfolios WHERE portfolio_id = ? ORDER BY updated_at DESC LIMIT 1`,
      [portfolioId],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const r = (rows as RowDataPacket[])[0];
    if (!r) return {};
    return {
      in_budget: r['in_budget'] == null ? undefined : Number(r['in_budget']),
      amount: r['amount'] == null ? undefined : Number(r['amount']),
      start_date: portfolioYmd(r['start_date']),
      end_date: portfolioYmd(r['end_date']),
      currency_code: (r['currency_code'] as string | null) ?? undefined,
      policy: (r['policy'] as string | null) ?? undefined,
    };
  },

  async upsertPortfolio(
    dbName: string,
    data: {
      portfolio_id: string; name: string; state?: string; in_budget?: number;
      amount?: number; start_date?: string; end_date?: string;
      currency_code?: string; policy?: string; marketplace_id: string;
    },
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    const [existing] = await pool.query<RowDataPacket[]>(
      `SELECT id FROM campaign_portfolios WHERE portfolio_id = ? LIMIT 1`,
      [data.portfolio_id],
    ).catch(() => [[] as RowDataPacket[], null]);
    const now = Math.floor(Date.now() / 1000);
    if ((existing as RowDataPacket[]).length) {
      await pool.query(
        `UPDATE campaign_portfolios
         SET name=?, state=?, in_budget=?, amount=?, start_date=?, end_date=?,
             currency_code=?, policy=?, marketplace_id=?, updated_at=?
         WHERE portfolio_id=?`,
        [data.name, data.state ?? null, data.in_budget ?? 0, data.amount ?? 0,
         data.start_date ?? null, data.end_date ?? null, data.currency_code ?? null,
         data.policy ?? null, data.marketplace_id, now, data.portfolio_id],
      ).catch(() => null);
    } else {
      await pool.query(
        `INSERT INTO campaign_portfolios
           (portfolio_id, name, state, in_budget, amount, start_date, end_date,
            currency_code, policy, marketplace_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [data.portfolio_id, data.name, data.state ?? null, data.in_budget ?? 0,
         data.amount ?? 0, data.start_date ?? null, data.end_date ?? null,
         data.currency_code ?? null, data.policy ?? null, data.marketplace_id, now, now],
      ).catch(() => null);
    }
  },

  // ── Wave 9: Product report data ───────────────────────────────────────────

  async listProductReportData(
    dbName: string,
    q: { marketplace_id?: string; credential_id?: number; item_name?: string; asin1?: string; seller_sku?: string; search?: string; status?: string; fulfillment_channel?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [];
    const params: unknown[] = [];

    // The pipeline (spApiSaver) never writes credential_id — rows are always NULL
    // there. Filter by marketplace_id (always populated) and fall back to
    // credential_id only when marketplace_id is absent.
    if (q.marketplace_id) { conds.push('marketplace_id = ?'); params.push(q.marketplace_id); }
    else if (q.credential_id) { conds.push('credential_id = ?'); params.push(q.credential_id); }
    if (q.search) {
      conds.push('(item_name LIKE ? OR asin1 LIKE ? OR seller_sku LIKE ?)');
      params.push(`%${q.search}%`, `%${q.search}%`, `%${q.search}%`);
    } else {
      if (q.item_name)  { conds.push('item_name LIKE ?');  params.push(`%${q.item_name}%`); }
      if (q.asin1)      { conds.push('asin1 LIKE ?');      params.push(`%${q.asin1}%`); }
      if (q.seller_sku) { conds.push('seller_sku LIKE ?'); params.push(`%${q.seller_sku}%`); }
    }
    if (q.status)               { conds.push('status = ?');               params.push(q.status); }
    if (q.fulfillment_channel)  { conds.push('fulfillment_channel = ?');  params.push(q.fulfillment_channel); }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

    // product_report_data accumulates duplicate rows per SKU (no unique key; each
    // report ingestion inserts a fresh copy). Collapse to one row per SKU at read
    // time with GROUP BY, taking MAX() per column so the best value survives —
    // e.g. a non-empty image_url from an older copy isn't lost to a newer blank one.
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM (
         SELECT 1 FROM product_report_data ${where}
         GROUP BY marketplace_id, seller_sku, asin1
       ) g`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      // Stock and quantity are the NEWEST row's (g.id = MAX(id), read by primary key), not the
      // highest figure any past listings report saved: MAX over every row showed 350 units for
      // a SKU holding 90 (account 192, Nov 2026).
      `SELECT g.*, l.quantity, COALESCE(NULLIF(l.stock_quantity, 0), l.quantity, 0) AS stock_quantity
       FROM (
       SELECT MAX(id) AS id,
              MAX(item_name) AS item_name, MAX(item_description) AS item_description,
              MAX(status) AS status, MAX(listing_id) AS listing_id,
              seller_sku,
              MAX(brand_name) AS brand_name, MAX(price) AS price,
              asin1,
              -- Resolve the image for this ASIN independent of seller_sku: the catalog
              -- image sync can land an image on a separate row (e.g. a minimal row with
              -- a NULL seller_sku), which falls into a different GROUP BY bucket. Fall
              -- back to the best non-empty image_url for the same ASIN + marketplace so a
              -- stored image still shows on the product row. Uses idx (marketplace_id, asin1).
              COALESCE(
                NULLIF(MAX(image_url), ''),
                (SELECT p_img.image_url
                 FROM product_report_data p_img
                 WHERE p_img.asin1 = product_report_data.asin1
                   AND p_img.marketplace_id = product_report_data.marketplace_id
                   AND p_img.image_url IS NOT NULL AND p_img.image_url <> ''
                 ORDER BY p_img.id DESC LIMIT 1)
              ) AS image_url,
              marketplace_id, MAX(marketplace) AS marketplace, MAX(product_id) AS product_id,
              MAX(fulfillment_channel) AS fulfillment_channel,
              MAX(is_non_advertised) AS is_non_advertised,
              MAX(created_at) AS created_at, MAX(updated_at) AS updated_at
       FROM product_report_data ${where}
       GROUP BY marketplace_id, seller_sku, asin1
       ORDER BY id DESC LIMIT ? OFFSET ?
       ) g
       LEFT JOIN product_report_data l ON l.id = g.id
       ORDER BY g.id DESC`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);

    return { rows: rows as RowDataPacket[], total };
  },

  // Check specific ASINs against product_report_data
  async findProductsByAsins(dbName: string, asins: string[], marketplaceId?: string): Promise<RowDataPacket[]> {
    if (!asins.length) return [];
    const pool = getTenantPool(dbName);
    // With a marketplace, only its listings: the same ASIN sells under a different SKU elsewhere.
    const mkt = marketplaceId ? ' AND marketplace_id = ?' : '';
    // product_report_data holds duplicate rows per ASIN (no unique key), some with a
    // blank image_url. Collapse to one row per ASIN and keep the best non-empty image
    // so products added via Enter List / Upload show their image and aren't duplicated.
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT MAX(id) AS id, MAX(item_name) AS item_name, MAX(seller_sku) AS seller_sku,
              asin1, NULLIF(MAX(image_url), '') AS image_url, MAX(price) AS price
       FROM product_report_data WHERE asin1 IN (?)${mkt}
       GROUP BY asin1`,
      marketplaceId ? [asins, marketplaceId] : [asins],
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  async listCampaignCreationProducts(
    dbName: string,
    q: { marketplace_id: string; search_key?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    const conds: string[] = ['marketplace_id = ?'];
    const params: unknown[] = [q.marketplace_id];
    if (q.search_key) {
      conds.push('(item_name LIKE ? OR asin1 LIKE ?)');
      params.push(`%${q.search_key}%`, `%${q.search_key}%`);
    }
    const where = `WHERE ${conds.join(' AND ')}`;
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM (SELECT 1 FROM product_report_data ${where} GROUP BY asin1) g`,
      params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT asin1, MAX(seller_sku) AS seller_sku, MAX(item_name) AS item_name,
              COALESCE(NULLIF(MAX(image_url), ''), '') AS image_url, MAX(price) AS price
       FROM product_report_data ${where}
       GROUP BY asin1
       ORDER BY MAX(item_name) ASC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);
    return { rows: rows as RowDataPacket[], total };
  },

  // ── Wave 9: Day-Parting configuration (legacy tables) ────────────────────

  async getDaypartingConfiguration(
    dbName: string,
    id: number,
  ): Promise<{
    profile_name: string | null;
    campaign_type: string | null;
    marketplace_id: string | null;
    days_data: unknown;
    timing_data: unknown;
    campaign_list: RowDataPacket[];
    configuration_data: Array<{ key: number; time: string; [day: string]: unknown }>;
    ad_group_list: string[];
    keyword_type_list: string[];
    keyword_list: string[];
  }> {
    const pool = getTenantPool(dbName);

    const [dpRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, name, campaign_type, marketplace_id, days_data, timing_data
       FROM day_parting_data WHERE id = ? LIMIT 1`,
      [id],
    ).catch(() => [[] as RowDataPacket[], null]);

    const dp = (dpRows as RowDataPacket[])[0];

    const result = {
      profile_name: null as string | null,
      campaign_type: null as string | null,
      marketplace_id: null as string | null,
      days_data: null as unknown,
      timing_data: null as unknown,
      campaign_list: [] as RowDataPacket[],
      configuration_data: [] as Array<{ key: number; time: string; [day: string]: unknown }>,
      ad_group_list: [] as string[],
      keyword_type_list: [] as string[],
      keyword_list: [] as string[],
    };

    if (!dp) return result;

    result.profile_name = dp['name'] as string ?? null;
    result.campaign_type = dp['campaign_type'] as string ?? null;
    result.marketplace_id = dp['marketplace_id'] as string ?? null;

    try { result.days_data = dp['days_data'] ? JSON.parse(dp['days_data'] as string) : null; } catch { result.days_data = null; }
    try { result.timing_data = dp['timing_data'] ? JSON.parse(dp['timing_data'] as string) : null; } catch { result.timing_data = null; }

    const [campaigns] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM day_parting_campaign WHERE day_parting_id = ?`, [id],
    ).catch(() => [[] as RowDataPacket[], null]);
    result.campaign_list = campaigns as RowDataPacket[];

    for (const c of campaigns as RowDataPacket[]) {
      try { const ag = JSON.parse(c['ad_group_id'] as string ?? '[]'); result.ad_group_list.push(...ag); } catch { /* skip */ }
      try { const kt = JSON.parse(c['keyword_type'] as string ?? '[]'); result.keyword_type_list.push(...kt); } catch { /* skip */ }
      try { const kw = JSON.parse(c['keyword'] as string ?? '[]'); result.keyword_list.push(...kw); } catch { /* skip */ }
    }

    const TIME_LABELS: Record<string, string> = {
      '00:00': '12am', '01:00': '1am', '02:00': '2am', '03:00': '3am', '04:00': '4am',
      '05:00': '5am',  '06:00': '6am', '07:00': '7am', '08:00': '8am', '09:00': '9am',
      '10:00': '10am', '11:00': '11am', '12:00': '12pm', '13:00': '1pm', '14:00': '2pm',
      '15:00': '3pm',  '16:00': '4pm', '17:00': '5pm', '18:00': '6pm', '19:00': '7pm',
      '20:00': '8pm',  '21:00': '9pm', '22:00': '10pm', '23:00': '11pm',
    };
    const DAY_LABELS: Record<string, string> = {
      monday: 'Mon', tuesday: 'Tue', wednesday: 'Wed', thursday: 'Thu',
      friday: 'Fri', saturday: 'Sat', sunday: 'Sun',
    };

    const [configRows] = await pool.query<RowDataPacket[]>(
      `SELECT time_value, day_name, cell_value FROM day_parting_configuration WHERE day_parting_id = ?`,
      [id],
    ).catch(() => [[] as RowDataPacket[], null]);

    const configMap = new Map<string, Array<{ day_name: string; cell_value: unknown }>>();
    for (const row of configRows as RowDataPacket[]) {
      const tv = row['time_value'] as string;
      if (!configMap.has(tv)) configMap.set(tv, []);
      configMap.get(tv)!.push({ day_name: row['day_name'] as string, cell_value: row['cell_value'] });
    }

    let i = 0;
    for (const [tv, cells] of configMap.entries()) {
      const configData: { key: number; time: string; [day: string]: unknown } = {
        key: i,
        time: TIME_LABELS[tv] ?? tv,
      };
      for (const cell of cells) {
        const dayKey = DAY_LABELS[cell.day_name] ?? cell.day_name;
        configData[dayKey] = cell.cell_value;
      }
      result.configuration_data.push(configData);
      i++;
    }

    return result;
  },

  // Day-parting keyword list (from sp_targeting_report, filtered for day-parting UI)
  async getDaypartingKeywords(
    dbName: string,
    q: {
      campaign_type?: string;
      campaign_ids?: string[];
      ad_group_ids?: string[];
      keyword_types?: string[];
      keywords?: string[];
      match_type?: string;
      search?: string;
      type?: string;
    },
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.campaign_ids?.length) { conds.push('campaign_id IN (?)'); params.push(q.campaign_ids); }
    if (q.ad_group_ids?.length) { conds.push('ad_group_id IN (?)'); params.push(q.ad_group_ids); }
    if (q.keyword_types?.length){ conds.push('keyword_type IN (?)'); params.push(q.keyword_types); }
    if (q.keywords?.length)     { conds.push('keyword IN (?)');     params.push(q.keywords); }
    if (q.match_type)           { conds.push('match_type = ?');     params.push(q.match_type); }
    if (q.search)               { conds.push('keyword LIKE ?');     params.push(`%${q.search}%`); }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

    if (q.type === 'keyword_type') {
      // Return distinct keyword_type rows; use MAX(keyword_id) as id for dropdown value
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT MAX(keyword_id) AS id, keyword_type, MAX(campaign_id) AS campaign_id, MAX(campaign_name) AS campaign_name
         FROM sp_targeting_report ${where} GROUP BY keyword_type ORDER BY keyword_type LIMIT 100`,
        params,
      ).catch(() => [[] as RowDataPacket[], null]);
      return rows as RowDataPacket[];
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT keyword_id, keyword, keyword_type, match_type, ad_keyword_status,
              campaign_id, campaign_name, ad_group_id
       FROM sp_targeting_report ${where} ORDER BY keyword LIMIT 1000`,
      params,
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  // Day-parting action logs
  //
  // Reads `day_parting_history_logs` — the table the dayparting-execution worker writes to
  // and the one the tenant migrations create. This used to query `day_parting_history_log`
  // (singular), a table that exists in none of the tenant DBs; because both queries also
  // swallowed their errors, every request returned an empty page instead of surfacing
  // ER_NO_SUCH_TABLE, so the Action Log modal showed "no data" for every account no matter
  // how many rows the worker had written. Errors now propagate — the controller turns them
  // into a 500 the UI can actually report.
  async getDaypartingActionLogs(
    dbName: string,
    q: {
      campaign_name?: string; start_date?: string; end_date?: string;
      date?: string; timing?: string; campaign_ids?: string[]; adv_day_parting_ids?: number[];
    },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.campaign_name) { conds.push('campaign_name LIKE ?'); params.push(`%${q.campaign_name}%`); }
    // `date` is the modal's single-day selector; start_date/end_date remain supported for
    // range callers. A single date wins when both are supplied.
    if (q.date)          { conds.push('date = ?');             params.push(q.date); }
    else {
      if (q.start_date)  { conds.push('date >= ?');            params.push(q.start_date); }
      if (q.end_date)    { conds.push('date <= ?');            params.push(q.end_date); }
    }
    if (q.timing)        { conds.push('time = ?');             params.push(q.timing); }

    // Scope to one schedule. The worker stamps `day_parting_id` with an `adv_day_parting.id`,
    // so the caller resolves the UI's `day_parting_data.id` into both key spaces and we match
    // on either — campaign_id covers rows written before the bridge ids were stable.
    const scope: string[] = [];
    if (q.adv_day_parting_ids?.length) { scope.push('day_parting_id IN (?)'); params.push(q.adv_day_parting_ids); }
    if (q.campaign_ids?.length)        { scope.push('campaign_id IN (?)');    params.push(q.campaign_ids); }
    if (scope.length) conds.push(`(${scope.join(' OR ')})`);

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM day_parting_history_logs ${where}`, params,
    );
    const total = Number(countRows[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, DATE_FORMAT(date, '%Y-%m-%d') AS date, campaign_name, ad_group_name,
              keyword_text, target_text, match_type, old_bid, new_bid, time, remark
       FROM day_parting_history_logs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    return { rows, total };
  },

  /**
   * Resolves a `day_parting_data.id` (what the UI holds) into the campaign ids it covers and
   * the `adv_day_parting.id`s the execution worker stamps onto its history rows — the two
   * things getDaypartingActionLogs can actually filter on.
   */
  async resolveDaypartingScope(
    dbName: string,
    dayPartingDataId: number,
  ): Promise<{ campaignIds: string[]; advDaypartingIds: number[] }> {
    const pool = getTenantPool(dbName);

    const [campRows] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT campaign_id, marketplace_id FROM day_parting_campaign WHERE day_parting_id = ?`,
      [dayPartingDataId],
    );
    const campaignIds = campRows
      .map(r => String(r['campaign_id'] ?? ''))
      .filter(Boolean);
    if (!campaignIds.length) return { campaignIds: [], advDaypartingIds: [] };

    const [advRows] = await pool.query<RowDataPacket[]>(
      `SELECT id FROM adv_day_parting WHERE campaign_id IN (?)`,
      [campaignIds],
    );

    return {
      campaignIds,
      advDaypartingIds: advRows.map(r => Number(r['id'])).filter(n => Number.isFinite(n)),
    };
  },

  // ── Wave 9: Targeting module (all_targeting_list / all_search_term_list) ──

  async listAllTargetingKeywords(
    dbName: string,
    q: {
      marketplace_id?: string; profile_id?: string; campaign_name?: string; campaign_type?: string;
      keyword?: string; match_type?: string; ad_keyword_status?: string;
      targeting_type?: string; start_date?: string; end_date?: string;
      order_column?: string; order_value?: string;
    },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number; sumData: RowDataPacket | null }> {
    const snapshotSales = snapshotSalesExpr();
    const snapshotOrders = snapshotOrdersExpr();
    const pool = getTenantPool(dbName);
    const SAFE_COLS = new Set(['keyword', 'impressions', 'clicks', 'cost', 'sales14d', 'keyword_bid', 'ACoS', 'RoAS', 'CPC', 'CTR']);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id)    { conds.push('marketplace_id = ?');    params.push(q.marketplace_id); }
    if (q.profile_id)        { conds.push('profile_id = ?');        params.push(q.profile_id); }
    if (q.campaign_name)     { conds.push('campaign_name LIKE ?');  params.push(`%${q.campaign_name}%`); }
    if (q.campaign_type)     { conds.push('campaign_type = ?');     params.push(q.campaign_type); }
    // The text a row is shown (and searched) by. Product/auto targets carry their expression in
    // `targeting` and an EMPTY STRING (not NULL) in `keyword`, so a plain COALESCE(keyword,
    // targeting) returned '' and the row rendered with no text — only its match type.
    const KEYWORD_TEXT = `COALESCE(NULLIF(keyword, ''), NULLIF(targeting, ''))`;
    if (q.keyword)           { conds.push(`${KEYWORD_TEXT} LIKE ?`); params.push(`%${q.keyword}%`); }
    if (q.match_type)        { conds.push('match_type = ?');        params.push(q.match_type); }
    if (q.ad_keyword_status) { conds.push('ad_keyword_status = ?'); params.push(q.ad_keyword_status); }
    if (q.targeting_type)    { conds.push('targeting_type = ?');    params.push(q.targeting_type); }
    if (q.start_date && q.end_date) {
      conds.push('report_date BETWEEN ? AND ?');
      params.push(q.start_date, q.end_date);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    // Default: biggest spenders first (the Search Terms list already does this). Defaulting to
    // `id` put whatever the sync inserted last on top — mostly zero-click targets.
    const col = q.order_column && SAFE_COLS.has(q.order_column) ? q.order_column : 'cost';
    const dir = q.order_value === 'SORT_ASC' ? 'ASC' : 'DESC';

    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM all_targeting_list ${where}`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, ${KEYWORD_TEXT} AS keyword, targeting, campaign_name, campaign_type, campaign_status,
              keyword_id, ad_keyword_status, impressions, clicks, cost, ${snapshotSales} AS sales14d,
              match_type, keyword_bid, targeting_type, ad_group_id, ad_group_name, marketplace_id,
              ${snapshotRowKpis()}
       FROM all_targeting_list ${where} ORDER BY ${col} ${dir}, clicks DESC, id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sumRows] = await pool.query<RowDataPacket[]>(
      `SELECT SUM(impressions) AS total_impressions, SUM(clicks) AS total_clicks,
              ROUND(SUM(cost),2) AS total_cost, ROUND(SUM(${snapshotSales}),2) AS total_sales,
              -- Orders on the same attribution window as total_sales (SP 7d, SB/SD 14d column).
              SUM(${snapshotOrders}) AS total_orders
       FROM all_targeting_list ${where}`,
      params,
    ).catch(() => [[] as RowDataPacket[], null]);

    return {
      // SD rows whose bid Amazon sets (cost control rule): amazon_controls_bid / goal_cpc.
      rows: await sdBidControlRepository.annotate(dbName, rows as RowDataPacket[], q.marketplace_id) as RowDataPacket[],
      total,
      sumData: (sumRows as RowDataPacket[])[0] ?? null,
    };
  },

  async listAllSearchTerms(
    dbName: string,
    q: {
      marketplace_id?: string; profile_id?: string; campaign_name?: string; campaign_type?: string;
      campaign_status?: string; keyword?: string; search_term?: string; match_type?: string;
      ad_keyword_status?: string; targeting_type?: string; portfolio_id?: string;
      start_date?: string; end_date?: string; order_column?: string; order_value?: string;
    },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number; sumData: RowDataPacket | null }> {
    const snapshotSales = snapshotSalesExpr();
    const snapshotOrders = snapshotOrdersExpr();
    const pool = getTenantPool(dbName);
    const SAFE_COLS = new Set(['search_term', 'keyword', 'match_type', 'clicks', 'cost', 'sales14d', 'ACoS', 'RoAS', 'CTR', 'CPC']);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id)    { conds.push('marketplace_id = ?');           params.push(q.marketplace_id); }
    if (q.profile_id)        { conds.push('profile_id = ?');               params.push(q.profile_id); }
    if (q.campaign_name)     { conds.push('campaign_name LIKE ?');         params.push(`%${q.campaign_name}%`); }
    if (q.campaign_type)     { conds.push('campaign_type = ?');            params.push(q.campaign_type); }
    if (q.campaign_status)   { conds.push('campaign_status = ?');          params.push(q.campaign_status); }
    if (q.keyword)           { conds.push('keyword LIKE ?');               params.push(`%${q.keyword}%`); }
    if (q.search_term)       { conds.push('search_term LIKE ?');           params.push(`%${q.search_term}%`); }
    if (q.match_type)        { conds.push('UPPER(match_type) = UPPER(?)'); params.push(q.match_type); }
    if (q.ad_keyword_status) { conds.push('UPPER(ad_keyword_status) = UPPER(?)'); params.push(q.ad_keyword_status); }
    if (q.targeting_type)    { conds.push('targeting_type = ?');           params.push(q.targeting_type); }
    if (q.portfolio_id)      { conds.push('portfolio_id = ?');             params.push(q.portfolio_id); }
    if (q.start_date && q.end_date) {
      conds.push('report_date BETWEEN ? AND ?');
      params.push(q.start_date, q.end_date);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const col = q.order_column && SAFE_COLS.has(q.order_column) ? q.order_column : 'cost';
    const dir = q.order_value === 'SORT_ASC' ? 'ASC' : 'DESC';

    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM all_search_term_list ${where}`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, search_term, keyword, keyword_type, match_type, portfolio_id, keyword_id,
              COALESCE(ad_keyword_status, (
                SELECT atl.ad_keyword_status FROM all_targeting_list atl
                WHERE atl.keyword_id = t.keyword_id
                  AND atl.campaign_id = t.campaign_id
                  AND atl.marketplace_id = t.marketplace_id
                LIMIT 1
              )) AS ad_keyword_status,
              campaign_name, ad_group_name, impressions, clicks,
              cost, ${snapshotSales} AS sales14d, portfolio_name, campaign_type, targeting_type,
              campaign_id, ad_group_id, campaign_status, marketplace_id,
              ${snapshotRowKpis()}
       FROM all_search_term_list t ${where} ORDER BY ${col} ${dir} LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sumRows] = await pool.query<RowDataPacket[]>(
      `SELECT SUM(impressions) AS total_impressions, SUM(clicks) AS total_clicks,
              ROUND(SUM(cost),2) AS total_cost, ROUND(SUM(${snapshotSales}),2) AS total_sales,
              -- Orders on the same attribution window as total_sales (SP 7d, SB 14d column).
              SUM(${snapshotOrders}) AS total_orders
       FROM all_search_term_list ${where}`,
      params,
    ).catch(() => [[] as RowDataPacket[], null]);

    return {
      rows: rows as RowDataPacket[],
      total,
      sumData: (sumRows as RowDataPacket[])[0] ?? null,
    };
  },

  async listProductSearchTermsFromAllSearchTerms(
    dbName: string,
    q: {
      marketplace_id?: string; profile_id?: string; campaign_id?: string; asin?: string;
      start_date?: string; end_date?: string; campaign_type?: string; campaign_name?: string;
      campaign_status?: string; keyword_type?: string; ad_keyword_status?: string;
      search_term?: string; order_column?: string; order_value?: string;
    },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number; sumData: RowDataPacket | null }> {
    const snapshotSales = snapshotSalesExpr();
    const sumK = kpiSql({ sales: snapshotSales });
    const pool = getTenantPool(dbName);
    const SAFE_COLS = new Set(['search_term', 'keyword', 'keyword_type', 'match_type', 'clicks', 'cost', 'sales14d', 'ACoS', 'RoAS', 'CTR', 'CPC', 'CPM']);
    // targeting_type is never populated by the targeting-sync worker; filter by
    // match_type instead to get product-targeting search terms (ASIN/category targets).
    const conds: string[] = [`match_type IN ('TARGETING_EXPRESSION','TARGETING_EXPRESSION_PREDEFINED')`];
    const params: unknown[] = [];

    if (q.marketplace_id)    { conds.push('marketplace_id = ?');           params.push(q.marketplace_id); }
    if (q.profile_id)        { conds.push('profile_id = ?');               params.push(q.profile_id); }
    if (q.campaign_id)       { conds.push('campaign_id = ?');              params.push(q.campaign_id); }
    if (q.asin)              { conds.push('search_term LIKE ?');           params.push(`%${q.asin}%`); }
    if (q.campaign_name)     { conds.push('campaign_name LIKE ?');         params.push(`%${q.campaign_name}%`); }
    if (q.campaign_type)     { conds.push('campaign_type = ?');            params.push(q.campaign_type); }
    if (q.campaign_status)   { conds.push('campaign_status = ?');          params.push(q.campaign_status); }
    if (q.keyword_type)      { conds.push('UPPER(keyword_type) = UPPER(?)'); params.push(q.keyword_type); }
    if (q.ad_keyword_status) { conds.push('UPPER(ad_keyword_status) = UPPER(?)'); params.push(q.ad_keyword_status); }
    if (q.search_term)       { conds.push('search_term LIKE ?');           params.push(`%${q.search_term}%`); }
    if (q.start_date && q.end_date) {
      conds.push('report_date BETWEEN ? AND ?');
      params.push(q.start_date, q.end_date);
    }

    const where = `WHERE ${conds.join(' AND ')}`;
    const col = q.order_column && SAFE_COLS.has(q.order_column) ? q.order_column : 'cost';
    const dir = q.order_value === 'SORT_ASC' ? 'ASC' : 'DESC';

    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM all_search_term_list ${where}`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, search_term, keyword, keyword_id, keyword_type, match_type, portfolio_id,
              COALESCE(ad_keyword_status, (
                SELECT atl.ad_keyword_status FROM all_targeting_list atl
                WHERE atl.keyword_id = t.keyword_id
                  AND atl.campaign_id = t.campaign_id
                  AND atl.marketplace_id = t.marketplace_id
                LIMIT 1
              )) AS ad_keyword_status,
              campaign_id, campaign_name, campaign_type, campaign_status,
              ad_group_id, ad_group_name, impressions, clicks, cost, ${snapshotSales} AS sales14d,
              ${snapshotRowKpis()}
       FROM all_search_term_list t ${where} ORDER BY ${col} ${dir} LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sumRows] = await pool.query<RowDataPacket[]>(
      `SELECT SUM(clicks) AS clicks, ROUND(SUM(cost),2) AS spend,
              ${sumK.cpc()} AS CPC,
              ${sumK.cpm()} AS CPM,
              ${sumK.ctr()} AS CTR,
              ${sumK.acos()} AS ACoS,
              ${sumK.roas()} AS RoAS,
              ${sumK.roasPercent()} AS RoAS_per,
              ROUND(SUM(${snapshotSales}),2) AS sales
       FROM all_search_term_list ${where}`,
      params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const sumData = (sumRows as RowDataPacket[])[0] ?? null;

    return { rows: rows as RowDataPacket[], total, sumData };
  },

  // ── Wave 9: Update campaign_filter on users table (main DB) ──────────────

  async updateCampaignFilter(dbName: string, userId: string, filterJson: string): Promise<void> {
    const pool = getTenantPool(dbName);
    // campaign_filter is stored on the users record in the main DB — we use a
    // dedicated main-DB update instead, called from the service via Drizzle.
    // This method handles it via tenant pool when dbName is provided.
    await pool.query(
      `UPDATE users SET campaign_filter = ?, updated_at = ? WHERE id = ?`,
      [filterJson, Math.floor(Date.now() / 1000), userId],
    ).catch(() => null);
  },

  async getCampaignAdTypes(
    dbName: string,
    campaignIds: string[],
  ): Promise<Array<{ campaign_id: string; ad_type: string }>> {
    if (!campaignIds.length) return [];
    const pool = getTenantPool(dbName);
    const placeholders = campaignIds.map(() => '?').join(',');
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, ad_type FROM all_campaign_list WHERE campaign_id IN (${placeholders})`,
      campaignIds,
    );
    return (rows as RowDataPacket[]).map(r => ({
      campaign_id: String(r['campaign_id']),
      ad_type: String(r['ad_type'] ?? 'SPONSORED_PRODUCTS'),
    }));
  },

  async upsertKeywordLocal(
    dbName: string,
    kw: {
      keyword_id: string;
      keyword: string;
      match_type: string;
      keyword_bid: number;
      ad_group_id: string;
      ad_group_name: string;
      campaign_id: string;
      campaign_name: string;
      campaign_type: string;
      ad_keyword_status: string;
      marketplace_id: string;
    },
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    await pool.query(
      `INSERT INTO all_targeting_list
         (keyword_id, keyword, match_type, keyword_bid, ad_group_id, ad_group_name,
          campaign_id, campaign_name, campaign_type, ad_keyword_status,
          marketplace_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         keyword=VALUES(keyword), match_type=VALUES(match_type),
         keyword_bid=VALUES(keyword_bid), ad_group_name=VALUES(ad_group_name),
         campaign_name=VALUES(campaign_name), campaign_type=VALUES(campaign_type),
         ad_keyword_status=VALUES(ad_keyword_status), updated_at=VALUES(updated_at)`,
      [
        kw.keyword_id, kw.keyword, kw.match_type, kw.keyword_bid,
        kw.ad_group_id, kw.ad_group_name, kw.campaign_id, kw.campaign_name,
        kw.campaign_type, kw.ad_keyword_status, kw.marketplace_id, now, now,
      ],
    );
  },

  async upsertCampaignLocal(
    dbName: string,
    c: {
      campaign_id: string;
      campaign_name: string;
      state: string;
      budget_amount: number;
      budget_type?: string;
      portfolio_id?: string | null;
      start_date?: string | null;
      end_date?: string | null;
      targeting_settings?: string | null;
      marketplace_id: string;
      profile_id?: string | null;
      ad_type: string;
    },
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    await pool.query(
      `INSERT INTO all_campaign_list
         (campaign_id, campaign_name, state, budget_amount, budget_type, portfolio_id,
          start_date, end_date, targeting_settings, marketplace_id, profile_id, ad_type,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         campaign_name=VALUES(campaign_name), state=VALUES(state),
         budget_amount=VALUES(budget_amount), budget_type=VALUES(budget_type),
         portfolio_id=VALUES(portfolio_id), start_date=VALUES(start_date),
         end_date=VALUES(end_date), targeting_settings=VALUES(targeting_settings),
         profile_id=VALUES(profile_id), updated_at=VALUES(updated_at)`,
      [
        c.campaign_id, c.campaign_name, c.state, c.budget_amount,
        c.budget_type ?? 'DAILY', c.portfolio_id ?? null,
        c.start_date ?? null, c.end_date ?? null, c.targeting_settings ?? null,
        c.marketplace_id, c.profile_id ?? null, c.ad_type, now, now,
      ],
    );
  },

  // ── Sponsored Brands creative (sb_campaigns_list) ──────────────────────────

  /**
   * Ensure `sb_campaigns_list` can be upserted into idempotently.
   *
   * The table shipped without any unique key, so a plain INSERT ... ON DUPLICATE KEY
   * UPDATE degrades to an unconditional INSERT and the table would gain a full extra
   * copy of every SB campaign on each daily sync. Same failure mode, and the same fix,
   * as ensureCampaignIdentityIndex in campaign-sync.worker.ts: collapse any duplicates
   * that already exist to the newest row, then add the index.
   *
   * Memoized per tenant DB per process, and deliberately NOT memoized on failure so a
   * transient error is retried on the next call rather than disabling the guard for the
   * life of the process.
   */
  async ensureSbCampaignIdentityIndex(dbName: string): Promise<boolean> {
    if (sbCampaignIndexEnsured.has(dbName)) return true;
    const pool = getTenantPool(dbName);
    try {
      await pool.query(
        `DELETE t FROM sb_campaigns_list t
         JOIN (
           SELECT MAX(id) AS keep_id, campaign_id, marketplace_id
           FROM sb_campaigns_list
           GROUP BY campaign_id, marketplace_id
         ) k
           ON t.campaign_id    <=> k.campaign_id
          AND t.marketplace_id <=> k.marketplace_id
         WHERE t.id <> k.keep_id`,
      );
      const [idx] = await pool.query<RowDataPacket[]>(
        `SHOW INDEX FROM sb_campaigns_list WHERE Key_name = 'uq_sb_campaign_identity'`,
      );
      if ((idx as RowDataPacket[]).length === 0) {
        await pool.query(
          `ALTER TABLE sb_campaigns_list
           ADD UNIQUE INDEX uq_sb_campaign_identity (campaign_id, marketplace_id)`,
        );
      }
      sbCampaignIndexEnsured.add(dbName);
      return true;
    } catch (err) {
      logger.warn(
        `sb_campaigns_list: ensureSbCampaignIdentityIndex failed for ${dbName}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  },

  /**
   * Upsert SB campaigns and their creative. Written as ONE batched multi-row statement
   * rather than a query per campaign, matching the ad-group upsert in campaign-sync.
   *
   * Returns the number of rows sent; a false return from the index guard means the write
   * is skipped entirely rather than risking unbounded duplicate rows.
   */
  async upsertSbCampaignsLocal(
    dbName: string,
    rows: SbCampaignUpsertRow[],
  ): Promise<number> {
    if (!rows.length) return 0;
    if (!(await this.ensureSbCampaignIdentityIndex(dbName))) return 0;

    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    const values = rows.map(r => [
      r.campaign_id,
      r.campaign_name ?? null,
      r.budget ?? null,
      r.start_date ?? null,
      r.portfolio_id ?? null,
      r.ad_format ?? null,
      r.budget_type ?? null,
      r.state ?? null,
      r.serving_status ?? null,
      r.brand_entity_id ?? null,
      r.creative ?? null,
      r.landing_page ?? null,
      r.marketplace_id,
      r.profile_id ?? null,
      now,
      now,
    ]);

    // COALESCE on the creative columns so a campaign-level refresh that carries no ad data
    // (e.g. the SB ads call failed for this profile) cannot blank out creative that a
    // previous run already stored.
    await pool.query(
      `INSERT INTO sb_campaigns_list
         (campaign_id, campaign_name, budget, start_date, portfolio_id, ad_format,
          budget_type, state, serving_status, brand_entity_id, creative, landing_page,
          marketplace_id, profile_id, created_at, updated_at)
       VALUES ?
       ON DUPLICATE KEY UPDATE
         campaign_name   = COALESCE(VALUES(campaign_name), campaign_name),
         budget          = COALESCE(VALUES(budget), budget),
         start_date      = COALESCE(VALUES(start_date), start_date),
         portfolio_id    = COALESCE(VALUES(portfolio_id), portfolio_id),
         ad_format       = COALESCE(VALUES(ad_format), ad_format),
         budget_type     = COALESCE(VALUES(budget_type), budget_type),
         state           = COALESCE(VALUES(state), state),
         serving_status  = COALESCE(VALUES(serving_status), serving_status),
         brand_entity_id = COALESCE(VALUES(brand_entity_id), brand_entity_id),
         creative        = COALESCE(VALUES(creative), creative),
         landing_page    = COALESCE(VALUES(landing_page), landing_page),
         profile_id      = COALESCE(VALUES(profile_id), profile_id),
         updated_at      = VALUES(updated_at)`,
      [values],
    );
    return rows.length;
  },

  /**
   * Distinct brands seen on this marketplace's already-synced SB campaigns.
   *
   * The brand NAME is not a column — it lives inside each ad's creative — so it is read
   * out of the creative JSON and paired with the campaign's brand_entity_id. Used as the
   * fallback for the brand picker when Amazon's brands endpoint is unavailable.
   */
  async listKnownSbBrands(
    dbName: string,
    marketplaceId: string,
  ): Promise<Array<{ brand_entity_id: string; brand_name: string }>> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT brand_entity_id, creative
       FROM sb_campaigns_list
       WHERE marketplace_id = ? AND brand_entity_id IS NOT NULL AND brand_entity_id <> ''
       ORDER BY updated_at DESC
       LIMIT 500`,
      [marketplaceId],
    );

    const byId = new Map<string, string>();
    for (const r of rows) {
      const id = String(r['brand_entity_id']);
      // First row wins — rows come back newest-first, so the most recently synced name
      // for a brand is the one kept.
      if (byId.has(id)) continue;
      let name = '';
      try {
        const ads = JSON.parse(String(r['creative'] ?? '[]')) as Array<{ brand_name?: string }>;
        name = ads.find(a => a?.brand_name)?.brand_name ?? '';
      } catch {
        // A corrupt creative column must not lose the brand id — the picker can still
        // show it, just without a friendly name.
      }
      byId.set(id, name || id);
    }
    return [...byId].map(([brand_entity_id, brand_name]) => ({ brand_entity_id, brand_name }));
  },

  /** Read the stored SB creative for one campaign. Null when nothing has been synced yet. */
  async getSbCampaignCreative(
    dbName: string,
    marketplaceId: string,
    campaignId: string,
  ): Promise<RowDataPacket | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name, budget, budget_type, state, serving_status,
              start_date, portfolio_id, ad_format, brand_entity_id, creative, landing_page,
              marketplace_id, profile_id, updated_at
       FROM sb_campaigns_list
       WHERE campaign_id = ? AND marketplace_id = ?
       LIMIT 1`,
      [campaignId, marketplaceId],
    );
    return rows[0] ?? null;
  },

  async bulkUpdateCampaignStates(
    dbName: string,
    updates: Array<{ campaign_id: string; state: string }>,
  ): Promise<void> {
    if (!updates.length) return;
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    await Promise.all(
      updates.map(({ campaign_id, state }) =>
        pool.query(
          `UPDATE all_campaign_list SET state = ?, updated_at = ? WHERE campaign_id = ?`,
          [state, now, campaign_id],
        ),
      ),
    );
  },

  async getAsinsForImageSync(
    dbName: string,
    marketplaceId: string,
    limit = 1000,
  ): Promise<string[]> {
    const pool = getTenantPool(dbName);
    // Cover advertised ASINs AND every catalog product (product_report_data) that isn't
    // yet "complete" — lacking a row with BOTH a non-empty image_url AND item_name.
    // Campaign creation lists not-yet-advertised products, whose images/titles would
    // otherwise never be fetched (the merchant-listings report has no image URLs, and
    // image-only rows have no title). Capped so the manual sync can't run unbounded.
    const cap = Math.max(1, Math.min(Number(limit) || 1000, 5000));
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT a.asin
       FROM (
         SELECT DISTINCT advertised_asin AS asin FROM sp_advertised_product_report WHERE marketplace_id = ?
         UNION
         SELECT DISTINCT asin1 AS asin FROM product_report_data WHERE marketplace_id = ?
       ) a
       LEFT JOIN product_report_data p
         ON p.asin1 = a.asin AND p.marketplace_id = ?
        AND p.image_url IS NOT NULL AND p.image_url <> ''
        AND p.item_name IS NOT NULL AND p.item_name <> ''
       WHERE a.asin IS NOT NULL AND a.asin <> '' AND p.asin1 IS NULL
       LIMIT ?`,
      [marketplaceId, marketplaceId, marketplaceId, cap],
    ).catch(() => [[] as RowDataPacket[], null]);
    return (rows as RowDataPacket[]).map(r => r['asin'] as string).filter(Boolean);
  },

  // Fill image/title/brand for one ASIN, without clobbering values already present
  // (e.g. the merchant-listings title). Inserts a minimal row if none exists yet.
  async upsertProductCatalogData(
    dbName: string,
    asin: string,
    marketplaceId: string,
    data: { imageUrl?: string; itemName?: string; brandName?: string },
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    const imageUrl = data.imageUrl ?? null;
    const itemName = data.itemName ?? null;
    const brandName = data.brandName ?? null;
    const [result] = await pool.query<import('mysql2/promise').ResultSetHeader>(
      `UPDATE product_report_data
          SET image_url  = COALESCE(NULLIF(image_url, ''),  ?),
              item_name  = COALESCE(NULLIF(item_name, ''),  ?),
              brand_name = COALESCE(NULLIF(brand_name, ''), ?),
              updated_at = ?
        WHERE asin1 = ? AND marketplace_id = ?`,
      [imageUrl, itemName, brandName, now, asin, marketplaceId],
    ).catch(() => [{ affectedRows: 0 } as import('mysql2/promise').ResultSetHeader]);
    if ((result as import('mysql2/promise').ResultSetHeader).affectedRows === 0) {
      await pool.query(
        `INSERT INTO product_report_data (asin1, marketplace_id, image_url, item_name, brand_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [asin, marketplaceId, imageUrl, itemName, brandName, now, now],
      ).catch(() => {});
    }
  },
};
