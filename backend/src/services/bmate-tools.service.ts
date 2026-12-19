/**
 * bmate-tools.service.ts
 *
 * What B Mate can look at and what it can change, for ONE seller account and marketplace.
 *
 *   READ tools run straight away and return compact JSON with real numbers from the account.
 *   WRITE tools never touch Amazon when the model calls them: `prepare` checks the request
 *   against the account and writes a plain-words summary; the change runs only when an admin
 *   presses Confirm (`execute`). They go through the same services as the app's own screens,
 *   so History, logs and local copies behave exactly as if the change were made by hand.
 *
 * UNITS: money is the marketplace's own currency; ACoS is a percent.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { maxBidResolver } from '../repositories/max-bid.repository.js';
import { advertisingService } from './advertising.service.js';
import { autopilotInsightsService } from './autopilot-insights.service.js';
import { autopilotRepository, type AutopilotPlanRow } from '../repositories/autopilot.repository.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import type { AutopilotSettings } from '../types/autopilot.types.js';
import { rulePresetService } from './rule-preset.service.js';
import { changeUndoService } from './change-undo.service.js';
import { autopilotService, flattenBuckets, normalizeAsins } from './autopilot.service.js';
import { changeEventRepository } from '../repositories/change-event.repository.js';
import { listPresetsForClient, getPresetByKey } from '../config/rule-presets.js';
import { noEmDash } from '../utils/plain-text.util.js';
import { currencySymbolFor, getMarketplaceById } from '../utils/marketplace.data.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { computeDaysOfStock } from '../utils/inventory-guard.util.js';
import { loadDailyUnitsByAsin, loadOutOfStockDates, loadStockByAsin, type StockReading } from '../repositories/inventory.repository.js';
import type { DailyUnitsRow } from '../utils/inventory-guard.util.js';
import { raceTimeout } from '../utils/timeout.util.js';
import { describeEvent, describeForTool } from './bmate-describe.js';
import { HISTORY_KINDS, isHistoryKind } from '../utils/history-kind.util.js';
import { offAmazonReachOf } from '../utils/off-amazon.util.js';
import { portfolioYmd } from '../utils/portfolio-budget.util.js';
import { contentFacts, termCoverage } from '../utils/listing-content.util.js';
import { listingContentService } from './listing-content.service.js';
import { returnsService } from './returns.service.js';
import { marketIntelService, MARKET_MAX_ASINS } from './market-intel.service.js';
import { harvestReviewService } from './harvest-review.service.js';
import { GRANULARITIES, MAX_BUCKETS, bucketCount, bucketSql, buildTrend, type Granularity, type RawBucket } from '../utils/metric-trend.util.js';
import { sdAudienceItems } from '../utils/campaign-create.util.js';
import { filterLive, liveCampaignsByIds, liveEnabledCampaigns, liveTargets, liveTargetsByIds, type LiveAdType, type LiveCampaign, type LiveTarget } from './bmate-live.service.js';
import { UNKNOWN_OUTCOME_PREFIX } from '../utils/amazon-retry.util.js';
import { attributionOf, combineCoverage, coverageOf, pageInfo, spWindowOf, type Coverage } from '../utils/bmate-data-quality.util.js';
import { spCols } from '../utils/attribution-window.util.js';
import { SEARCH_TERM_REPORT } from '../utils/targeting-report.util.js';
import { brandedSplit, matchTypeCompare, negativeImpact, ngramInsights, searchTermTrend, type NgramSort, type SearchTermAdType } from './search-insights.service.js';
import { organicVsPaid } from './product-insights.service.js';
import { budgetToday, type BudgetAdType } from './budget-today.service.js';
import { buildPpcAudit } from './ppc-audit.service.js';
import { periodFigures } from './period-compare.service.js';
import { profitService } from './profit.service.js';
import { asinSalesChange } from './product-insights.service.js';
import { salesHeatmapService } from './sales-heatmap.service.js';
import { compareKpis, comparisonPeriod, type CompareAgainst, type PeriodKpis } from '../utils/period-compare.util.js';
import { rollupHeatmap } from '../utils/sales-heatmap.util.js';
import type { PaceLevel } from '../utils/budget-pace.util.js';
import { normalizedSql } from '../repositories/keyword-entity.repository.js';
import { searchTermTargeting } from './search-term-targeting.service.js';
import { looksLikeTarget, targetLabel } from '../utils/target-label.util.js';
import { unadvertisedProductsService } from './unadvertised-products.service.js';
import { ymd } from '../utils/time.util.js';
import { round2 as r2, finiteOrNull } from '../utils/number.util.js';
import { PLACEMENT_PREDICATE } from '../utils/placement-cpc.util.js';
import { loadSkusByAsin } from '../repositories/product-sku.repository.js';

export interface ToolContext {
  userId: string;
  dbName: string;
  marketplaceId: string;
  /** Set by the chat loop: the admin and the conversation, for tools that start a task. */
  adminId?: number;
  conversationId?: number;
  /**
   * Set by the chat loop: a task started during the turn is handed back here and queued only
   * after the turn's reply is stored, so its result always lands BELOW that reply.
   */
  onTaskStarted?: (taskId: number, userId: number) => void;
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** read = look up now; write = propose a change; ask = put a choice in front of the admin. */
  kind: 'read' | 'write' | 'ask';
}

const DAY = 86_400_000;
const yesterday = (): string => ymd(new Date(Date.now() - DAY));
const daysAgo = (n: number): string => ymd(new Date(Date.now() - n * DAY));
const clampInt = (v: unknown, lo: number, hi: number, dflt: number): number => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const acos = (spend: number, sales: number): number | null => (sales > 0 ? r2((spend / sales) * 100) : null);
const marks = (n: number): string => new Array(n).fill('?').join(',');

/** A refusal the model should read and explain, not an error. */
export class ToolRefused extends Error {}

const isYmd = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const MAX_RANGE_DAYS = 730;

/**
 * The period a read covers: an exact start_date/end_date range, or the last `days` days
 * ending yesterday. Pure, for the tests. Report data runs to yesterday, so `to` never
 * goes past it.
 */
export function periodOf(a: Record<string, unknown>, today: Date = new Date()): { from: string; to: string; label: string } {
  const y = ymd(new Date(today.getTime() - DAY));
  if (a['start_date'] != null || a['end_date'] != null) {
    if (a['start_date'] != null && !isYmd(a['start_date'])) throw new ToolRefused('start_date must be a date like 2026-09-01.');
    if (a['end_date'] != null && !isYmd(a['end_date'])) throw new ToolRefused('end_date must be a date like 2026-09-30.');
    let to = (a['end_date'] as string | undefined) ?? y;
    if (to > y) to = y;
    const from = (a['start_date'] as string | undefined) ?? ymd(new Date(Date.parse(to) - 29 * DAY));
    if (from > to) throw new ToolRefused('The start date is after the end date (data runs to yesterday).');
    if ((Date.parse(to) - Date.parse(from)) / DAY + 1 > MAX_RANGE_DAYS) throw new ToolRefused('Pick a range of at most 2 years.');
    return { from, to, label: `${from} to ${to}` };
  }
  const days = clampInt(a['days'], 1, MAX_RANGE_DAYS, 30);
  const from = ymd(new Date(today.getTime() - days * DAY));
  return { from, to: y, label: `${from} to ${y}` };
}

const boundsCache = new Map<string, { at: number; first: string | null; last: string | null }>();
const asDay = (d: unknown): string | null => (d == null ? null : d instanceof Date ? ymd(d) : String(d).slice(0, 10));
/** One page of a ranked list holds at most this many rows; `offset` pages further, up to MAX_OFFSET. */
const PAGE_MAX = 50;
const MAX_OFFSET = 5000;

/**
 * Coverage of one report table for a period: first and newest report day stored (cached ten
 * minutes per table) and how many days of the period have rows. Read from the table itself,
 * no extra API call. A table that cannot be read gives "unknown", never "no data".
 * `countDays` is off for sources where a day without rows is normal (orders).
 */
async function sourceCoverage(ctx: ToolContext, table: string, per: { from: string; to: string }, o: { dateCol?: string; label?: string; countDays?: boolean } = {}): Promise<Coverage> {
  const col = o.dateCol ?? 'report_date';
  const label = o.label ?? table;
  const key = `${ctx.dbName}|${ctx.marketplaceId}|${table}`;
  let hit = boundsCache.get(key);
  if (!hit || Date.now() - hit.at > 600_000) {
    // Formatted by MySQL: mysql2 returns a DATE as local midnight, so reading it back with
    // toISOString() on a server not on UTC lands on the day before.
    const res = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
      `SELECT DATE_FORMAT(MIN(${col}), '%Y-%m-%d') AS f, DATE_FORMAT(MAX(${col}), '%Y-%m-%d') AS l FROM \`${table}\` WHERE marketplace_id = ?`, [ctx.marketplaceId],
    ).catch(() => null);
    if (!res) {
      return {
        source: label, requested: { from: per.from, to: per.to, days: Math.round((Date.parse(per.to) - Date.parse(per.from)) / DAY) + 1 },
        available: null, days_with_data: null, missing_days: null, gap_days: null, complete: false, data_through: null, stale: null,
        note: `The ${label} data could not be read, so its coverage and freshness are unknown.`,
      };
    }
    const r0 = (res[0] as RowDataPacket[])[0];
    hit = { at: Date.now(), first: asDay(r0?.['f']), last: asDay(r0?.['l']) };
    boundsCache.set(key, hit);
  }
  let days: number | null = null;
  if (o.countDays !== false && hit.first) {
    const res = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
      `SELECT COUNT(DISTINCT DATE(${col})) AS d FROM \`${table}\` WHERE marketplace_id = ? AND ${col} >= ? AND ${col} < DATE_ADD(?, INTERVAL 1 DAY)`,
      [ctx.marketplaceId, per.from, per.to],
    ).catch(() => null);
    days = res ? Number((res[0] as RowDataPacket[])[0]?.['d'] ?? 0) : null;
  }
  return coverageOf(label, per, hit.first, hit.last, days, new Date(), o.countDays !== false);
}

/** The old coverage fields (data_available_from / data_note) plus the full `coverage` block. */
function coverageFields(c: Coverage, per: { from: string }): Record<string, unknown> {
  const legacy = !c.available ? { data_note: c.note ?? 'This account has no data of this kind yet.' }
    : c.available.from > per.from ? { data_available_from: c.available.from, data_note: `Data starts on ${c.available.from}; nothing exists before that, which is not the same as no sales.` }
      : {};
  return { ...legacy, coverage: c };
}

async function coverage(ctx: ToolContext, table: string, per: { from: string; to: string }, dateCol = 'report_date'): Promise<Record<string, unknown>> {
  return coverageFields(await sourceCoverage(ctx, table, per, { dateCol, countDays: dateCol === 'report_date' }), per);
}

/** True when a coverage() answer shows stored rows somewhere inside `per`. */
function periodHasData(cov: Record<string, unknown>, per: { from: string; to: string }): boolean {
  const c = cov['coverage'] as Coverage | undefined;
  const from = c?.available?.from, through = c?.available?.through;
  return !!from && !!through && from <= per.to && through >= per.from;
}

/** A row's sales: null when the report carried no figure at all (not the same as 0). */
const salesOf = (v: unknown): number | null => (v == null ? null : r2(Number(v)));
const acosOrNull = (spend: number, sales: number | null): number | null => (sales == null ? null : acos(spend, sales));

/** Sums of every matching row (not just the page), so totals stay account-wide. */
const totalsOf = (r: RowDataPacket | undefined) => ({
  rows: Number(r?.['n'] ?? 0), spend: r2(Number(r?.['spend'] ?? 0)),
  sales: r?.['sales'] == null ? null : r2(Number(r['sales'])), orders: Number(r?.['orders'] ?? 0), clicks: Number(r?.['clicks'] ?? 0),
  rows_without_sales_figure: Number(r?.['no_sales'] ?? 0),
});

/** Where each ad type keeps its keyword and target numbers. */
const KEYWORD_REPORTS: Record<string, { table: string; id: string; sales: string; orders: string; label: string; type: string }> = {
  // SP sales/orders are swapped for the requested attribution window (spCols) at query time.
  SP: { table: 'sp_targeting_report', id: 'keyword_id', sales: 'sales7d', orders: 'purchases7d', label: 'NULL', type: 'SPONSORED_PRODUCTS' },
  SB: {
    table: 'sb_targeting_report', id: "COALESCE(NULLIF(keyword_id, ''), NULLIF(targeting_id, ''))", sales: 'sales', orders: 'purchases',
    label: "MAX(COALESCE(NULLIF(keyword_text, ''), NULLIF(targeting_text, ''), NULLIF(targeting_expression, '')))", type: 'SPONSORED_BRANDS',
  },
  SD: {
    table: 'sd_targeting_report', id: "NULLIF(targeting_id, '')", sales: 'sales', orders: 'purchases',
    label: "MAX(COALESCE(NULLIF(targeting_text, ''), NULLIF(targeting_expression, '')))", type: 'SPONSORED_DISPLAY',
  },
};

/** The reports export_report can build, mapped to report-export.service slugs and their tables. */
export const EXPORTS: Record<string, { slug: string; table: string; label: string; dated: boolean; /** Built by its own service (a review, not a table dump). */ computed?: boolean }> = {
  sp_campaigns:          { slug: 'sp-campaigns-report-export',          table: 'sp_campaigns_report',          label: 'Sponsored Products campaigns', dated: true },
  sp_keywords_targets:   { slug: 'sp-targeting-report-export',          table: 'sp_targeting_report',          label: 'Sponsored Products keywords and targets', dated: true },
  sp_search_terms:       { slug: 'sp-search-term-report-export',        table: 'sp_search_term_report',        label: 'Sponsored Products search terms', dated: true },
  sp_advertised_products:{ slug: 'sp-advertised-product-report-export', table: 'sp_advertised_product_report', label: 'Sponsored Products advertised products', dated: true },
  sp_placements:         { slug: 'sp-campaign-placement-report-export', table: 'sp_campaign_placement_report', label: 'Sponsored Products placements', dated: true },
  sb_campaigns:          { slug: 'sb-campaigns-report-export',          table: 'sb_campaigns_report',          label: 'Sponsored Brands campaigns', dated: true },
  sd_campaigns:          { slug: 'sd-campaigns-report-export',          table: 'sd_campaigns_report',          label: 'Sponsored Display campaigns', dated: true },
  products:              { slug: 'product-report-export',               table: 'product_report_data',          label: 'Product list', dated: false },
  harvest_review:        { slug: 'harvest-review-export',               table: 'sp_search_term_report',        label: 'Harvesting review: Sponsored Products search terms that sold, and whether a keyword for them exists', dated: true, computed: true },
};

// ─── definitions ─────────────────────────────────────────────────────────────

const daysParam = { type: 'integer', minimum: 1, maximum: 730, description: 'How many days back, ending yesterday. Default 30. Ignored when start_date or end_date is given.' };
const startDateParam = { type: 'string', description: 'YYYY-MM-DD. Use with end_date for an exact range (e.g. a calendar month).' };
const endDateParam = { type: 'string', description: 'YYYY-MM-DD, at most yesterday. Defaults to yesterday.' };
const attributionParam = { type: 'string', enum: ['7d', '14d'], description: 'Sponsored Products sales/orders window. Default 7d (the Ads console for sellers). Sponsored Brands is always 14-day; Sponsored Display has one figure.' };
const offsetParam = { type: 'integer', minimum: 0, maximum: 5000, description: 'Skip this many rows (paging). The result says total_matching and next_offset.' };
/** Harvesting an ASIN search term: block the targeted ASINs where the search term came from. */
const negateInSourceParam = {
  type: 'object',
  description: 'The campaign the ASIN search term came from (often the automatic one): the targeted ASINs are blocked there as negative product targets, only once the targets were added. ad_group_id left out = every ad group of that campaign.',
  properties: { campaign_id: { type: 'string' }, ad_group_id: { type: 'string' } },
  required: ['campaign_id'], additionalProperties: false,
};

export const BMATE_TOOLS: ToolDef[] = [
  {
    kind: 'ask', name: 'ask_admin',
    description: 'Ask the admin ONE question with 2 to 4 clickable options. Use this instead of writing a question in your reply whenever you need the admin to choose or confirm something (which campaign, how much, which match type, yes or no). Build the options from the account data. The admin can also type their own answer. After calling this, stop and wait for the answer.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Short and clear, ending with a question mark.' },
        options: {
          type: 'array', minItems: 2, maxItems: 4,
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: '1 to 6 words.' },
              description: { type: 'string', description: 'Optional: what choosing this means, with the key number.' },
            },
            required: ['label'], additionalProperties: false,
          },
        },
        multi_select: { type: 'boolean', description: 'True when the admin may pick more than one.' },
      },
      required: ['question', 'options'], additionalProperties: false,
    },
  },
  {
    kind: 'ask', name: 'pick_products',
    description: 'Ask the admin to pick products, shown as a searchable list of EVERY product with pictures, title, ASIN and SKU. Use it whenever the admin must choose products: for a new campaign (source catalog: every product in the store, like the manual campaign page) or for Autopilot (source advertised). Never list products as ask_admin options. Their answer comes back as "All products" or "Products: <ASINs>". After calling this, stop and wait.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Short and clear, ending with a question mark.' },
        source: { type: 'string', enum: ['catalog', 'advertised'], description: 'catalog = every product in the store (new campaigns); advertised = products already in ads (Autopilot). Default catalog.' },
      },
      required: ['question'], additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'account_overview',
    description: 'The account at a glance: seller name, plan status, connected marketplaces, total store sales in the last 30 days, ad KPIs (this month, last 30 days vs the 30 before), Autopilot status and AI strategies. Call this first when you need context.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    kind: 'read', name: 'list_campaigns',
    description: 'Campaigns with their numbers over a period. Use to find best or worst campaigns, or a campaign id by name.',
    parameters: {
      type: 'object',
      properties: {
        days: daysParam, start_date: startDateParam, end_date: endDateParam,
        sort_by: { type: 'string', enum: ['spend', 'sales', 'acos', 'orders', 'roas'], description: 'Default spend.' },
        order: { type: 'string', enum: ['desc', 'asc'] },
        name_contains: { type: 'string' },
        campaign_id: { type: 'string', description: 'Only this campaign.' },
        include_settings: { type: 'boolean', description: 'Add each campaign\'s settings: bidding strategy, budget type, start and end date, portfolio, placement adjustments % and off-Amazon reach (Sponsored Products), delivery status. From the last daily sync, not live. Use it for "what are the settings of this campaign".' },
        ad_type: { type: 'string', enum: ['SP', 'SB', 'SD'] },
        state: { type: 'string', enum: ['ENABLED', 'PAUSED'] },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        offset: offsetParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_keywords',
    description: 'Keywords and targets with their current bid and numbers, for Sponsored Products (default), Sponsored Brands or Sponsored Display. Filter by campaign, text, only those with spend but no sales, at most N orders, at least N clicks, or a cost per click well above the account average (for "expensive keywords with almost no orders": cpc_above_average 1.5, max_orders 1, min_clicks 10). Returns keyword_id needed for bid changes.',
    parameters: {
      type: 'object',
      properties: {
        ad_type: { type: 'string', enum: ['SP', 'SB', 'SD'], description: 'Default SP.' },
        days: daysParam, start_date: startDateParam, end_date: endDateParam,
        campaign_id: { type: 'string' },
        text_contains: { type: 'string' },
        only_no_sales: { type: 'boolean', description: 'Only keywords that spent money without a sale.' },
        max_orders: { type: 'integer', minimum: 0, description: 'Only keywords with at most this many orders.' },
        min_clicks: { type: 'integer', minimum: 1, description: 'Only keywords with at least this many clicks.' },
        cpc_above_average: { type: 'number', minimum: 1, maximum: 10, description: 'Only keywords whose cost per click is at least this multiple of the account average for this ad type and period (1.5 = 50% above).' },
        sort_by: { type: 'string', enum: ['spend', 'sales', 'acos', 'orders', 'clicks', 'cpc'] },
        order: { type: 'string', enum: ['desc', 'asc'] },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        offset: offsetParam,
        attribution: attributionParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'live_keywords',
    description: 'Keywords and targets read LIVE from Amazon right now: every one (auto targeting groups close-match / loose-match / substitutes / complements included, even with no clicks), with its current on/off state and bid. Use it for anything about current bids or states: "bids above X", "all auto groups", "every enabled keyword in campaign Y", and before proposing bid or on/off changes. bid_above is strictly greater (25p is not above 25p). Without campaign_id it reads the whole account for that ad type.',
    parameters: {
      type: 'object',
      properties: {
        ad_type: { type: 'string', enum: ['SP', 'SB', 'SD'], description: 'Default SP.' },
        campaign_id: { type: 'string' },
        state: { type: 'string', enum: ['ENABLED', 'PAUSED', 'ALL'], description: 'Default ALL.' },
        bid_above: { type: 'number', description: 'Only bids strictly greater than this.' },
        bid_below: { type: 'number', description: 'Only bids strictly lower than this.' },
        only_enabled_campaigns: { type: 'boolean', description: 'Only in campaigns that are enabled on Amazon right now.' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'keyword_ideas',
    description: "Keywords to target in a new MANUAL Sponsored Products campaign for chosen products (asins) or all_products: Amazon's own suggestions for those products plus search terms that already sold in this account (plus Google search volume, trend and new ideas when Google Keyword Planner is connected), with ones already running, negatives, and searches made to read rather than buy left out, chosen for relevance, each with a match type and a suggested bid. Similar products are grouped (one ad group or campaign per group). With many groups it starts a background task whose result is posted in this chat (then pass task_id and group to get one group's keywords and products). Changes nothing.",
    parameters: {
      type: 'object',
      properties: {
        asins: { type: 'array', items: { type: 'string' }, maxItems: 1000 },
        all_products: { type: 'boolean', description: 'Every active product.' },
        task_id: { type: 'integer', description: 'A finished keyword task, with group.' },
        group: { type: 'integer', minimum: 1, description: 'The group number in that task.' },
        limit: { type: 'integer', minimum: 1, maximum: 40, description: 'Keywords per group, default 25.' },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'start_performance_analysis',
    description: 'Start a background analysis of this account\'s advertising over a period: spend and sales, campaigns spending with no sales, wasted keywords and search terms, best sellers, and recommendations, plus one pause card for keywords with 10+ clicks and no sale (it waits for Confirm). Use it when the admin asks to analyse performance over a period and recommend actions. It returns at once with a task id; the result arrives later as a message in this chat. Changes nothing.',
    parameters: {
      type: 'object',
      properties: { days: daysParam, start_date: startDateParam, end_date: endDateParam },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_search_terms',
    description: 'What shoppers actually searched, with spend and sales, for Sponsored Products (default) or Sponsored Brands (Sponsored Display has no search terms). Use only_no_sales for wasted spend. Use only_converting with sort_by sales to find terms that sell; each converting term then says whether a keyword with that text already exists (targeting.status: already_targeted, not_found, or unknown when the keyword list cannot prove it). Never call a term untargeted unless its status is not_found.',
    parameters: {
      type: 'object',
      properties: {
        ad_type: { type: 'string', enum: ['SP', 'SB'], description: 'Default SP.' },
        days: daysParam, start_date: startDateParam, end_date: endDateParam,
        only_no_sales: { type: 'boolean' },
        only_converting: { type: 'boolean', description: 'Only terms with at least one order.' },
        check_targeting: { type: 'boolean', description: 'Say whether a keyword with the text exists. Default true with only_converting.' },
        sort_by: { type: 'string', enum: ['spend', 'sales', 'orders', 'clicks', 'acos'], description: 'Default spend.' },
        order: { type: 'string', enum: ['desc', 'asc'] },
        campaign_id: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        offset: offsetParam,
        attribution: attributionParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'search_term_ngrams',
    description: 'N-gram analysis: the single words, word pairs and triples inside every search term of the period, with their spend, sales, orders and ACoS summed across all the terms they appear in (SP and SB together by default). Use it to find words that waste money across many terms (only_wasted: no order in any term, past the account own click threshold, in 2+ terms: negative phrase candidates) and words that sell. The answer carries wasted_terms_total, the money those wasted words cost across their distinct search terms (the saving if all were blocked). A term adds to each of its grams, so gram totals overlap: never add grams together. ASIN search terms are left out.',
    parameters: {
      type: 'object',
      properties: {
        ad_type: { type: 'string', enum: ['SP', 'SB', 'ALL'], description: 'Default ALL (SP and SB). Sponsored Display has no search terms.' },
        days: daysParam, start_date: startDateParam, end_date: endDateParam,
        size: { type: 'integer', enum: [1, 2, 3], description: 'Only single words (1), pairs (2) or triples (3). Default all three.' },
        only_wasted: { type: 'boolean', description: 'Only grams with no order, past the waste threshold, in 2+ terms.' },
        contains: { type: 'string', description: 'Only grams containing this text.' },
        sort_by: { type: 'string', enum: ['spend', 'sales', 'orders', 'acos'], description: 'Default spend.' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        offset: offsetParam,
        attribution: attributionParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'branded_split',
    description: 'Branded vs non-branded search terms: spend, sales, orders and ACoS of the search terms that hold the seller brand name (or target their own ASIN) against all the others, with each side share of search-term spend and sales and its top terms. Brand names come from the listings; pass extra_brands for names they do not carry (a sub-brand, a misspelling). SP and SB together by default.',
    parameters: {
      type: 'object',
      properties: {
        ad_type: { type: 'string', enum: ['SP', 'SB', 'ALL'], description: 'Default ALL (SP and SB).' },
        days: daysParam, start_date: startDateParam, end_date: endDateParam,
        extra_brands: { type: 'string', description: 'More brand names, comma separated.' },
        top: { type: 'integer', minimum: 0, maximum: 25, description: 'Top terms per side by spend. Default 10.' },
        attribution: attributionParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'search_term_trend',
    description: 'Search terms month by month: spend, sales, orders, clicks, ACoS and conversion rate per calendar month for chosen terms (terms) or the period top terms by spend, with the month total of every search term beside them. The last month is marked partial when it is not over. Use it for "how did this term do over the last months" or seasonality. SP and SB together by default.',
    parameters: {
      type: 'object',
      properties: {
        ad_type: { type: 'string', enum: ['SP', 'SB', 'ALL'], description: 'Default ALL (SP and SB).' },
        terms: { type: 'array', items: { type: 'string' }, maxItems: 10, description: 'Search terms to follow. Left out = the top terms by spend.' },
        months: { type: 'integer', minimum: 2, maximum: 18, description: 'Calendar months ending with the end_date month. Default 6.' },
        end_date: endDateParam,
        top: { type: 'integer', minimum: 1, maximum: 10, description: 'How many top terms when terms is left out. Default 5.' },
        attribution: attributionParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'match_type_compare',
    description: 'Sponsored Products keywords and targets compared by how they match: exact, phrase and broad keywords, product (ASIN) targets, category targets and each automatic group (close match, loose match, substitutes, complements), with spend, sales, orders, CPC, CTR, conversion rate, ACoS, ROAS and share of spend. Optionally for one campaign.',
    parameters: {
      type: 'object',
      properties: {
        days: daysParam, start_date: startDateParam, end_date: endDateParam,
        campaign_id: { type: 'string' },
        attribution: attributionParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'profit_by_asin',
    description: 'Profit after ads per product and for the account: store sales minus the seller unit cost (COGS) times units, minus Sponsored Products spend of that product, minus Amazon fees only when fee_pct is given (an estimate; Bid Bison has no Amazon fee data). Sponsored Brands and Display spend is taken off at account level only. Compared with the period before (a month-to-date period with the same days of last month). only=losing lists products that lose money after ads, only=missing_cogs lists products with sales but no unit cost (no profit is shown for them, and no account profit while any is missing). Unit costs are entered on the Profit page.',
    parameters: {
      type: 'object',
      properties: {
        days: daysParam, start_date: startDateParam, end_date: endDateParam,
        fee_pct: { type: 'number', minimum: 1, maximum: 60, description: 'Average Amazon fee as % of sales, for an estimate. Leave out unless the admin gives it.' },
        only: { type: 'string', enum: ['losing', 'missing_cogs'] },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        offset: offsetParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'compare_periods',
    description: 'Compare a period with the same dates last year (default) or with the period just before it: ad spend, ad sales, ad orders, ACoS, store sales and TACoS side by side, also per ad type (SP, SB, SD), with the change of each. Use for "this November vs last November", "this week vs the same week last year", "last week vs the week before". Says when the earlier period has no stored data, which is not the same as zero sales.',
    parameters: {
      type: 'object',
      properties: {
        days: daysParam, start_date: startDateParam, end_date: endDateParam,
        against: { type: 'string', enum: ['last_year', 'previous_period'], description: 'Default last_year.' },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'asin_sales_change',
    description: 'Why one product sold more or less: its store sales, units, average price, Sponsored Products spend, ad sales, impressions and clicks, out-of-stock days and sales without ads in the period against the earlier period of the same length (or the same dates last year), with the likely reasons (stock-out, ads cut or stopped, ads shown less, price change, organic sales). It names what changed; it does not prove the cause.',
    parameters: {
      type: 'object',
      properties: {
        asin: { type: 'string', description: 'The product ASIN.' },
        days: daysParam, start_date: startDateParam, end_date: endDateParam,
        against: { type: 'string', enum: ['previous_period', 'last_year'], description: 'Default previous_period.' },
        attribution: attributionParam,
      },
      required: ['asin'],
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'metric_trend',
    description: 'Ad numbers over time, grouped by day, week (Monday to Sunday) or month: spend, sales, orders, clicks, impressions, ACoS, ROAS, CPC, CTR and conversion rate for each bucket, all ad types together by default or one ad type, optionally one campaign. Use it for "how did spend and ACoS move week by week over 3 months", "is ACoS getting better", "which month was best". Ratios are worked out from the summed figures of each bucket. A bucket marked partial (cut by the period, or with report days missing) must not be compared with whole ones; vs_previous compares only whole buckets. Default grouping: day for up to 31 days, week up to about 6 months, else month. For totals of one period use compare_periods; for store sales and TACoS use sales_summary.',
    parameters: {
      type: 'object',
      properties: {
        days: daysParam, start_date: startDateParam, end_date: endDateParam,
        group_by: { type: 'string', enum: ['day', 'week', 'month'], description: 'Default depends on the period length.' },
        ad_type: { type: 'string', enum: ['SP', 'SB', 'SD'], description: 'Default all three together.' },
        campaign_id: { type: 'string' },
        metrics: {
          type: 'array', items: { type: 'string', enum: ['spend', 'sales', 'orders', 'clicks', 'impressions', 'acos', 'roas', 'cpc', 'ctr', 'cvr'] },
          description: 'Only these columns. Default all.',
        },
        attribution: attributionParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'hourly_performance',
    description: 'Performance by hour of day and by day of week in the marketplace local time: sales and orders per hour and per weekday, with ad cost and ACoS when the hourly ad data (Amazon Marketing Stream) exists, and the busiest slots. Without hourly ad data it uses order times (sales and orders only). Optional campaign_ids limit it to those campaigns.',
    parameters: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 14, maximum: 90, description: 'Default 60.' },
        campaign_ids: { type: 'array', items: { type: 'string' }, maxItems: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'ppc_audit',
    description: 'A full PPC audit of the account in one read: ad spend, sales and ACoS against the period before, TACoS, wasted search-term spend (terms with enough clicks and no order), branded vs non-branded terms, Sponsored Products match types, organic vs paid sales, budgets running out today, the top and the worst-ACoS campaigns, and a list of findings with what to do. Use for "audit my account", "what is wrong with my ads", "where am I wasting money". Default period: the last 30 days. The same audit is a PDF on the Dashboard.',
    parameters: { type: 'object', properties: { days: daysParam, start_date: startDateParam, end_date: endDateParam }, additionalProperties: false },
  },
  {
    kind: 'read', name: 'budget_today',
    description: 'Live budgets today, read from Amazon now: for each enabled campaign, the share of its daily budget spent so far in the local day of the marketplace, and whether it is out of budget, will run out before midnight at the pace so far (with the time), near it (80%+), on pace, or has spent nothing. Also portfolios with a monthly or date-range budget cap and how much of it is used (report spend so far plus today). Use for "which campaigns are out of budget", "will anything run out today", "portfolio budgets". A read only.',
    parameters: {
      type: 'object',
      properties: {
        ad_types: { type: 'array', items: { type: 'string', enum: ['SP', 'SB', 'SD'] }, description: 'Default all three.' },
        levels: { type: 'array', items: { type: 'string', enum: ['out', 'will_run_out', 'near', 'ok', 'idle'] }, description: 'Only campaigns at these levels. Default all.' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        offset: offsetParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'organic_vs_paid',
    description: 'Organic vs paid sales per ASIN: the store sales of each product (orders report, the dashboard Total Sales rule), the ad sales credited to that same product, and the organic rest, with the paid share. Paid = Sponsored Products same-SKU sales, plus SP sales of other SKUs credited to the product bought and Sponsored Brands purchased-product sales when those reports are stored (paid_sources says which). Sponsored Display is not counted (no per-product sales stored). paid_above_total = ad-credited sales above the store sales (timing between click date and order date).',
    parameters: {
      type: 'object',
      properties: {
        days: daysParam, start_date: startDateParam, end_date: endDateParam,
        asins: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'Only these products.' },
        sort_by: { type: 'string', enum: ['total', 'paid', 'organic', 'paid_share'], description: 'Default total.' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        offset: offsetParam,
        attribution: attributionParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_products',
    description: 'Products with Sponsored Products ad activity in the period (ASIN, name, SKU, ad spend, ad sales), best sellers first. Pages with offset (result.next_offset). It does NOT list products without ad activity: for "products not in any campaign" use products_without_ads.',
    parameters: {
      type: 'object',
      properties: { days: daysParam, start_date: startDateParam, end_date: endDateParam, name_contains: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 }, offset: offsetParam, attribution: attributionParam },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'products_without_ads',
    description: 'Products with stock that are not advertised, worked out exactly like the Dashboard popup "products with stock and no campaign" (same list): active listings with fulfillable stock and no product ad at all on Amazon (read live; not even a paused or archived one, in SP, SD or SB). scope no_ad_at_all (default, the popup) or no_running_campaign (also products whose ads are all paused or archived). min_units / max_units filter on units in stock. ALWAYS use this for "not advertised", "not in any campaign", "no product ad" questions.',
    parameters: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['no_running_campaign', 'no_ad_at_all'] },
        min_units: { type: 'integer', minimum: 0 },
        max_units: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        offset: offsetParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_ad_groups',
    description: 'Ad groups of one campaign, with ids. Needed before adding keywords or negatives.',
    parameters: { type: 'object', properties: { campaign_id: { type: 'string' } }, required: ['campaign_id'], additionalProperties: false },
  },
  {
    kind: 'read', name: 'recent_changes',
    description: 'Changes made to this account (by the seller, rules, Autopilot, Amazon console), newest first. With no filter: the latest 30 changes, one card per thing, each with can_undo and what it did. With days, start_date, end_date, kind or who: EVERY change in that period, one row per change (for "all the budget changes this month": kind budget, start_date the 1st of the month), paged with offset. Each answer says has_more and next_offset. Dates here may be today (changes are live, unlike reports). Filtered rows have no can_undo: for an undo look the change up without filters.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Without filters at most 30. Default 15 (30 with filters).' },
        days: { type: 'integer', minimum: 1, maximum: 365, description: 'The last N days including today.' },
        start_date: startDateParam,
        end_date: { type: 'string', description: 'YYYY-MM-DD, may be today. Defaults to today.' },
        kind: { type: 'string', enum: [...HISTORY_KINDS], description: 'Type of change: bid, budget, added (keywords, targets, campaigns), negative (blocked terms), state (on/off), placement, strategy (AI strategies and rules), schedule (day parting), other.' },
        who: { type: 'string', enum: ['all', 'you', 'auto', 'autopilot', 'outside'], description: 'you = the seller or an admin, auto = rules and AI strategies, autopilot = Autopilot, outside = made on Amazon, not by Bid Bison.' },
        offset: offsetParam,
      },
      additionalProperties: false,
    },
  },
  // ── changes: each one only PROPOSES; the admin confirms on screen ──────────
  {
    kind: 'write', name: 'change_keyword_bids',
    description: 'Propose new bids for keywords or targets (by keyword_id from list_keywords). For "raise/lower by X%" give change_percent (e.g. -20) and let the tool do the maths; give new_bid only for an exact amount. Creates a confirmation card; nothing changes until the admin confirms.',
    parameters: {
      type: 'object',
      properties: {
        updates: {
          type: 'array', minItems: 1, maxItems: 100,
          items: {
            type: 'object',
            properties: {
              keyword_id: { type: 'string' },
              change_percent: { type: 'number', description: 'Relative change, e.g. -20 for 20% lower, 10 for 10% higher. Applied to the current bid.' },
              new_bid: { type: 'number', description: 'An exact amount instead of change_percent.' },
            },
            required: ['keyword_id'], additionalProperties: false,
          },
        },
        reason: { type: 'string', description: 'One sentence: why.' },
      },
      required: ['updates'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'pause_or_enable_keywords',
    description: 'Propose pausing or turning on keywords or targets. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        keyword_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 },
        state: { type: 'string', enum: ['PAUSED', 'ENABLED'] },
        reason: { type: 'string' },
      },
      required: ['keyword_ids', 'state'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'change_campaign',
    description: 'Propose a new daily budget and/or pausing/enabling a campaign. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        daily_budget: { type: 'number' },
        state: { type: 'string', enum: ['PAUSED', 'ENABLED'] },
        reason: { type: 'string' },
      },
      required: ['campaign_id'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'create_sd_campaign',
    description: 'Propose a new Sponsored Display campaign for chosen products (ASINs, max 100). goal: page_visits (cost per click, default), conversions (cost per click) or reach (cost per 1,000 viewable impressions). who: related_pages (shown on similar product pages, default) or past_shoppers (shoppers who viewed your products in the last 30 days or bought them in the last year). daily_budget and default_bid must be what the admin chose; the bid must be under half the budget. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_name: { type: 'string' },
        asins: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 },
        daily_budget: { type: 'number' },
        default_bid: { type: 'number' },
        goal: { type: 'string', enum: ['page_visits', 'conversions', 'reach'] },
        who: { type: 'string', enum: ['related_pages', 'past_shoppers'] },
      },
      required: ['campaign_name', 'asins', 'daily_budget', 'default_bid'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'create_bid_rule',
    description: 'Propose a NEW Rule Book rule that changes Sponsored Products keyword bids when conditions hold, e.g. "lower bids 20% on keywords with ACoS over 40% and at least 10 clicks in the last 14 days". Created switched OFF; run_rule_now with test shows what it would do, switch_automation turns it on. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        campaign_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 200 },
        conditions: {
          type: 'array', minItems: 1, maxItems: 4,
          items: {
            type: 'object',
            properties: {
              metric: { type: 'string', enum: ['acos', 'roas', 'spend', 'sales', 'clicks', 'orders', 'impressions', 'cpc', 'ctr', 'cvr'] },
              operator: { type: 'string', enum: ['>', '>=', '<', '<=', '='] },
              value: { type: 'number', description: 'Percent for acos, ctr, cvr (40 = 40%); money for spend, sales, cpc.' },
            },
            required: ['metric', 'operator', 'value'], additionalProperties: false,
          },
        },
        lookback_days: { type: 'integer', enum: [7, 14, 30, 60], description: 'Days of data the conditions look at. Default 14.' },
        action: { type: 'string', enum: ['raise_percent', 'lower_percent', 'raise_amount', 'lower_amount', 'set_bid'] },
        amount: { type: 'number', description: 'The percent or money amount for the action.' },
        limit: { type: 'number', description: 'Highest bid when raising, lowest bid when lowering. Required.' },
        run_daily: { type: 'boolean', description: 'Check every day once switched on (default true); false = only when run by hand.' },
      },
      required: ['name', 'campaign_ids', 'conditions', 'action', 'amount', 'limit'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'create_dayparting_schedule',
    description: 'Propose a NEW day-parting schedule: raise or lower Sponsored Products bids by a percent on chosen days and hours (marketplace local time), every other hour unchanged. It is created switched OFF; switch_automation turns it on. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        campaign_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50 },
        days: { type: 'array', items: { type: 'string', enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] }, description: 'Default every day.' },
        from_hour: { type: 'integer', minimum: 0, maximum: 23, description: 'First hour changed, 0-23.' },
        to_hour: { type: 'integer', minimum: 1, maximum: 24, description: 'Hour it stops (exclusive), 1-24. 18 to 22 means 18:00 to 21:59.' },
        change_percent: { type: 'number', description: 'Bid change in those hours, e.g. 30 for +30%, -50 for -50%. Between -90 and +200.' },
      },
      required: ['name', 'campaign_ids', 'from_hour', 'to_hour', 'change_percent'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'archive_campaigns',
    description: 'Propose ARCHIVING campaigns (up to 20): they stop for good and cannot be turned on again; Amazon keeps them for reports. Only when the admin asks to archive or remove campaigns; to stop one for now, use change_campaign with PAUSED. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: { campaign_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 } },
      required: ['campaign_ids'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'create_sp_campaign',
    description: 'Propose a new Sponsored Products campaign with one ad group. MANUAL needs keywords OR product_targets (product targeting: ASINs or categories), never both (Amazon allows one kind per ad group); AUTO needs none. Products are ASINs from list_products: several products ("all products") go into ONE campaign via the asins list, unless the admin asked for a campaign per product. daily_budget and default_bid must be what the admin chose (ask first). Harvesting an ASIN search term: product_targets with that ASIN plus negate_in_source (the campaign it came from), in this one card. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_name: { type: 'string' },
        daily_budget: { type: 'number' },
        targeting_type: { type: 'string', enum: ['MANUAL', 'AUTO'] },
        default_bid: { type: 'number' },
        asins: { type: 'array', items: { type: 'string' }, maxItems: 1000, description: 'Chosen ASINs. Leave empty with all_products.' },
        all_products: { type: 'boolean', description: 'True when the admin wants all products: every active product with a SKU is added (Amazon allows up to 1,000 per ad group).' },
        keywords: {
          type: 'array', maxItems: 200,
          items: {
            type: 'object',
            properties: {
              text: { type: 'string' },
              match_type: { type: 'string', enum: ['EXACT', 'PHRASE', 'BROAD'] },
              bid: { type: 'number' },
            },
            required: ['text', 'match_type'], additionalProperties: false,
          },
        },
        negative_keywords: { type: 'array', items: { type: 'string' }, maxItems: 200 },
        negative_match_type: { type: 'string', enum: ['EXACT', 'PHRASE'], description: 'For negative_keywords. PHRASE blocks every search containing the words (e.g. "king" blocks "king size topper"); EXACT only that exact search. Default EXACT.' },
        negatives_level: { type: 'string', enum: ['ad_group', 'campaign'], description: 'Where negative_keywords go. Default ad_group (the campaign has one ad group, so both block the same searches).' },
        auto_groups: {
          type: 'array', maxItems: 4,
          description: 'AUTO only: bid and on/off per automatic targeting group (close match, loose match, substitutes, complements). Groups left out stay on at default_bid.',
          items: {
            type: 'object',
            properties: {
              group: { type: 'string', enum: ['CLOSE_MATCH', 'LOOSE_MATCH', 'SUBSTITUTES', 'COMPLEMENTS'] },
              bid: { type: 'number' },
              state: { type: 'string', enum: ['ENABLED', 'PAUSED'] },
            },
            required: ['group'], additionalProperties: false,
          },
        },
        bidding_strategy: { type: 'string', enum: ['LEGACY_FOR_SALES', 'AUTO_FOR_SALES', 'MANUAL'], description: 'LEGACY_FOR_SALES = dynamic bids, down only; AUTO_FOR_SALES = up and down; MANUAL = fixed bids. Left out: Amazon\'s default.' },
        placements: {
          type: 'object',
          description: 'Placement bid adjustments in % (0 to 900): top of search, rest of search, product pages. 0 = no boost.',
          properties: { top: { type: 'number' }, rest: { type: 'number' }, product: { type: 'number' } },
          additionalProperties: false,
        },
        off_amazon_reach: { type: 'string', enum: ['increase', 'limit'], description: 'limit = "Limit reach to Amazon" (ads on Amazon only); increase = Amazon\'s default, on and off Amazon.' },
        product_targets: {
          type: 'array', maxItems: 100,
          description: 'MANUAL product targeting: each item an ASIN (a product page) or a category_id, with an optional bid (default_bid otherwise).',
          items: {
            type: 'object',
            properties: { asin: { type: 'string' }, category_id: { type: 'string' }, bid: { type: 'number' } },
            additionalProperties: false,
          },
        },
        negate_in_source: negateInSourceParam,
      },
      required: ['campaign_name', 'daily_budget', 'targeting_type', 'default_bid'],
      additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'add_keywords',
    description: 'Propose adding keywords to an existing Sponsored Products ad group. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        ad_group_id: { type: 'string' },
        keywords: {
          type: 'array', minItems: 1, maxItems: 200,
          items: {
            type: 'object',
            properties: { text: { type: 'string' }, match_type: { type: 'string', enum: ['EXACT', 'PHRASE', 'BROAD'] }, bid: { type: 'number' } },
            required: ['text', 'match_type', 'bid'], additionalProperties: false,
          },
        },
      },
      required: ['campaign_id', 'ad_group_id', 'keywords'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'add_negative_keywords',
    description: 'Propose blocking words as negative keywords in a Sponsored Products ad group. To block a product page (an ASIN), use add_negative_product_targets. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        ad_group_id: { type: 'string' },
        terms: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 200 },
        match_type: { type: 'string', enum: ['NEGATIVE_EXACT', 'NEGATIVE_PHRASE'] },
      },
      required: ['campaign_id', 'ad_group_id', 'terms', 'match_type'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'add_negative_product_targets',
    description: 'Propose blocking product pages (ASINs) as negative product targets in a Sponsored Products campaign: in one ad group (ad_group_id), or in the whole campaign (leave ad_group_id out). Use it to stop ads showing on a product page, or in the source campaign after harvesting an ASIN. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        ad_group_id: { type: 'string', description: 'Leave out to block in every ad group of the campaign.' },
        asins: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 },
      },
      required: ['campaign_id', 'asins'], additionalProperties: false,
    },
  },
  // ── more lookups ───────────────────────────────────────────────────────────
  {
    kind: 'read', name: 'list_portfolios',
    description: 'Portfolios in this marketplace with ids, state, budget cap, its policy (MONTHLY_RECURRING resets monthly, DATE_RANGE runs between budget_start_date and budget_end_date; no budget = no cap) and whether it is in budget.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    kind: 'read', name: 'list_product_ads',
    description: 'Product ads (one per product per ad group) read live from Amazon (Sponsored Products, Display and Brands), with product_ad_id, state, campaign and ad group. Filter by campaign or ASIN. Enabled and paused by default; include_archived adds archived ones. total_matching is the full count; page with offset.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' }, asin: { type: 'string' },
        include_archived: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 50 }, offset: offsetParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_negatives',
    description: 'Negative keywords and negative product targets already blocking, with ids (like k-12 or t-5) needed to remove them.',
    parameters: {
      type: 'object',
      properties: { campaign_id: { type: 'string' }, search: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 } },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'get_placements',
    description: 'A Sponsored Products campaign\'s bidding strategy and placement boosts (top of search, rest of search, product pages), live from Amazon.',
    parameters: { type: 'object', properties: { campaign_id: { type: 'string' } }, required: ['campaign_id'], additionalProperties: false },
  },
  {
    kind: 'read', name: 'list_automations',
    description: 'Everything that changes this account automatically: AI strategies (with preset, target ACoS, campaigns), custom rules from the Rule Book, day-parting schedules, and Autopilot (mode, paused, latest plans). Returns the ids needed to switch them on or off, change or delete them.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    kind: 'read', name: 'ai_results',
    description: 'What the AI has done and achieved on this account: its 48-hour checks (how many, the last one, the next), bid decisions, verdicts on earlier changes (worked / no real change / worse, and the success rate once there are enough), wasted spend stopped, keywords found and their sales, and before/after performance. Every number is a count from real checks.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    kind: 'read', name: 'strategy_results',
    description: 'Results of one AI strategy (id from list_automations): its campaigns over the last 30 days vs the 30 before, equal windows before and after it was applied, what it changed (bids raised/lowered, budgets, pauses, keywords added, terms blocked) and its products.',
    parameters: { type: 'object', properties: { strategy_id: { type: 'integer' } }, required: ['strategy_id'], additionalProperties: false },
  },
  {
    kind: 'read', name: 'autopilot_status',
    description: 'Autopilot on this marketplace: whether it is available, its status sentence (running, waiting for data, needs approval, paused, off), its settings (mode, target ACoS, bid limits, monthly budget, products, keyword harvesting and blocking, day-parting), this month\'s results and what it achieved, and its latest plans.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    kind: 'read', name: 'autopilot_plan',
    description: 'One Autopilot plan in detail: which AI strategy it picks for each campaign and why, keyword harvesting and blocking, and what it left out. Without plan_id: the plan waiting for approval, otherwise the newest.',
    parameters: { type: 'object', properties: { plan_id: { type: 'integer' } }, additionalProperties: false },
  },
  {
    kind: 'read', name: 'sales_summary',
    description: 'Total store sales (all orders, not only ads), ad sales, ad spend, ACoS and TACoS (ad spend / total sales) for any period.',
    parameters: { type: 'object', properties: { days: daysParam, start_date: startDateParam, end_date: endDateParam }, additionalProperties: false },
  },
  {
    kind: 'read', name: 'list_stock',
    description: 'Stock per product: fulfillable units (the figure Seller Central shows as available, from the FBA inventory report, the same one the stock rule uses), inbound, units sold in the last 30 days, average a day and days of stock left. By default the products advertised in the last 30 days; all_products: every active listing. only_low: running out (14 days or less). min_units / max_units filter on units in stock.',
    parameters: {
      type: 'object',
      properties: {
        asin: { type: 'string' }, all_products: { type: 'boolean' }, only_low: { type: 'boolean' },
        min_units: { type: 'integer', minimum: 0 }, max_units: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 50 }, offset: offsetParam,
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_alerts',
    description: 'Bid Bison alerts for this account (out of stock, ACoS rising, ads not eligible, products not advertised, rejected campaigns, price changes and more): counts per type, or the items of one type.',
    parameters: {
      type: 'object',
      properties: { alert_type: { type: 'string', description: 'One type from the counts, to list its items.' }, limit: { type: 'integer', minimum: 1, maximum: 30 } },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'get_product',
    description: 'Products by SKU or ASIN (one, or up to 20 at once with asins / skus: use ONE call for several products), from the seller\'s own listings (SP-API): title, ASIN, SKU, price, listing status, fulfillable FBA units (with source and date), units sold in the last 30 days, days of stock left, Amazon listing issues when that report has them, 30-day ad spend and sales, and whether it has ever had a product ad (live from Amazon). A figure that is missing says "not available" and why. Says plainly when a SKU or ASIN does not exist in this account.',
    parameters: {
      type: 'object',
      properties: {
        sku: { type: 'string' }, asin: { type: 'string' },
        skus: { type: 'array', items: { type: 'string' }, maxItems: 20 },
        asins: { type: 'array', items: { type: 'string' }, maxItems: 20 },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'listing_content',
    description: 'What the seller\'s own listing says, read live from Amazon (SP-API Listings): title, bullet points, description and backend search terms, for up to 10 products by SKU or ASIN. Optional check_terms (e.g. the seller\'s converting search terms from list_search_terms): for each term it says whether it is in the title, which bullets, the description and the backend terms, so missing keywords can be named. Also plain facts: missing or short bullets, title over the usual limit, backend terms over 249 bytes or empty. Read only; it does not rewrite the listing. Backend terms exist only where the seller entered them.',
    parameters: {
      type: 'object',
      properties: {
        sku: { type: 'string' }, asin: { type: 'string' },
        skus: { type: 'array', items: { type: 'string' }, maxItems: 10 },
        asins: { type: 'array', items: { type: 'string' }, maxItems: 10 },
        check_terms: { type: 'array', items: { type: 'string' }, maxItems: 30, description: 'Search terms to look for in the listing.' },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'asin_market',
    description: 'Live prices, offers and Best Sellers Rank for up to 20 ASINs, the seller\'s own or ANY competitor\'s (read from Amazon, read only): who holds the Buy Box and at what price, the lowest new price, how many offers there are, each offer\'s seller, price and fulfilment (Amazon or merchant), the list price, the product title and brand, and the Best Sellers Rank by category. Where the seller has an offer it says whether that offer holds the Buy Box and how far its price is from the Buy Box price. Use it for "who is winning the Buy Box on X", "what do competitors charge", "what is the rank of these ASINs". It gives the state right now, not price history. Seller names are not available, only seller ids.',
    parameters: {
      type: 'object',
      properties: {
        asins: { type: 'array', items: { type: 'string' }, maxItems: 20 },
        asin: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'returns_report',
    description: 'FBA customer returns (Amazon-fulfilled orders only; merchant-fulfilled returns are not in this report): units returned, the return rate against units sold in the same period, the top reasons customers gave (defective, not compatible, ordered the wrong item, and so on) and how many came back resellable, per product and for the account. Products come with the high-return ones first (marked at 10%+ of 20+ units sold, 3+ returned), then by units returned. Pass asin for one product. It says for how many days the returns report was read, so a missing figure is never read as no returns. Customer comments and names are not stored.',
    parameters: {
      type: 'object',
      properties: {
        days: daysParam, start_date: startDateParam, end_date: endDateParam,
        asin: { type: 'string', description: 'One product (10 characters).' },
        limit: { type: 'integer', minimum: 1, maximum: 25, description: 'Products to list, default 15.' },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_listings',
    description: 'The seller\'s listings by status (active, inactive, incomplete), with price, quantity and why a listing is inactive when Amazon\'s listing-issue report has it (otherwise a labelled likely reason).',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['active', 'inactive', 'incomplete', 'all'], description: 'Default inactive.' },
        search: { type: 'string', description: 'Part of a title, SKU or ASIN.' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_orders',
    description: 'The seller\'s orders from the orders report (SP-API): date, status, items (SKU, ASIN, quantity, price), total, fulfilment channel and ship country. No buyer names, addresses or contact details. Status unshipped means pending or not yet shipped.',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['unshipped', 'shipped', 'cancelled', 'all'], description: 'Default all.' },
        days: { type: 'integer', minimum: 1, maximum: 90, description: 'Days back, default 7.' },
        sku: { type: 'string' },
        asin: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_strategy_presets',
    description: 'The AI strategy presets that can be applied to campaigns (key, name, what it does, ad type, whether it needs a break-even ACoS).',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  // ── more changes ───────────────────────────────────────────────────────────
  {
    kind: 'write', name: 'change_campaign_settings',
    description: 'Propose other campaign settings: rename, bidding strategy, end date, or move into a portfolio. (Budget and on/off use change_campaign.) Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        new_name: { type: 'string' },
        bid_strategy: { type: 'string', enum: ['LEGACY_FOR_SALES', 'AUTO_FOR_SALES', 'MANUAL'], description: 'Dynamic bids down only, up and down, or fixed.' },
        end_date: { type: 'string', description: 'YYYY-MM-DD.' },
        portfolio_id: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['campaign_id'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'change_placement',
    description: 'Propose a placement boost (0 to 900 percent) for a Sponsored Products campaign. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        placement: { type: 'string', enum: ['PLACEMENT_TOP', 'PLACEMENT_REST_OF_SEARCH', 'PLACEMENT_PRODUCT_PAGE'] },
        percentage: { type: 'integer', minimum: 0, maximum: 900 },
      },
      required: ['campaign_id', 'placement', 'percentage'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'change_ad_group',
    description: 'Propose an ad group change: default bid, pause/turn on, or rename. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        ad_group_id: { type: 'string' },
        default_bid: { type: 'number' },
        state: { type: 'string', enum: ['PAUSED', 'ENABLED'] },
        new_name: { type: 'string' },
      },
      required: ['campaign_id', 'ad_group_id'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'pause_or_enable_product_ads',
    description: 'Propose pausing or turning on product ads (by product_ad_id from list_product_ads). Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        product_ad_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50 },
        state: { type: 'string', enum: ['PAUSED', 'ENABLED'] },
      },
      required: ['product_ad_ids', 'state'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'add_product_targets',
    description: 'Propose targeting competitor or own product pages (ASINs) in an existing Sponsored Products manual ad group (one that targets products, not keywords). Harvesting an ASIN search term: add negate_in_source (the campaign it came from) to block it there in this same card. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        ad_group_id: { type: 'string' },
        asins: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 },
        bid: { type: 'number' },
        negate_in_source: negateInSourceParam,
      },
      required: ['campaign_id', 'ad_group_id', 'asins', 'bid'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'remove_negatives',
    description: 'Propose removing negative keywords or targets (ids from list_negatives) so those searches can show ads again. Permanent on Amazon. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50 } },
      required: ['ids'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'create_portfolio',
    description: 'Propose a new portfolio, optionally with a monthly budget. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string' }, monthly_budget: { type: 'number' } },
      required: ['name'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'change_portfolio',
    description: 'Propose renaming a portfolio or changing its budget cap. Budget: monthly_budget (a monthly cap), or date_range_budget with budget_start_date and budget_end_date (YYYY-MM-DD), or remove_budget true (no cap, no limit). One budget change per call. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        portfolio_id: { type: 'string' }, new_name: { type: 'string' },
        monthly_budget: { type: 'number', description: 'A monthly cap, in the account currency.' },
        date_range_budget: { type: 'number', description: 'A cap for a date range. Needs budget_start_date and budget_end_date.' },
        budget_start_date: { type: 'string', description: 'YYYY-MM-DD' },
        budget_end_date: { type: 'string', description: 'YYYY-MM-DD' },
        remove_budget: { type: 'boolean', description: 'True to take the budget cap off (no limit).' },
      },
      required: ['portfolio_id'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'apply_ai_strategy',
    description: 'Propose putting an AI strategy preset (key from list_strategy_presets) on chosen campaigns of the same ad type ("apply Scale Winners to campaign X"). Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        preset_key: { type: 'string' },
        campaign_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 200 },
        target_acos: { type: 'number', description: 'Percent, e.g. 30.' },
        break_even_acos: { type: 'number', description: 'Percent. Only for presets that need it.' },
        bid_floor: { type: 'number' },
        bid_ceiling: { type: 'number' },
        start_now: { type: 'boolean', description: 'True to switch it on and run now; false to create it switched off. Default true.' },
      },
      required: ['preset_key', 'campaign_ids', 'target_acos'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'change_ai_strategy',
    description: 'Propose switching an EXISTING AI strategy (id from list_automations) to another preset (only one from its can_switch_to list), or new targets. It changes ALL campaigns of that strategy. NOT for putting a strategy on a campaign: that is apply_ai_strategy. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        strategy_id: { type: 'integer' },
        campaign_id: { type: 'string', description: 'If the admin named a campaign, pass it here. It must already belong to this strategy.' },
        preset_key: { type: 'string' },
        target_acos: { type: 'number' },
        break_even_acos: { type: 'number' },
        bid_floor: { type: 'number' },
        bid_ceiling: { type: 'number' },
      },
      required: ['strategy_id', 'preset_key'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'switch_automation',
    description: 'Propose switching an AI strategy, custom rule or day-parting schedule on or off, or deleting it (ids and kinds from list_automations). Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['strategy', 'rule', 'dayparting'] },
        id: { type: 'integer' },
        action: { type: 'string', enum: ['on', 'off', 'delete'] },
      },
      required: ['kind', 'id', 'action'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'run_rule_now',
    description: 'Propose running an AI strategy or custom rule right now. mode test = shows what it would change, changes nothing; live = applies changes. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'integer' }, mode: { type: 'string', enum: ['test', 'live'] } },
      required: ['id', 'mode'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'autopilot',
    description: 'Propose an Autopilot action: pause, resume, make a new plan now (generate_plan), approve a plan waiting for approval (approve_plan), throw away a plan waiting for approval (discard_plan), or stop an applied plan (revert_plan). plan_id from autopilot_status. Creates a confirmation card (pause runs straight away).',
    parameters: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['pause', 'resume', 'generate_plan', 'approve_plan', 'discard_plan', 'revert_plan'] }, plan_id: { type: 'integer' } },
      required: ['action'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'autopilot_settings',
    description: 'Propose setting up Autopilot (switching it on) or changing its settings. Pass only what changes. mode: suggest = "Ask me first" (plans wait for approval), auto = "Do it for me", off = switch it off. Bid floor and ceiling left out are set by the AI. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['off', 'suggest', 'auto'] },
        target_acos: { type: 'number', description: 'Percent, e.g. 30.' },
        break_even_acos: { type: 'number', description: 'Percent.' },
        bid_floor: { type: 'number' },
        bid_ceiling: { type: 'number' },
        monthly_budget_cap: { type: 'number', description: 'Most ad spend per calendar month. 0 removes the cap.' },
        all_products: { type: 'boolean', description: 'True: Autopilot looks after every product.' },
        included_asins: { type: 'array', items: { type: 'string' }, maxItems: 500, description: 'Only these products (ASINs).' },
        harvesting_enabled: { type: 'boolean', description: 'Add search terms that sell as new keywords.' },
        negation_enabled: { type: 'boolean', description: 'Block search terms that spend with no sale.' },
        dayparting_enabled: { type: 'boolean', description: 'Raise and lower bids by hour of the day.' },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'mark_alerts_read',
    description: 'Mark the account\'s alerts as read (all, or one alert_type). Changes nothing on Amazon.',
    parameters: { type: 'object', properties: { alert_type: { type: 'string' } }, additionalProperties: false },
  },
  {
    kind: 'write', name: 'export_report',
    description: 'Prepare an Excel file of a report for the admin to download (it appears as a Download button). Changes nothing. report harvest_review is the harvesting review sheet: the Sponsored Products search terms that sold 2+ times in the period (up to 90 days), best sales first, with whether a keyword for them already exists, what to do (add, add and watch, already targeted, check first), a suggested match type and bid. Use it for "give me the keywords to harvest".',
    parameters: {
      type: 'object',
      properties: {
        report: { type: 'string', enum: Object.keys(EXPORTS) },
        days: daysParam, start_date: startDateParam, end_date: endDateParam,
      },
      required: ['report'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'undo_change',
    description: 'Propose undoing one change from History (change_id from recent_changes, only where can_undo is true). Goes one step back. Creates a confirmation card.',
    parameters: { type: 'object', properties: { change_id: { type: 'integer' } }, required: ['change_id'], additionalProperties: false },
  },
  {
    kind: 'write', name: 'refresh_data',
    description: 'Propose fetching fresh data from Amazon now: campaigns, orders, or keyword bids. Changes nothing on Amazon. Creates a confirmation card.',
    parameters: { type: 'object', properties: { what: { type: 'string', enum: ['campaigns', 'orders', 'bids'] } }, required: ['what'], additionalProperties: false },
  },
];

export const toolKind = (name: string): 'read' | 'write' | 'ask' | null => BMATE_TOOLS.find((t) => t.name === name)?.kind ?? null;

/** The question card's content, cleaned: 2 to 4 options with short labels. Pure, for the tests. */
export function cleanQuestion(a: Record<string, unknown>): { question: string; options: Array<{ label: string; description: string | null }>; multi_select: boolean } {
  const question = String(a['question'] ?? '').trim().slice(0, 300);
  const seen = new Set<string>();
  const options = ((a['options'] as Array<Record<string, unknown>>) ?? [])
    .map((o) => ({ label: String(o?.['label'] ?? '').trim().slice(0, 80), description: o?.['description'] ? String(o['description']).trim().slice(0, 200) : null }))
    .filter((o) => o.label && !seen.has(o.label.toLowerCase()) && seen.add(o.label.toLowerCase()))
    .slice(0, 4);
  if (!question || options.length < 2) throw new ToolRefused('A question needs text and at least 2 different options.');
  return { question, options, multi_select: a['multi_select'] === true };
}

// ─── shared lookups ──────────────────────────────────────────────────────────

/**
 * Settings of the campaigns on one page, from the newest sync row of each (all_campaign_list):
 * bidding strategy, dates, portfolio, placement adjustments (SP) and reach (SP). A placement is
 * null when campaign-sync never read it (the columns default to 0, so 0 alone would mislead).
 * Not live: the sync is daily, `states_as_of` on the answer says when it ran.
 */
async function campaignSettings(ctx: ToolContext, ids: string[]): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  if (!ids.length) return out;
  const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
    `SELECT t.campaign_id, t.ad_type, t.bid_strategy, t.budget_type, t.delivery_status, t.cost_type,
            DATE_FORMAT(t.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(t.end_date, '%Y-%m-%d') AS end_date,
            t.portfolio_id, t.top_of_search_placement, t.rest_of_search_placement, t.product_pages_placement,
            t.placements_synced_at, t.off_amazon_settings,
            (SELECT cp.name FROM campaign_portfolios cp WHERE cp.portfolio_id = t.portfolio_id ORDER BY cp.id DESC LIMIT 1) AS portfolio_name
       FROM all_campaign_list t
       INNER JOIN (SELECT campaign_id, ad_type, MAX(id) AS max_id FROM all_campaign_list
                    WHERE marketplace_id = ? AND campaign_id IN (${marks(ids.length)}) GROUP BY campaign_id, ad_type) d ON t.id = d.max_id`,
    [ctx.marketplaceId, ...ids],
  );
  for (const r of rows as RowDataPacket[]) {
    const sp = adTypeFromUpper(String(r['ad_type'] ?? '').toUpperCase()) === 'SP';
    const placementsRead = sp && r['placements_synced_at'] != null;
    const strategy = r['bid_strategy'] == null || r['bid_strategy'] === '' ? null : String(r['bid_strategy']);
    out.set(String(r['campaign_id']), {
      bid_strategy: strategy ? BID_STRATEGY_WORDS[strategy] ?? strategy : null,
      budget_type: r['budget_type'] ?? null,
      start_date: r['start_date'] ?? null, end_date: r['end_date'] ?? null,
      portfolio: r['portfolio_id'] ? { portfolio_id: String(r['portfolio_id']), name: r['portfolio_name'] ?? null } : null,
      delivery_status: r['delivery_status'] ?? null,
      ...(sp ? {
        placement_adjustments_pct: placementsRead
          ? { top_of_search: Number(r['top_of_search_placement'] ?? 0), rest_of_search: Number(r['rest_of_search_placement'] ?? 0), product_pages: Number(r['product_pages_placement'] ?? 0) }
          : null,
        ...(placementsRead ? {} : { placement_note: 'Not read from Amazon yet.' }),
        off_amazon_reach: offAmazonReachOf(r['off_amazon_settings']),
      } : { cost_type: r['cost_type'] ?? null }),
    });
  }
  // SP campaigns whose strategy the sync has not stored yet (it is new): read from Amazon now.
  const missing = [...out].filter(([id, s]) => s['bid_strategy'] == null && s['placement_adjustments_pct'] !== undefined && ids.includes(id)).map(([id]) => ({ id, adType: 'SP' as const }));
  if (missing.length) {
    const live = await liveCampaignsByIds(ctx.dbName, ctx.marketplaceId, missing).catch(() => new Map<string, LiveCampaign>());
    for (const [id, c] of live) {
      const s = out.get(id);
      if (s && c.bidStrategy) { s['bid_strategy'] = BID_STRATEGY_WORDS[c.bidStrategy] ?? c.bidStrategy; s['bid_strategy_source'] = 'read from Amazon just now'; }
    }
  }
  return out;
}

/**
 * One line for the negative-keyword card: what the search terms these negatives match cost and
 * brought in this ad group over the last 30 days. Null when it cannot be read (the card then
 * simply has no such line). Orders are said, because a negative also stops sales.
 */
async function negativeImpactLine(ctx: ToolContext, campaignId: string, adGroupId: string, words: string[], matchType: 'NEGATIVE_EXACT' | 'NEGATIVE_PHRASE'): Promise<string | null> {
  try {
    const per = periodOf({ days: 30 });
    const r = await negativeImpact(ctx.dbName, ctx.marketplaceId, per, { campaignId, adGroupId, negatives: words, matchType });
    if (!r.terms) return `In the last 30 days (${per.label}) no search term in this ad group matched these.`;
    const cur = currencySymbolFor(ctx.marketplaceId);
    const base = `In the last 30 days (${per.label}) ${r.terms} search term(s) in this ad group matched these: ${cur}${r.spend.toFixed(2)} spent, ${r.clicks} clicks, ${r.orders} order(s)`;
    return r.orders > 0
      ? `${base} (${cur}${r.sales.toFixed(2)} sales). Blocking them would also stop those sales.`
      : `${base}. Blocking them would have saved ${cur}${r.spend.toFixed(2)} (it is not a forecast).`;
  } catch {
    return null;
  }
}

async function campaignTotals(ctx: ToolContext, from: string, to: string) {
  const b = await advertisingRepository.getCampaignMetricsSnapshot(ctx.dbName, ctx.marketplaceId, from, to);
  return { flat: flattenBuckets(b) };
}

async function targetMeta(ctx: ToolContext, ids: string[]): Promise<Map<string, RowDataPacket>> {
  const out = new Map<string, RowDataPacket>();
  if (!ids.length) return out;
  const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
    // A target with no bid of its own (auto targets, often) bids the ad group's default.
    `SELECT t.keyword_id, t.keyword, t.targeting, t.match_type, t.targeting_type, t.ad_keyword_status,
            t.campaign_id, t.campaign_name, t.ad_group_id, t.ad_group_name, t.campaign_type,
            COALESCE(NULLIF(t.keyword_bid, 0), NULLIF(ag.default_bid, 0)) AS keyword_bid,
            CASE WHEN COALESCE(t.keyword_bid, 0) = 0 AND COALESCE(ag.default_bid, 0) > 0 THEN 1 ELSE 0 END AS bid_from_ad_group
       FROM all_targeting_list t
       LEFT JOIN (SELECT ad_group_id, MAX(default_bid) AS default_bid FROM advertising_campaign_ad_groups
                   WHERE marketplace_id = ? GROUP BY ad_group_id) ag ON ag.ad_group_id = t.ad_group_id
      WHERE t.marketplace_id = ? AND t.keyword_id IN (${marks(ids.length)})
      ORDER BY t.updated_at ASC`,
    [ctx.marketplaceId, ctx.marketplaceId, ...ids],
  );
  for (const r of rows as RowDataPacket[]) out.set(String(r['keyword_id']), r);
  // Not synced yet (made today, by B Mate or anyone): read from Amazon, so a keyword or a
  // targeting group just created can be changed now (Sleep Mate, 7 Nov 2026: "cannot find the
  // new targeting group ids until the next sync").
  const missing = ids.filter((id) => !out.has(id));
  if (missing.length) {
    const live = await liveTargetsByIds(ctx.dbName, ctx.marketplaceId, missing.flatMap((id) => [{ id, adType: 'SP' as const }, { id, adType: 'SB' as const }]))
      .catch(() => new Map<string, LiveTarget>());
    const names = live.size
      ? new Map((await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId }).catch(() => [])).map((m) => [String(m['campaign_id']), m['campaign_name']]))
      : new Map<string, unknown>();
    for (const t of live.values()) {
      out.set(t.id, {
        keyword_id: t.id,
        keyword: t.kind === 'keyword' ? t.text : null,
        targeting: t.kind === 'target' ? t.text : null,
        match_type: t.match_type,
        targeting_type: t.kind === 'target' ? 'TARGETING_EXPRESSION' : null,
        ad_keyword_status: t.state,
        campaign_id: t.campaign_id, campaign_name: names.get(t.campaign_id) ?? null,
        ad_group_id: t.ad_group_id, ad_group_name: null,
        campaign_type: t.ad_type === 'SB' ? 'SPONSORED_BRANDS' : 'SPONSORED_PRODUCTS',
        keyword_bid: t.bid, bid_from_ad_group: t.bid_from_ad_group ? 1 : 0,
      } as unknown as RowDataPacket);
    }
  }
  return out;
}

/** Live bid and state for synced keywords/targets (best-effort; missing = could not read). */
async function liveFor(ctx: ToolContext, meta: Map<string, RowDataPacket>): Promise<Map<string, LiveTarget>> {
  const items = [...meta.entries()].map(([id, m]) => {
    return { id, adType: adTypeFromUpper(String(m['campaign_type'] ?? '').toUpperCase()) };
  });
  return liveTargetsByIds(ctx.dbName, ctx.marketplaceId, items).catch(() => new Map<string, LiveTarget>());
}

/**
 * The bid B Mate is shown for a keyword or target. The saved copy is not always right: a
 * target with no bid of its own falls back to the ad group default, and that default can be
 * stale (a £0.02 default on a target paying £0.13 a click under a down-only strategy cannot
 * be true). A bid that cannot explain the CPC is shown as unknown, with the CPC to go by,
 * rather than letting the model compute "lower 20%" from a wrong number. Pure, for the tests.
 */
/**
 * The new bid for one update: an exact amount, or a percent of the current bid (computed
 * here, because the model got "lower 20%" wrong in testing). Pure, for the tests.
 */
export function targetBid(old: number | null, u: { new_bid?: number; change_percent?: number }, label: string): number {
  if (u.change_percent != null && Number.isFinite(Number(u.change_percent))) {
    if (old == null) throw new ToolRefused(`The current bid of "${label}" is not known, so a percent cannot be applied. Propose an exact new_bid (for example based on its avg_cpc).`);
    const pct = Number(u.change_percent);
    if (pct <= -100) throw new ToolRefused('A bid cannot go down by 100% or more. Pause the keyword instead.');
    return r2(old * (1 + pct / 100));
  }
  if (u.new_bid == null || !Number.isFinite(Number(u.new_bid))) throw new ToolRefused(`Give "${label}" a change_percent or a new_bid.`);
  return r2(Number(u.new_bid));
}

export function bidView(m: RowDataPacket | Record<string, unknown> | undefined, avgCpc: number | null, currency: string): { current_bid: number | null; avg_cpc: number | null; bid_note?: string } {
  const bid = m?.['keyword_bid'] == null || Number(m['keyword_bid']) === 0 ? null : Number(m['keyword_bid']);
  const fromAdGroup = Number(m?.['bid_from_ad_group']) === 1;
  // Dynamic bidding can at most double a bid, so a CPC above twice the bid means the copy is old.
  const stale = bid != null && avgCpc != null && avgCpc > bid * 2;
  if (bid == null || stale) {
    return { current_bid: null, avg_cpc: avgCpc, bid_note: `current bid unknown (our saved copy is out of date)${avgCpc != null ? `; it pays about ${currency}${avgCpc.toFixed(2)} a click` : ''}` };
  }
  return { current_bid: bid, avg_cpc: avgCpc, ...(fromAdGroup ? { bid_note: 'no bid of its own, uses the ad group default bid' } : {}) };
}

const KEYWORD_MATCH = ['EXACT', 'PHRASE', 'BROAD'];
/** A keyword's text exactly as typed; a target or auto group in plain words (targetLabel). */
const labelOf = (m: RowDataPacket | undefined, id: string): string => {
  const raw = String(m?.['keyword'] || m?.['targeting'] || id);
  const mt = String(m?.['match_type'] ?? '').toUpperCase();
  return !KEYWORD_MATCH.includes(mt) && looksLikeTarget(raw) ? targetLabel(raw) : raw;
};

/**
 * A keyword on a change card, with its match type: the same text often exists as EXACT and
 * BROAD in one campaign (Vitalura: the card said "vitalura labs" and the console showed the
 * paused EXACT one while the BROAD one had changed).
 */
export const cardLabel = (m: RowDataPacket | Record<string, unknown> | undefined, id: string): string => {
  const mt = String(m?.['match_type'] ?? '').toUpperCase();
  const raw = String(m?.['keyword'] || m?.['targeting'] || id);
  // A target is described, not quoted: `""rating=0.000000-4.000000 category="Jeep Soft Tops""` was on a real card.
  if (!KEYWORD_MATCH.includes(mt) && looksLikeTarget(raw)) return targetLabel(raw);
  return `"${raw}"${KEYWORD_MATCH.includes(mt) ? ` ${mt.toLowerCase()}` : ''}`;
};

/** The whole previous calendar month, all campaigns together. */
async function lastCalendarMonth(ctx: ToolContext): Promise<Record<string, unknown>> {
  const now = new Date();
  const from = ymd(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)));
  const to = ymd(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)));
  const { flat } = await campaignTotals(ctx, from, to);
  let spend = 0, sales = 0, orders = 0;
  for (const v of flat.values()) { spend += v.kpi?.spend ?? 0; sales += v.kpi?.sales ?? 0; orders += v.kpi?.orders ?? 0; }
  return {
    from, to, spend: r2(spend), sales: r2(sales), orders: Math.round(orders),
    acos: acos(spend, sales), roas: spend > 0 ? r2(sales / spend) : null,
  };
}

/**
 * Pick the one campaign a name refers to. Pure, for the tests. An exact name wins; otherwise
 * a unique part-match; several matches are a question for the admin, not a guess.
 */
export function matchCampaign(value: string, campaigns: Array<{ campaign_id: string; campaign_name: string }>): string {
  const v = value.trim().toLowerCase();
  const exact = campaigns.filter((c) => c.campaign_name.toLowerCase() === v);
  if (exact.length === 1) return exact[0]!.campaign_id;
  const part = campaigns.filter((c) => c.campaign_name.toLowerCase().includes(v));
  if (part.length === 1) return part[0]!.campaign_id;
  if (!part.length) throw new ToolRefused(`No campaign is called "${value}". Use list_campaigns to find it.`);
  throw new ToolRefused(`"${value}" matches ${part.length} campaigns: ${part.slice(0, 6).map((c) => `${c.campaign_name} (${c.campaign_id})`).join('; ')}. Ask the admin which one.`);
}

/**
 * The model often passes a campaign NAME where a tool wants the id, which made lookups come
 * back empty ("no search terms in this campaign"). Names are turned into ids here, before
 * any tool runs.
 */
export async function normalizeCampaignArgs(ctx: ToolContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const isId = (v: unknown): boolean => /^\d+$/.test(String(v ?? '').trim());
  const needs = (args['campaign_id'] != null && !isId(args['campaign_id']))
    || (Array.isArray(args['campaign_ids']) && (args['campaign_ids'] as unknown[]).some((v) => !isId(v)));
  if (!needs) return args;
  const seen = new Set<string>();
  const list = (await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId }))
    .filter((m) => String(m['state'] ?? '').toUpperCase() !== 'ARCHIVED')
    .map((m) => ({ campaign_id: String(m['campaign_id']), campaign_name: String(m['campaign_name'] ?? '') }))
    .filter((c) => !seen.has(c.campaign_id) && seen.add(c.campaign_id));
  const out = { ...args };
  if (out['campaign_id'] != null && !isId(out['campaign_id'])) out['campaign_id'] = matchCampaign(String(out['campaign_id']), list);
  if (Array.isArray(out['campaign_ids'])) out['campaign_ids'] = (out['campaign_ids'] as unknown[]).map((v) => (isId(v) ? String(v).trim() : matchCampaign(String(v), list)));
  return out;
}

// ─── read tools ──────────────────────────────────────────────────────────────

export const bmateReadTools: Record<string, (ctx: ToolContext, a: Record<string, unknown>) => Promise<unknown>> = {
  async account_overview(ctx) {
    const { userRepository } = await import('../repositories/user.repository.js');
    const [user, kpis, settings, strategies, creds] = await Promise.all([
      userRepository.findById(ctx.userId),
      autopilotInsightsService.kpis(ctx.dbName, ctx.marketplaceId).catch(() => null),
      autopilotRepository.getSettings(ctx.dbName, ctx.marketplaceId).catch(() => null),
      rulePresetService.listActiveStrategies(ctx.userId, ctx.marketplaceId).catch(() => ({ records: [] as unknown[] })),
      getTenantPool(ctx.dbName).query<RowDataPacket[]>(
        `SELECT DISTINCT marketplace_id FROM user_credentials WHERE credential_type = 'Advertising-API' AND deleted_at IS NULL`,
      ).then(([r]) => r as RowDataPacket[]).catch(() => [] as RowDataPacket[]),
    ]);
    const u = (user ?? {}) as Record<string, unknown>;
    const recs = (strategies.records ?? []) as Array<Record<string, unknown>>;
    return {
      seller: { name: u['name'] ?? null, seller_name: u['seller_name'] ?? null, email: u['email'] ?? null, plan_status: u['stripe_status'] ?? null },
      marketplace: { id: ctx.marketplaceId, name: getMarketplaceById(ctx.marketplaceId)?.name ?? null, currency: currencySymbolFor(ctx.marketplaceId) },
      connected_marketplaces: creds.map((r) => ({ id: r['marketplace_id'], name: getMarketplaceById(String(r["marketplace_id"]))?.name ?? null })),
      store_sales_30d: u['sales_30d'] != null ? Number(u['sales_30d']) : null,
      store_sales_note: 'Total order sales of the seller\'s best marketplace over 30 days (all sales, not only ads).',
      ads: kpis,
      ads_last_calendar_month: await lastCalendarMonth(ctx).catch(() => null),
      store_this_month: kpis?.this_month ? await storeSales(ctx, String(kpis.this_month.from), String(kpis.this_month.to), Number(kpis.this_month.spend ?? 0)).catch(() => null) : null,
      periods_note: 'ads.this_month runs from the 1st to data_through. ads.last_30 is the 30 days ending data_through (it overlaps this month; it is NOT last month). ads_last_calendar_month is the whole previous calendar month.',
      autopilot: settings ? { mode: settings.mode, paused: settings.paused_at != null, target_acos: settings.target_acos, monthly_budget_cap: settings.monthly_budget_cap } : { mode: 'off' },
      ai_strategies: {
        active: recs.filter((r) => r['rule_status'] === 'ACTIVE').length,
        total: recs.length,
        names: recs.slice(0, 10).map((r) => `${r['name']} (${r['rule_status'] === 'ACTIVE' ? 'on' : 'paused'})`),
      },
    };
  },

  async list_campaigns(ctx, a) {
    const per = periodOf(a);
    const { flat } = await campaignTotals(ctx, per.from, per.to);
    const meta = await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId });
    const metaById = new Map<string, RowDataPacket>();
    for (const m of meta) if (!metaById.has(String(m['campaign_id']))) metaById.set(String(m['campaign_id']), m);
    const typeOf = (t: string): string => adTypeFromUpper(t);
    let rows = [...metaById.values()]
      .filter((m) => String(m['state'] ?? '').toUpperCase() !== 'ARCHIVED')
      .map((m) => {
        const k = flat.get(String(m['campaign_id']))?.kpi;
        const spend = r2(k?.spend ?? 0), sales = r2(k?.sales ?? 0);
        return {
          campaign_id: String(m['campaign_id']), name: String(m['campaign_name'] ?? ''),
          ad_type: typeOf(String(m['ad_type'] ?? '')), state: String(m['state'] ?? '').toUpperCase(),
          targeting: m['targeting_settings'] ?? null, daily_budget: m['budget_amount'] == null ? null : Number(m['budget_amount']),
          spend, sales, orders: Math.round(k?.orders ?? 0), clicks: Math.round(k?.clicks ?? 0),
          acos: acos(spend, sales), roas: spend > 0 ? r2(sales / spend) : null,
          // No report rows in the period: it did not serve (or its report is missing); not a measured result.
          ...(k ? {} : { no_report_rows: true }),
        };
      });
    const nc = String(a['name_contains'] ?? '').toLowerCase();
    if (nc) rows = rows.filter((r) => r.name.toLowerCase().includes(nc));
    if (a['campaign_id']) rows = rows.filter((r) => r.campaign_id === String(a['campaign_id']));
    if (a['ad_type']) rows = rows.filter((r) => r.ad_type === a['ad_type']);
    if (a['state']) rows = rows.filter((r) => r.state === a['state']);
    const by = String(a['sort_by'] ?? 'spend') as 'spend' | 'sales' | 'acos' | 'orders' | 'roas';
    const dir = a['order'] === 'asc' ? 1 : -1;
    // Deterministic: ties by campaign id, rows without a value (ACoS with no sales) last.
    rows.sort((x, y) => {
      const p = x[by] as number | null, q = y[by] as number | null;
      if (p === q || (p == null && q == null)) return x.campaign_id.localeCompare(y.campaign_id);
      if (p == null) return 1;
      if (q == null) return -1;
      return (p - q) * dir;
    });
    // Campaign states and budgets are the last daily sync, not this minute: say when that was.
    const [synced] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
      `SELECT MAX(updated_at) AS at FROM all_campaign_list WHERE marketplace_id = ?`, [ctx.marketplaceId],
    ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
    const at = Number(synced[0]?.['at']) || 0;
    const statesAsOf = at ? `${new Date((at > 1e12 ? at : at * 1000)).toISOString().slice(0, 16).replace('T', ' ')} UTC (last sync; campaigns made since then are not counted)` : 'last sync';
    // The numbers come from sp_targeting_report (SP) and the SB/SD campaign reports.
    const covs = await Promise.all([
      sourceCoverage(ctx, 'sp_targeting_report', per, { label: 'Sponsored Products' }),
      sourceCoverage(ctx, 'sb_campaigns_report', per, { label: 'Sponsored Brands' }),
      sourceCoverage(ctx, 'sd_campaigns_report', per, { label: 'Sponsored Display' }),
    ]);
    const present = covs.filter((c) => c.available);
    const cov = combineCoverage(present.length ? present : covs.slice(0, 1))!;
    const offset = clampInt(a['offset'], 0, MAX_OFFSET, 0);
    const page = rows.slice(offset, offset + clampInt(a['limit'], 1, PAGE_MAX, 15));
    const settings = a['include_settings'] === true && page.length
      ? await campaignSettings(ctx, page.map((r) => r.campaign_id)).catch(() => null)
      : null;
    const sum = (f: 'spend' | 'sales' | 'orders' | 'clicks') => r2(rows.reduce((t, r) => t + (r[f] as number), 0));
    return {
      period: per.label, ...coverageFields(cov, per), attribution: attributionOf('MIXED', null, per),
      currency: currencySymbolFor(ctx.marketplaceId), states_as_of: statesAsOf,
      total_matching: rows.length, result: pageInfo(offset, page.length, rows.length),
      totals_all_matching: { campaigns: rows.length, spend: sum('spend'), sales: sum('sales'), orders: sum('orders'), clicks: sum('clicks'), without_report_rows: rows.filter((r) => 'no_report_rows' in r).length },
      ...(a['include_settings'] === true && !settings ? { settings_note: 'The settings could not be read right now.' } : {}),
      campaigns: settings ? page.map((r) => ({ ...r, settings: settings.get(r.campaign_id) ?? null })) : page,
    };
  },

  async list_keywords(ctx, a) {
    const per = periodOf(a);
    const adType = ['SB', 'SD'].includes(String(a['ad_type'])) ? String(a['ad_type']) : 'SP';
    const base = KEYWORD_REPORTS[adType]!;
    const sp = spCols(spWindowOf(a['attribution']));
    const R = adType === 'SP' ? { ...base, sales: sp.sales, orders: sp.orders } : base;
    const by = String(a['sort_by'] ?? 'spend');
    const col: Record<string, string> = { spend: 'spend', sales: 'sales', orders: 'orders', clicks: 'clicks', acos: 'acos_v', cpc: 'cpc_v' };
    const where = ['marketplace_id = ?', 'report_date BETWEEN ? AND ?', `${R.id} IS NOT NULL`];
    const params: unknown[] = [ctx.marketplaceId, per.from, per.to];
    if (a['campaign_id']) { where.push('campaign_id = ?'); params.push(String(a['campaign_id'])); }
    const pool = getTenantPool(ctx.dbName);
    // A NULL sales sum (no figure in the report) is not "no sales": only a real 0 counts.
    const having: string[] = [];
    const havingParams: unknown[] = [];
    if (a['only_no_sales']) having.push('spend > 0 AND sales = 0');
    if (a['max_orders'] != null) { having.push('orders IS NOT NULL AND orders <= ?'); havingParams.push(clampInt(a['max_orders'], 0, 1_000_000, 0)); }
    if (a['min_clicks'] != null) { having.push('clicks >= ?'); havingParams.push(clampInt(a['min_clicks'], 1, 1_000_000, 1)); }
    // The account's own average cost per click for this ad type and period (whole account, not
    // the campaign filter), so "expensive" means expensive for this seller.
    let accountAvgCpc: number | null = null;
    const cpcMultiple = Number(a['cpc_above_average']);
    if (Number.isFinite(cpcMultiple) && cpcMultiple >= 1) {
      const [avg] = await pool.query<RowDataPacket[]>(
        `SELECT SUM(cost) / NULLIF(SUM(clicks), 0) AS cpc FROM ${R.table} WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?`,
        [ctx.marketplaceId, per.from, per.to]);
      accountAvgCpc = finiteOrNull(Number((avg as RowDataPacket[])[0]?.['cpc']));
      if (accountAvgCpc != null && accountAvgCpc > 0) {
        having.push('clicks > 0 AND spend / clicks >= ?');
        havingParams.push(accountAvgCpc * Math.min(10, cpcMultiple));
      }
    }
    const textFilter = String(a['text_contains'] ?? '').trim();
    const limit = clampInt(a['limit'], 1, PAGE_MAX, 20);
    const offset = clampInt(a['offset'], 0, MAX_OFFSET, 0);
    const grouped = `SELECT ${R.id} AS keyword_id, ${R.label} AS label,
              SUM(cost) AS spend, SUM(${R.sales}) AS sales, SUM(${R.orders}) AS orders, SUM(clicks) AS clicks,
              CASE WHEN SUM(${R.sales}) > 0 THEN SUM(cost) / SUM(${R.sales}) * 100 ELSE 999999 END AS acos_v,
              CASE WHEN SUM(clicks) > 0 THEN SUM(cost) / SUM(clicks) ELSE 0 END AS cpc_v
         FROM ${R.table}
        WHERE ${where.join(' AND ')}
        GROUP BY ${R.id} ${having.length ? `HAVING ${having.join(' AND ')}` : ''}`;
    const allParams = [...params, ...havingParams];
    // Text is matched after the names are looked up, so a text search scans a bounded set.
    const TEXT_SCAN = 2000;
    const [[rows], [tot]] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `${grouped} ORDER BY ${col[by] ?? 'spend'} ${a['order'] === 'asc' ? 'ASC' : 'DESC'}, keyword_id ASC LIMIT ? OFFSET ?`,
        [...allParams, textFilter ? TEXT_SCAN : limit, textFilter ? 0 : offset],
      ),
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n, SUM(spend) AS spend, SUM(sales) AS sales, SUM(orders) AS orders, SUM(clicks) AS clicks, SUM(sales IS NULL) AS no_sales FROM (${grouped}) x`,
        allParams,
      ),
    ]);
    const ids = (rows as RowDataPacket[]).map((r) => String(r['keyword_id']));
    const meta = await targetMeta(ctx, ids);
    let out = (rows as RowDataPacket[]).map((r) => {
      const id = String(r['keyword_id']);
      const m = meta.get(id);
      const spend = r2(Number(r['spend'] ?? 0)), sales = salesOf(r['sales']);
      return {
        keyword_id: id, ad_type: adType, text: m ? labelOf(m, id) : String(r['label'] ?? id),
        ...bidView(m, Number(r['clicks'] ?? 0) > 0 ? r2(Number(r['spend'] ?? 0) / Number(r['clicks'])) : null, currencySymbolFor(ctx.marketplaceId)),
        state: m?.['ad_keyword_status'] ?? null, campaign: m?.['campaign_name'] ?? null, campaign_id: m?.['campaign_id'] ?? null,
        ad_group_id: m?.['ad_group_id'] ?? null,
        spend, sales, orders: r['orders'] == null ? null : Number(r['orders']), clicks: Number(r['clicks'] ?? 0), acos: acosOrNull(spend, sales),
        ...(sales == null ? { sales_note: 'The report carried no sales figure for this row: unknown, not zero.' } : {}),
      };
    });
    const totals = totalsOf((tot as RowDataPacket[])[0]);
    let result: Record<string, unknown> = { ...pageInfo(offset, out.length, totals.rows) };
    if (textFilter) {
      // Matches the plain-words name and Amazon's own text ("close-match", asin="B0..").
      const raw = (id: string) => String(meta.get(id)?.['keyword'] || meta.get(id)?.['targeting'] || '').toLowerCase();
      const hits = out.filter((k) => k.text.toLowerCase().includes(textFilter.toLowerCase()) || raw(k.keyword_id).includes(textFilter.toLowerCase()));
      out = hits.slice(offset, offset + limit);
      // Only the TEXT_SCAN highest rows were searched by text: say when that was not all of them.
      result = { ...pageInfo(offset, out.length, hits.length), ...(totals.rows > TEXT_SCAN ? { complete: false, note: `The text was searched in the top ${TEXT_SCAN} of ${totals.rows} rows by ${by}; matches beyond those are not listed.` } : {}) };
    }
    return {
      period: per.label, ...(await coverage(ctx, R.table, per)), attribution: attributionOf(adType as 'SP' | 'SB' | 'SD', a['attribution'], per),
      currency: currencySymbolFor(ctx.marketplaceId), result, totals_all_matching: totals,
      ...(accountAvgCpc != null ? { account_avg_cpc: r2(accountAvgCpc) } : {}), keywords: out,
    };
  },

  async live_keywords(ctx, a) {
    const adType = (['SB', 'SD'].includes(String(a['ad_type'])) ? String(a['ad_type']) : 'SP') as LiveAdType;
    const cid = a['campaign_id'] ? String(a['campaign_id']) : '';
    const asOf = new Date().toISOString();
    const [rows, enabled, meta] = await Promise.all([
      liveTargets(ctx.dbName, ctx.marketplaceId, adType, cid ? [cid] : undefined),
      a['only_enabled_campaigns'] ? liveEnabledCampaigns(ctx.dbName, ctx.marketplaceId, adType) : Promise.resolve(null),
      advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId }),
    ]);
    const names = new Map(meta.map((m) => [String(m['campaign_id']), String(m['campaign_name'] ?? '')]));
    const hits = filterLive(rows, { state: String(a['state'] ?? 'ALL'), bid_above: finiteOrNull(a['bid_above']), bid_below: finiteOrNull(a['bid_below']), campaigns: enabled });
    const limit = clampInt(a['limit'], 1, 200, 100);
    return {
      source: `live from Amazon, read ${asOf.slice(0, 16).replace('T', ' ')} UTC`,
      ad_type: adType, currency: currencySymbolFor(ctx.marketplaceId),
      ...(enabled ? { enabled_campaigns_now: enabled.size } : {}),
      total_matching: hits.length,
      keywords: hits.slice(0, limit).map((r) => ({
        keyword_id: r.id, kind: r.kind, text: r.kind === 'target' ? targetLabel(r.text) : r.text, match_type: r.match_type, state: r.state,
        current_bid: r.bid, ...(r.bid_from_ad_group ? { bid_note: 'no bid of its own, uses the ad group default bid' } : {}),
        campaign: names.get(r.campaign_id) ?? null, campaign_id: r.campaign_id, ad_group_id: r.ad_group_id,
      })),
      ...(hits.length > limit ? { note: `${hits.length - limit} more not listed; the count above is complete.` } : {}),
    };
  },

  async keyword_ideas(ctx, a) {
    const { keywordResearchService } = await import('./keyword-research.service.js');
    const limit = clampInt(a['limit'], 1, 40, 25);
    const shape = (r: import('./keyword-research.service.js').KeywordResearch, n: number) => ({
      products: r.products,
      // Counted here so the answer never miscounts the list it shows.
      keywords_count: Math.min(n, r.picks.length), more_available: Math.max(0, r.picks.length - n) + r.more.length,
      keywords: r.picks.slice(0, n).map((p) => ({ keyword: p.keyword, match_type: p.match_type, bid: p.suggested_bid, from: p.source, why: p.why, ...(p.google_volume != null ? { google_searches_month: p.google_volume } : {}), ...(p.google_trend_pct != null ? { google_trend_pct: p.google_trend_pct } : {}), ...(p.above_usual ? { bid_above_usual: true } : {}) })),
      usual_cpc: r.usual_cpc,
      more_keywords: [...r.picks.slice(n).map((p) => p.keyword), ...r.more.map((m) => m.keyword)].slice(0, 30),
      left_out: r.excluded, not_relevant_count: r.not_relevant.length,
      sources: r.sources, chosen_by: r.chosen_by,
    });
    if (a['task_id'] != null) {
      const { bmateKeywordTaskService } = await import('./bmate-keyword-task.service.js');
      const { TaskRefused } = await import('./bmate-task.service.js');
      try {
        const g = await bmateKeywordTaskService.group(Number(a['task_id']), Number(ctx.userId), clampInt(a['group'], 1, 1000, 1));
        return { group: g.group, name: g.name, asins: g.asins, keywords: g.picks.slice(0, limit), currency: currencySymbolFor(ctx.marketplaceId) };
      } catch (err) {
        if (err instanceof TaskRefused) throw new ToolRefused(err.message);
        throw err;
      }
    }
    const note = "Offer these keywords to the admin before the campaign card. In create_sp_campaign use them as given (text, match_type, bid). The bids come from Amazon's suggestions or this account's costs; change them only if the admin asks. Point out keywords marked bid_above_usual (more than 3 times the usual cost per click) and ask whether to keep or lower those bids. google_searches_month is Google search demand (not Amazon), shown only when Google Keyword Planner is connected; from: google means only Google suggested it, so say it is untested on Amazon.";
    const given = [...new Set(((a['asins'] as unknown[]) ?? []).map((x) => String(x).trim().toUpperCase()).filter(Boolean))];
    if (a['as_one_group'] === true) {
      // A step of a keyword task: one group, already formed.
      return shape(await keywordResearchService.research(ctx.dbName, ctx.marketplaceId, given), 40);
    }
    if (a['all_products'] !== true && !given.length) throw new ToolRefused('Say which products (asins), or set all_products.');
    const groups = await keywordResearchService.groups(ctx.dbName, ctx.marketplaceId, a['all_products'] === true ? undefined : given);
    if (!groups.length) throw new ToolRefused('No active products with a SKU were found.');
    const { KEYWORD_SYNC_GROUPS, bmateKeywordTaskService } = await import('./bmate-keyword-task.service.js');
    if (groups.length <= KEYWORD_SYNC_GROUPS) {
      // At most KEYWORD_SYNC_GROUPS groups, side by side: each is one Amazon call and one AI call.
      const results = await Promise.all(groups.map(async (g) => ({ name: g.name, asins: g.asins, ...shape(await keywordResearchService.research(ctx.dbName, ctx.marketplaceId, g.asins), limit) })));
      return {
        currency: currencySymbolFor(ctx.marketplaceId),
        ...(results.length === 1 ? results[0] : { groups: results.map((r, i) => ({ group: i + 1, ...r })) }),
        note: results.length > 1 ? `${note} The products fall into ${results.length} groups of similar products: suggest one campaign (or ad group) per group, with its own keywords.` : note,
      };
    }
    if (!ctx.adminId || !ctx.conversationId) throw new ToolRefused('Keyword ideas for this many products can only be started from a chat.');
    const { TaskRefused } = await import('./bmate-task.service.js');
    try {
      const deferred = !!ctx.onTaskStarted;
      const t = await bmateKeywordTaskService.start({ conversationId: ctx.conversationId, adminId: ctx.adminId, userId: Number(ctx.userId), marketplaceId: ctx.marketplaceId, groups, deferQueue: deferred });
      if (deferred) ctx.onTaskStarted!(t.task_id, Number(ctx.userId));
      return {
        status: deferred ? 'starting' : t.status, task_id: t.task_id,
        products: groups.reduce((n, g) => n + g.asins.length, 0), groups: t.groups, groups_not_researched: t.not_researched,
        note: 'The products fall into many groups of similar products, so the keywords are fetched in the background and posted in this chat right below your reply. Say it has started and how many products and groups it covers. Suggest an automatic campaign for all the products meanwhile if the admin wants one. Do not make up keywords or say how long it takes.',
      };
    } catch (err) {
      if (err instanceof TaskRefused) throw new ToolRefused(err.message);
      throw err;
    }
  },

  async start_performance_analysis(ctx, a) {
    if (!ctx.adminId || !ctx.conversationId) throw new ToolRefused('A background analysis can only be started from a chat.');
    const { bmateAnalysisTaskService } = await import('./bmate-analysis-task.service.js');
    const { TaskRefused } = await import('./bmate-task.service.js');
    try {
      const deferred = !!ctx.onTaskStarted;
      const t = await bmateAnalysisTaskService.start({ conversationId: ctx.conversationId, adminId: ctx.adminId, userId: Number(ctx.userId), marketplaceId: ctx.marketplaceId, days: a['days'], start_date: a['start_date'], end_date: a['end_date'], deferQueue: deferred });
      if (deferred) ctx.onTaskStarted!(t.task_id, Number(ctx.userId));
      return {
        status: deferred ? 'starting' : t.status, task_id: t.task_id, period: `${t.period.from} to ${t.period.to}`,
        note: 'It starts as soon as your reply is sent, and its full result is posted in this chat right below your reply. Say it has started and which period it covers. Do not say how long it takes, do not promise to wait, and do not make up its results.',
      };
    } catch (err) {
      if (err instanceof TaskRefused) throw new ToolRefused(err.message);
      throw err;
    }
  },

  async list_search_terms(ctx, a) {
    const per = periodOf(a);
    if (a['ad_type'] === 'SD') throw new ToolRefused('Sponsored Display has no search terms. Use list_keywords with ad_type SD for its targets.');
    const adType = a['ad_type'] === 'SB' ? 'SB' : 'SP';
    const base = SEARCH_TERM_REPORT[adType];
    const sp = spCols(spWindowOf(a['attribution']));
    const R = adType === 'SP' ? { ...base, sales: sp.sales, orders: sp.orders } : base;
    const where = ['marketplace_id = ?', 'report_date BETWEEN ? AND ?', 'search_term IS NOT NULL', "search_term <> ''"];
    const params: unknown[] = [ctx.marketplaceId, per.from, per.to];
    if (a['campaign_id']) { where.push('campaign_id = ?'); params.push(String(a['campaign_id'])); }
    const having = a['only_no_sales'] ? 'HAVING spend > 0 AND sales = 0' : a['only_converting'] ? 'HAVING orders > 0' : '';
    const col: Record<string, string> = { spend: 'spend', sales: 'sales', orders: 'orders', clicks: 'clicks', acos: 'acos_v' };
    const by = col[String(a['sort_by'] ?? 'spend')] ?? 'spend';
    const limit = clampInt(a['limit'], 1, PAGE_MAX, 20);
    const offset = clampInt(a['offset'], 0, MAX_OFFSET, 0);
    // One row per search term (case and spacing ignored), across every campaign it ran in.
    const term = normalizedSql('search_term');
    const grouped = `SELECT ${term} AS term, SUM(cost) AS spend, SUM(${R.sales}) AS sales, SUM(${R.orders}) AS orders, SUM(clicks) AS clicks,
              CASE WHEN SUM(${R.sales}) > 0 THEN SUM(cost) / SUM(${R.sales}) * 100 ELSE 999999 END AS acos_v
         FROM ${R.table}
        WHERE ${where.join(' AND ')}
        GROUP BY ${term} ${having}`;
    const pool = getTenantPool(ctx.dbName);
    const [[rows], [tot]] = await Promise.all([
      pool.query<RowDataPacket[]>(`${grouped} ORDER BY ${by} ${a['order'] === 'asc' ? 'ASC' : 'DESC'}, term ASC LIMIT ? OFFSET ?`, [...params, limit, offset]),
      pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS n, SUM(spend) AS spend, SUM(sales) AS sales, SUM(orders) AS orders, SUM(clicks) AS clicks, SUM(sales IS NULL) AS no_sales FROM (${grouped}) x`, params),
    ]);
    const list = rows as RowDataPacket[];
    // Where each term ran (campaign / ad group), one query for the page: the campaign it sold
    // best in is shown, and the targeting check looks at every one.
    const sources = new Map<string, Array<{ campaign_id: string; ad_group_id: string; sales: number; spend: number }>>();
    if (list.length) {
      const terms = list.map((r) => String(r['term']));
      const [src] = await pool.query<RowDataPacket[]>(
        `SELECT ${term} AS term, campaign_id, ad_group_id, SUM(${R.sales}) AS sales, SUM(cost) AS spend
           FROM ${R.table} WHERE ${where.join(' AND ')} AND ${term} IN (${marks(terms.length)})
          GROUP BY ${term}, campaign_id, ad_group_id`,
        [...params, ...terms],
      );
      for (const r of src as RowDataPacket[]) {
        const k = String(r['term']);
        sources.set(k, [...(sources.get(k) ?? []), { campaign_id: String(r['campaign_id'] ?? ''), ad_group_id: String(r['ad_group_id'] ?? ''), sales: Number(r['sales'] ?? 0), spend: Number(r['spend'] ?? 0) }]);
      }
      for (const v of sources.values()) v.sort((x, y) => y.sales - x.sales || y.spend - x.spend || x.campaign_id.localeCompare(y.campaign_id));
    }
    const check = a['check_targeting'] ?? a['only_converting'];
    const targeting = check && list.length
      ? await searchTermTargeting.check(ctx.dbName, ctx.marketplaceId, adType, list.map((r) => ({ term: String(r['term']), sources: sources.get(String(r['term'])) ?? [] })))
      : null;
    const totals = totalsOf((tot as RowDataPacket[])[0]);
    return {
      period: per.label, ad_type: adType, ...(await coverage(ctx, R.table, per)), attribution: attributionOf(adType, a['attribution'], per),
      currency: currencySymbolFor(ctx.marketplaceId), result: pageInfo(offset, list.length, totals.rows), totals_all_matching: totals,
      search_terms: list.map((r) => {
        const spend = r2(Number(r['spend'] ?? 0)), sales = salesOf(r['sales']);
        const src = sources.get(String(r['term'])) ?? [];
        return {
          term: r['term'], spend, sales, orders: r['orders'] == null ? null : Number(r['orders']), clicks: Number(r['clicks'] ?? 0), acos: acosOrNull(spend, sales),
          // The campaign / ad group it sold best in (then spent most); `campaigns` = how many it ran in.
          campaign_id: src[0]?.campaign_id ?? null, ad_group_id: src[0]?.ad_group_id ?? null, campaigns: new Set(src.map((x) => x.campaign_id)).size,
          ...(targeting ? { targeting: targeting.get(String(r['term'])) ?? null } : {}),
        };
      }),
    };
  },

  async search_term_ngrams(ctx, a) {
    const per = periodOf(a);
    const adTypes: SearchTermAdType[] = a['ad_type'] === 'SP' ? ['SP'] : a['ad_type'] === 'SB' ? ['SB'] : ['SP', 'SB'];
    const size = Number(a['size']);
    const limit = clampInt(a['limit'], 1, PAGE_MAX, 25);
    const offset = clampInt(a['offset'], 0, MAX_OFFSET, 0);
    const r = await ngramInsights(ctx.dbName, ctx.marketplaceId, per, {
      adTypes, spWindow: spWindowOf(a['attribution']), sizes: [1, 2, 3].includes(size) ? [size] : undefined,
      sortBy: a['sort_by'] as NgramSort | undefined, onlyWasted: a['only_wasted'] === true,
      contains: typeof a['contains'] === 'string' ? a['contains'] : undefined, limit, offset,
    });
    return {
      period: per.label, ad_types: adTypes, ...(await coverage(ctx, SEARCH_TERM_REPORT[adTypes[0]!].table, per)),
      attribution: attributionOf(adTypes.length === 1 ? adTypes[0]! : 'SP', a['attribution'], per),
      currency: currencySymbolFor(ctx.marketplaceId),
      search_terms_read: r.terms_read, totals_all_terms: r.totals,
      waste_rule: `no order in any term, ${r.waste_min_clicks}+ clicks (from the account's conversion rate), in 2+ different terms`,
      wasted_spend_by_size: r.wasted_spend,
      wasted_terms_total: {
        search_terms: r.wasted_terms.terms, spend: r.wasted_terms.spend, clicks: r.wasted_terms.clicks, orders: 0,
        meaning: `Together the wasted words/phrases appear in ${r.wasted_terms.terms} search terms, each counted once, that cost ${currencySymbolFor(ctx.marketplaceId)}${r.wasted_terms.spend} in ${per.label} and brought no order. This is what blocking all of them would have saved over this period (not a forecast). Quote this figure, never the sum of the grams.`,
      },
      note: 'A term adds to each of its words and pairs, so gram figures overlap: do not add grams together or compare a gram with the account total as a share.',
      result: pageInfo(offset, r.grams.length, r.total_matching),
      grams: r.grams.map((g) => ({ gram: g.gram, words: g.size, terms: g.terms, spend: g.spend, sales: g.sales, orders: g.orders, clicks: g.clicks, acos: g.acos, cvr: g.cvr, wasted: g.wasted })),
    };
  },

  async branded_split(ctx, a) {
    const per = periodOf(a);
    const adTypes: SearchTermAdType[] = a['ad_type'] === 'SP' ? ['SP'] : a['ad_type'] === 'SB' ? ['SB'] : ['SP', 'SB'];
    const r = await brandedSplit(ctx.dbName, ctx.marketplaceId, per, {
      adTypes, spWindow: spWindowOf(a['attribution']),
      extraBrands: typeof a['extra_brands'] === 'string' ? a['extra_brands'] : undefined, top: clampInt(a['top'], 0, 25, 10),
    });
    return {
      period: per.label, ad_types: adTypes, ...(await coverage(ctx, SEARCH_TERM_REPORT[adTypes[0]!].table, per)),
      attribution: attributionOf(adTypes.length === 1 ? adTypes[0]! : 'SP', a['attribution'], per),
      currency: currencySymbolFor(ctx.marketplaceId),
      brands_used: r.brands_used.length ? r.brands_used : 'none found in the listings: ask the admin for the brand name and pass it as extra_brands',
      own_asins: r.own_asins, branded: r.branded, non_branded: r.non_branded,
    };
  },

  async search_term_trend(ctx, a) {
    const per = periodOf({ end_date: a['end_date'], days: 1 });
    const adTypes: SearchTermAdType[] = a['ad_type'] === 'SP' ? ['SP'] : a['ad_type'] === 'SB' ? ['SB'] : ['SP', 'SB'];
    const terms = Array.isArray(a['terms']) ? (a['terms'] as unknown[]).map(String).filter(Boolean).slice(0, 10) : undefined;
    const r = await searchTermTrend(ctx.dbName, ctx.marketplaceId, per.to, {
      adTypes, spWindow: spWindowOf(a['attribution']), terms,
      months: clampInt(a['months'], 2, 18, 6), top: clampInt(a['top'], 1, 10, 5),
    });
    return {
      period: `${r.from} to ${r.to}`, ad_types: adTypes, ...(await coverage(ctx, SEARCH_TERM_REPORT[adTypes[0]!].table, { from: r.from, to: r.to })),
      attribution: attributionOf(adTypes.length === 1 ? adTypes[0]! : 'SP', a['attribution'], { from: r.from, to: r.to }),
      currency: currencySymbolFor(ctx.marketplaceId),
      note: 'A month before data_available_from has no data, it is not a month without sales.',
      terms: r.terms, all_search_terms: r.all_terms,
    };
  },

  async match_type_compare(ctx, a) {
    const per = periodOf(a);
    const rows = await matchTypeCompare(ctx.dbName, ctx.marketplaceId, per, {
      spWindow: spWindowOf(a['attribution']), campaignId: a['campaign_id'] ? String(a['campaign_id']) : undefined,
    });
    return {
      period: per.label, ...(await coverage(ctx, 'sp_targeting_report', per)), attribution: attributionOf('SP', a['attribution'], per),
      currency: currencySymbolFor(ctx.marketplaceId), match_types: rows,
    };
  },

  async profit_by_asin(ctx, a) {
    const per = periodOf(a);
    const fee = Number(a['fee_pct']);
    const r = await profitService.report(ctx.dbName, ctx.marketplaceId, { from: per.from, to: per.to }, { feePct: Number.isFinite(fee) ? fee : null });
    const rows = a['only'] === 'losing' ? r.rows.filter((x) => x.loses_money_after_ads)
      : a['only'] === 'missing_cogs' ? r.rows.filter((x) => x.missing_cogs && x.sales > 0) : r.rows;
    const limit = clampInt(a['limit'], 1, PAGE_MAX, 20);
    const offset = clampInt(a['offset'], 0, MAX_OFFSET, 0);
    return {
      period: per.label, currency: r.currency, compared_with: r.compared_with, fee_pct: r.fee_pct,
      totals: r.totals, previous_totals: r.previous, notes: r.notes,
      result: pageInfo(offset, rows.slice(offset, offset + limit).length, rows.length),
      products: rows.slice(offset, offset + limit).map(({ image: _image, ...x }) => x),
    };
  },

  async compare_periods(ctx, a) {
    const per = periodOf(a);
    const against: CompareAgainst = a['against'] === 'previous_period' ? 'previous_period' : 'last_year';
    const earlier = comparisonPeriod(per, against);
    const [now, before, coverNow, coverBefore, ordersBefore] = await Promise.all([
      periodFigures(ctx.dbName, ctx.marketplaceId, per),
      periodFigures(ctx.dbName, ctx.marketplaceId, earlier),
      coverage(ctx, 'sp_targeting_report', per),
      coverage(ctx, 'sp_targeting_report', earlier),
      coverage(ctx, 'order_report_data', earlier, 'purchase_date_n'),
    ]);
    const types = ['SP', 'SB', 'SD'] as const;
    // A period the stored reports do not reach has no figures: unknown, never 0.
    const adsMissing = !periodHasData(coverBefore, earlier);
    const storeMissing = !periodHasData(ordersBefore, earlier);
    const unknown = (k: PeriodKpis): PeriodKpis => ({ spend: Number.NaN, sales: Number.NaN, orders: Number.NaN, store_sales: k.store_sales });
    const beforeKpis: PeriodKpis = { ...(adsMissing ? unknown(before) : before), store_sales: storeMissing ? null : before.store_sales };
    const clean = (rows: ReturnType<typeof compareKpis>) => rows.map((r) => ({ ...r, before: r.before != null && Number.isFinite(r.before) ? r.before : null }));
    return {
      period: per.label, compared_with: { ...earlier, against }, currency: currencySymbolFor(ctx.marketplaceId),
      ...(adsMissing || storeMissing ? {
        earlier_period_note: `No stored ${[adsMissing ? 'advertising reports' : '', storeMissing ? 'orders' : ''].filter(Boolean).join(' or ')} for ${earlier.from} to ${earlier.to}: those figures are unknown, not zero.`,
      } : {}),
      comparison: clean(compareKpis(now, beforeKpis)),
      by_ad_type: types.map((t) => ({
        ad_type: t,
        rows: clean(compareKpis({ ...now.by_ad_type[t], store_sales: null }, adsMissing ? unknown(before) : { ...before.by_ad_type[t], store_sales: null }))
          .filter((r) => !r.metric.startsWith('store') && !r.metric.startsWith('tacos')),
      })),
      data_now: coverNow, data_earlier: coverBefore, orders_data_earlier: ordersBefore,
      note: 'Ad figures come from the campaign reports (SP 7-day, SB and SD 14-day attribution); the newest days can still be settling.',
    };
  },

  async asin_sales_change(ctx, a) {
    const asin = String(a['asin'] ?? '').trim();
    if (!/^[A-Za-z0-9]{10}$/.test(asin)) return { error: 'Give a 10-character ASIN.' };
    const per = periodOf(a);
    const against: CompareAgainst = a['against'] === 'last_year' ? 'last_year' : 'previous_period';
    const r = await asinSalesChange(ctx.dbName, ctx.marketplaceId, asin, { from: per.from, to: per.to }, against, spWindowOf(a['attribution']));
    return {
      period_label: per.label, currency: currencySymbolFor(ctx.marketplaceId), ...r,
      ...(r.reasons.length ? {} : { reasons_note: 'No figure moved enough to name a reason (20% for ads and sales, 5% for price).' }),
      note: 'Ad figures are Sponsored Products for this product only; Sponsored Brands and Display are not split by product.',
    };
  },

  async metric_trend(ctx, a) {
    const per = periodOf(a);
    const span = Math.round((Date.parse(per.to) - Date.parse(per.from)) / DAY) + 1;
    const g: Granularity = GRANULARITIES.includes(a['group_by'] as Granularity) ? a['group_by'] as Granularity : span <= 31 ? 'day' : span <= 190 ? 'week' : 'month';
    const buckets = bucketCount(per.from, per.to, g);
    if (buckets > MAX_BUCKETS) throw new ToolRefused(`That would be ${buckets} ${g}s. Group by ${g === 'day' ? 'week or month' : 'month'} or pick a shorter period.`);
    const adTypes = (['SP', 'SB', 'SD'] as const).filter((t) => !a['ad_type'] || a['ad_type'] === t);
    const sp = spCols(spWindowOf(a['attribution']));
    const SRC: Record<'SP' | 'SB' | 'SD', { table: string; sales: string; orders: string }> = {
      SP: { table: 'sp_targeting_report', sales: sp.sales, orders: sp.orders },
      SB: { table: 'sb_campaigns_report', sales: 'sales', orders: 'purchases' },
      SD: { table: 'sd_campaigns_report', sales: 'sales', orders: 'purchases' },
    };
    const cid = a['campaign_id'] ? String(a['campaign_id']) : null;
    const pool = getTenantPool(ctx.dbName);
    const unavailable: string[] = [];
    const parts = await Promise.all(adTypes.map(async (t): Promise<RawBucket[]> => {
      const R = SRC[t];
      const b = bucketSql('report_date', g);
      try {
        const [rows] = await pool.query<RowDataPacket[]>(
          `SELECT ${b} AS bucket, SUM(impressions) AS impressions, SUM(clicks) AS clicks, SUM(cost) AS spend,
                  SUM(${R.sales}) AS sales, SUM(${R.orders}) AS orders, COUNT(DISTINCT report_date) AS days
             FROM \`${R.table}\`
            WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?${cid ? ' AND campaign_id = ?' : ''}
            GROUP BY ${b}`,
          [ctx.marketplaceId, per.from, per.to, ...(cid ? [cid] : [])],
        );
        return (rows as RowDataPacket[]).map((r) => ({
          bucket: String(r['bucket']), impressions: Number(r['impressions'] ?? 0), clicks: Number(r['clicks'] ?? 0), spend: Number(r['spend'] ?? 0),
          sales: Number(r['sales'] ?? 0), orders: Number(r['orders'] ?? 0), days: Number(r['days'] ?? 0),
        }));
      } catch {
        // A table this account does not have (or that cannot be read) is said, never read as zero.
        unavailable.push(t);
        return [];
      }
    }));
    const rows = buildTrend(parts, per, g);
    const wanted = Array.isArray(a['metrics']) && (a['metrics'] as unknown[]).length ? new Set((a['metrics'] as unknown[]).map(String)) : null;
    const KEEP = new Set(['bucket', 'from', 'to', 'days_with_data', 'partial', 'vs_previous']);
    const shown = wanted ? rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => KEEP.has(k) || wanted.has(k)))) : rows;
    const tot = rows.reduce((t, r) => ({ spend: t.spend + r.spend, sales: t.sales + r.sales, orders: t.orders + r.orders, clicks: t.clicks + r.clicks, impressions: t.impressions + r.impressions }), { spend: 0, sales: 0, orders: 0, clicks: 0, impressions: 0 });
    const oneAd = adTypes.length === 1 ? adTypes[0]! : null;
    return {
      period: per.label, group_by: g, ad_types: adTypes, ...(cid ? { campaign_id: cid } : {}), currency: currencySymbolFor(ctx.marketplaceId),
      ...(await coverage(ctx, SRC[adTypes[0]!].table, per)),
      attribution: attributionOf(oneAd ?? 'MIXED', oneAd === 'SP' ? a['attribution'] : null, per),
      ...(unavailable.length ? { unavailable_ad_types: unavailable, note: `${unavailable.join(', ')} could not be read, so those ad types are missing from the figures.` } : {}),
      week_note: g === 'week' ? 'Weeks run Monday to Sunday; a bucket is named by its Monday.' : undefined,
      totals_all_buckets: {
        spend: r2(tot.spend), sales: r2(tot.sales), orders: tot.orders, clicks: tot.clicks, impressions: tot.impressions,
        acos: tot.sales > 0 ? r2((tot.spend / tot.sales) * 100) : null, roas: tot.spend > 0 ? r2(tot.sales / tot.spend) : null,
      },
      buckets: shown,
    };
  },

  async hourly_performance(ctx, a) {
    const ids = Array.isArray(a['campaign_ids']) ? (a['campaign_ids'] as unknown[]).map(String) : undefined;
    const h = await salesHeatmapService.heatmap(ctx.userId, { marketplaceId: ctx.marketplaceId, campaignIds: ids, days: clampInt(a['days'], 14, 90, 60) });
    const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const roll = rollupHeatmap(h.cells);
    return {
      source: h.source, source_note: h.source === 'ads' ? 'Hourly ad data (Amazon Marketing Stream).' : 'Order times from the orders report: sales and orders only, no ad cost.',
      timezone: h.timezone, currency: h.currency, start_date: h.start_date, end_date: h.end_date,
      total_sales: h.total_sales, total_orders: h.total_orders, enough_data: h.enough,
      busiest: h.peaks.map((p) => ({ day: DAYS[p.dow], hour: p.hour, vs_average: p.ratio })),
      by_hour: roll.by_hour, by_weekday: roll.by_weekday,
    };
  },

  async ppc_audit(ctx, a) {
    const per = periodOf(a);
    const r = await buildPpcAudit(ctx.dbName, ctx.marketplaceId, { from: per.from, to: per.to });
    return {
      period: per.label, currency: currencySymbolFor(ctx.marketplaceId), compared_with: r.prior_period,
      kpis: r.kpis, findings: r.findings, wasted_terms: r.wasted_terms, branded: r.branded, match_types: r.match_types,
      budgets_today: r.budgets_today, organic_vs_paid: r.organic, top_campaigns: r.top_campaigns, worst_acos_campaigns: r.worst_acos_campaigns,
      unavailable: r.unavailable, pdf: 'The Dashboard has a "PPC audit (PDF)" button for the same audit.',
    };
  },

  async budget_today(ctx, a) {
    const limit = clampInt(a['limit'], 1, PAGE_MAX, 20);
    const offset = clampInt(a['offset'], 0, MAX_OFFSET, 0);
    const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).map(String) : undefined);
    const r = await budgetToday(ctx.dbName, ctx.marketplaceId, {
      adTypes: list(a['ad_types']) as BudgetAdType[] | undefined, levels: list(a['levels']) as PaceLevel[] | undefined, limit, offset,
    });
    return {
      currency: currencySymbolFor(ctx.marketplaceId), local_date: r.local_date, time_zone: r.time_zone, day_gone_pct: r.day_gone_pct,
      counts: r.counts, result: pageInfo(offset, r.campaigns.length, r.total_matching), campaigns: r.campaigns,
      portfolios: r.portfolios, unavailable: r.unavailable, not_answered: r.not_answered,
      note: 'Campaign figures are the live budget usage from Amazon. Portfolio spend uses reports, which run a day or more behind, plus the live spend of today.',
    };
  },

  async organic_vs_paid(ctx, a) {
    const per = periodOf(a);
    const limit = clampInt(a['limit'], 1, PAGE_MAX, 20);
    const offset = clampInt(a['offset'], 0, MAX_OFFSET, 0);
    const r = await organicVsPaid(ctx.dbName, ctx.marketplaceId, per, {
      spWindow: spWindowOf(a['attribution']), asins: Array.isArray(a['asins']) ? (a['asins'] as unknown[]).map(String) : undefined,
      sortBy: a['sort_by'] as 'total' | 'paid' | 'organic' | 'paid_share' | undefined, limit, offset,
    });
    return {
      period: per.label, ...(await coverage(ctx, 'order_report_data', per, 'purchase_date_n')), attribution: attributionOf('SP', a['attribution'], per),
      currency: currencySymbolFor(ctx.marketplaceId), totals: r.totals, paid_sources: r.paid_sources,
      note: 'Ads count sales by click date, orders by order date: recent days and slow products can show paid above total.',
      result: pageInfo(offset, r.rows.length, r.total_matching), products: r.rows,
    };
  },

  async list_products(ctx, a) {
    const per = periodOf(a);
    const cols = spCols(spWindowOf(a['attribution']));
    const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
      `SELECT UPPER(advertised_asin) AS asin, MAX(advertised_sku) AS sku, SUM(cost) AS spend, SUM(${cols.sales}) AS sales, SUM(${cols.orders}) AS orders
         FROM sp_advertised_product_report
        WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND advertised_asin IS NOT NULL AND advertised_asin <> ''
        GROUP BY UPPER(advertised_asin) ORDER BY sales DESC, spend DESC, asin ASC LIMIT 300`,
      [ctx.marketplaceId, per.from, per.to],
    );
    const list = rows as RowDataPacket[];
    const titles = new Map<string, string>();
    if (list.length) {
      const [t] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
        `SELECT UPPER(asin1) AS asin, MAX(item_name) AS title FROM product_report_data
          WHERE marketplace_id = ? AND asin1 IN (${marks(list.length)}) GROUP BY UPPER(asin1)`,
        [ctx.marketplaceId, ...list.map((r) => String(r['asin']))],
      );
      for (const r of t as RowDataPacket[]) if (r['title']) titles.set(String(r['asin']), String(r['title']));
    }
    let out = list.map((r) => {
      const spend = r2(Number(r['spend'] ?? 0)), sales = r2(Number(r['sales'] ?? 0));
      return { asin: String(r['asin']), sku: r['sku'] ?? null, name: titles.get(String(r['asin']))?.slice(0, 120) ?? null, ad_spend: spend, ad_sales: sales, orders: Number(r['orders'] ?? 0), acos: acos(spend, sales) };
    });
    const nc = String(a['name_contains'] ?? '').toLowerCase();
    if (nc) out = out.filter((p) => (p.name ?? '').toLowerCase().includes(nc) || p.asin.toLowerCase().includes(nc));
    // Paged: the offset used to be ignored (not in the schema), so "the next page" returned the
    // same rows again (That Mouse, 7 Nov).
    const offset = clampInt(a['offset'], 0, MAX_OFFSET, 0);
    const shown = out.slice(offset, offset + clampInt(a['limit'], 1, PAGE_MAX, 20));
    const page = pageInfo(offset, shown.length, out.length);
    return {
      period: per.label, ...(await coverage(ctx, 'sp_advertised_product_report', per)), attribution: attributionOf('SP', a['attribution'], per),
      currency: currencySymbolFor(ctx.marketplaceId),
      // Ranked by ad sales from the 300 best-selling products; say when that was not all.
      result: { ...page, ...(list.length >= 300 ? { complete: false, note: `${page.note ? `${page.note} ` : ''}Only the 300 products with the most ad sales were looked at.` } : {}) },
      products: shown,
      scope_note: 'Only products with Sponsored Products ad activity in this period. Products never advertised are not here: use products_without_ads.',
    };
  },

  async list_ad_groups(ctx, a) {
    const cid = String(a['campaign_id'] ?? '');
    const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
      `SELECT ad_group_id, MAX(ad_group_name) AS name, COUNT(*) AS targets
         FROM all_targeting_list WHERE marketplace_id = ? AND campaign_id = ? AND ad_group_id IS NOT NULL
        GROUP BY ad_group_id`,
      [ctx.marketplaceId, cid],
    );
    return { campaign_id: cid, ad_groups: (rows as RowDataPacket[]).map((r) => ({ ad_group_id: String(r['ad_group_id']), name: r['name'], keywords_and_targets: Number(r['targets']) })) };
  },

  async recent_changes(ctx, a) {
    const filtered = ['days', 'start_date', 'end_date', 'kind', 'who'].some((k) => a[k] != null);
    if (!filtered) {
      const page = await changeUndoService.list(ctx.dbName, { marketplaceId: ctx.marketplaceId, who: 'all', since: null, search: '', page: 1 });
      return {
        changes: page.items.slice(0, clampInt(a['limit'], 1, 30, 15)).map((i) => describeForTool(i, page.currency)),
      };
    }
    const DAY_S = 86_400;
    if (a['start_date'] != null && !isYmd(a['start_date'])) throw new ToolRefused('start_date must be a date like 2026-12-01.');
    if (a['end_date'] != null && !isYmd(a['end_date'])) throw new ToolRefused('end_date must be a date like 2026-12-31.');
    if (a['kind'] != null && !isHistoryKind(a['kind'])) throw new ToolRefused(`kind must be one of: ${HISTORY_KINDS.join(', ')}.`);
    const who = ['all', 'you', 'auto', 'autopilot', 'outside'].includes(String(a['who'] ?? 'all')) ? String(a['who'] ?? 'all') as 'all' | 'you' | 'auto' | 'autopilot' | 'outside' : 'all';
    const today = ymd(new Date());
    const toDay = (a['end_date'] as string | undefined) ?? today;
    const fromDay = (a['start_date'] as string | undefined) ?? ymd(new Date(Date.parse(`${toDay}T00:00:00Z`) - (clampInt(a['days'], 1, 365, 30) - 1) * DAY));
    if (fromDay > toDay) throw new ToolRefused('The start date is after the end date.');
    if ((Date.parse(toDay) - Date.parse(fromDay)) / DAY + 1 > 366) throw new ToolRefused('Pick a range of at most a year.');
    const since = Math.floor(Date.parse(`${fromDay}T00:00:00Z`) / 1000);
    const until = Math.floor(Date.parse(`${toDay}T00:00:00Z`) / 1000) + DAY_S;
    const limit = clampInt(a['limit'], 1, 50, 30);
    const offset = clampInt(a['offset'], 0, MAX_OFFSET, 0);
    const r = await changeUndoService.listEvents(ctx.dbName, {
      marketplaceId: ctx.marketplaceId, who, since, until, kind: isHistoryKind(a['kind']) ? a['kind'] : null,
      page: Math.floor(offset / limit) + 1, pageSize: limit,
    });
    return {
      period: `${fromDay} to ${toDay} (UTC days)`, kind: a['kind'] ?? 'all kinds', who,
      returned: r.items.length, has_more: r.has_more, ...(r.has_more ? { next_offset: Math.floor(offset / limit) * limit + limit } : {}),
      note: 'Every change in the period, one row per change, newest first. An undone change and its undo both appear. These rows carry no can_undo.',
      changes: r.items.map((i) => describeEvent(i, r.currency)),
    };
  },

  async listing_content(ctx, a) {
    const listOf = (v: unknown, up: boolean): string[] =>
      (Array.isArray(v) ? v : v == null ? [] : [v]).map((x) => String(x ?? '').trim()).filter(Boolean).map((x) => (up ? x.toUpperCase() : x));
    const MAX = 10;
    const skus = [...new Set([...listOf(a['skus'], false), ...listOf(a['sku'], false)])];
    const asinsAsked = [...new Set([...listOf(a['asins'], true), ...listOf(a['asin'], true)])];
    if (!skus.length && !asinsAsked.length) throw new ToolRefused('Give a sku or an asin (or skus / asins for several).');
    const terms = [...new Set(listOf(a['check_terms'], false).map((t) => t.slice(0, 100)))].slice(0, 30);
    const notFound: string[] = [];
    for (const asin of asinsAsked) {
      const rows = await latestListings(ctx, { asin });
      // The active listing of the ASIN first; one SKU per ASIN.
      const row = rows.find((r) => String(r['status'] ?? '').toLowerCase() === 'active') ?? rows[0];
      if (row?.['seller_sku']) skus.push(String(row['seller_sku']));
      else notFound.push(`ASIN ${asin}`);
    }
    const unique = [...new Set(skus)];
    if (!unique.length) return { found: false, not_found: notFound, note: 'None of these are in this account\'s listings report.' };
    let results;
    try { results = await listingContentService.read(ctx.dbName, ctx.marketplaceId, unique.slice(0, MAX)); }
    catch (err) { throw new ToolRefused(err instanceof Error ? err.message : 'The listing could not be read.'); }
    return {
      ...(notFound.length ? { not_found: notFound } : {}),
      ...(unique.length > MAX ? { cut: `Only the first ${MAX} of ${unique.length} products were read.` } : {}),
      note: 'Content as the seller stored it on Amazon. A+ content and images are not included. Backend search terms exist only where the seller entered them.',
      products: results.map((r) => {
        if (!r.ok) return { sku: r.sku, read: false, reason: r.reason, message: r.message };
        const c = r.content;
        return {
          sku: c.sku, asin: c.asin, brand: c.brand, product_type: c.product_type, status: c.statuses,
          title: c.title, title_chars: c.title_chars, bullets: c.bullets,
          description: c.description ? c.description.slice(0, 1500) : null,
          backend_terms: c.backend_terms, backend_bytes: c.backend_bytes,
          amazon_issues: c.issues, facts: contentFacts(c),
          ...(terms.length ? { term_check: termCoverage(terms, c) } : {}),
        };
      }),
    };
  },

  async asin_market(ctx, a) {
    const raw = [...(Array.isArray(a['asins']) ? a['asins'] : []), ...(a['asin'] ? [a['asin']] : [])]
      .map((x) => String(x ?? '').trim().toUpperCase()).filter(Boolean);
    const asins = [...new Set(raw)];
    if (!asins.length) throw new ToolRefused('Give at least one ASIN.');
    const bad = asins.filter((x) => !/^[A-Z0-9]{10}$/.test(x));
    if (bad.length) throw new ToolRefused(`These are not ASINs (10 letters and digits): ${bad.slice(0, 5).join(', ')}.`);
    let res;
    try { res = await marketIntelService.read(ctx.dbName, ctx.marketplaceId, asins.slice(0, MARKET_MAX_ASINS)); }
    catch (err) { throw new ToolRefused(err instanceof Error ? err.message : 'The market read failed.'); }
    return {
      as_of: 'now (live from Amazon, kept up to 10 minutes)',
      ...(asins.length > MARKET_MAX_ASINS ? { cut: `Only the first ${MARKET_MAX_ASINS} of ${asins.length} ASINs were read.` } : {}),
      ...(res.problems.length ? { not_read: res.problems } : {}),
      note: 'New-condition offers for consumers. Seller ids are Amazon ids, not names. An ASIN with "no_buyable_offers" has nobody selling it new right now, which also happens for parent ASINs.',
      products: res.rows,
    };
  },

  async returns_report(ctx, a) {
    const per = periodOf(a);
    const asin = a['asin'] ? String(a['asin']).trim().toUpperCase() : undefined;
    if (asin && !/^[A-Z0-9]{10}$/.test(asin)) throw new ToolRefused('That is not an ASIN (10 letters and digits).');
    const r = await returnsService.report(ctx.dbName, ctx.marketplaceId, { from: per.from, to: per.to }, { asin, limit: clampInt(a['limit'], 1, 25, 15) });
    return { period: per.label, ...r };
  },

  async list_portfolios(ctx) {
    const list = await advertisingService.getAllPortfolios(ctx.userId, ctx.marketplaceId);
    return {
      currency: currencySymbolFor(ctx.marketplaceId),
      portfolios: (list as unknown as Array<Record<string, unknown>>).slice(0, 100).map((p) => {
        const b = (p['budget'] ?? {}) as Record<string, unknown>;
        // policy: MONTHLY_RECURRING resets each month; DATE_RANGE runs between the two dates; none = no cap.
        return {
          portfolio_id: String(p['portfolioId'] ?? ''), name: p['name'] ?? null, state: p['state'] ?? null,
          budget: b['amount'] ?? null, budget_policy: b['policy'] ?? null,
          budget_start_date: b['startDate'] ?? null, budget_end_date: b['endDate'] ?? null,
          in_budget: p['inBudget'] ?? null,
        };
      }),
    };
  },

  /**
   * Live from Amazon (the same cached listing as the stock-but-no-campaign popup). It used to
   * read advertising_product_ads, a lazy cache of ads someone had opened, and so answered "no
   * ads" for live, spending campaigns (That Mouse, 6 and 7 Nov).
   */
  async list_product_ads(ctx, a) {
    const asin = String(a['asin'] ?? '').trim().toUpperCase();
    const cid = String(a['campaign_id'] ?? '').trim();
    const states = a['include_archived'] === true ? ['ENABLED', 'PAUSED', 'ARCHIVED'] : ['ENABLED', 'PAUSED'];
    let all: Array<{ adId: string; adType: string; state: string; campaignId: string; adGroupId: string; asin?: string; sku?: string }>;
    let source: Record<string, unknown>;
    try {
      const live = await unadvertisedProductsService.liveAds(ctx.dbName, ctx.marketplaceId, 'any');
      all = live.ads;
      source = {
        source: 'Amazon (live product ad list)', read_at: new Date(live.readAt).toISOString().slice(0, 16).replace('T', ' '),
        ...(live.skipped.length ? { not_read: `${live.skipped.join(' and ')} ads could not be read from Amazon just now, so they are missing here.` } : {}),
      };
    } catch (err) {
      all = await cachedProductAds(ctx);
      source = {
        source: "Bid Bison's partial copy (Amazon could not be read)",
        reliability: `Amazon's product ad list could not be read (${(err as Error).message.slice(0, 120)}). This copy only holds ads someone has opened in Bid Bison, so ads can be missing: say so and do not conclude a product or campaign has no ads.`,
      };
    }
    const skuToAsin = await skuAsinMap(ctx, all.filter((x) => !x.asin && x.sku).map((x) => String(x.sku)));
    const asinOf = (x: { asin?: string; sku?: string }): string => (x.asin || (x.sku ? skuToAsin.get(x.sku) : '') || '').toUpperCase();
    const inScope = all.filter((x) => (!asin || asinOf(x) === asin) && (!cid || x.campaignId === cid));
    const matching = inScope.filter((x) => states.includes(x.state.toUpperCase()));
    const offset = clampInt(a['offset'], 0, MAX_OFFSET, 0);
    const shown = matching.slice(offset, offset + clampInt(a['limit'], 1, PAGE_MAX, 30));
    const [names, conflicts] = await Promise.all([
      campaignNames(ctx, [...new Set(shown.map((x) => x.campaignId))]),
      // Spend in the ad report from an ad Amazon's list does not hold: one of the two is wrong.
      asin || cid ? reportedAds(ctx, { asins: asin ? [asin] : undefined, campaignId: cid || undefined }, daysAgo(60)) : Promise.resolve([]),
    ]);
    const known = new Set(all.map((x) => x.adId));
    const missing = conflicts.filter((r) => r.ad_id && !known.has(r.ad_id));
    const hiddenByState = inScope.length - matching.length;
    return {
      ...source,
      looked_for: { ...(asin ? { asin } : {}), ...(cid ? { campaign_id: cid } : {}), states },
      result: pageInfo(offset, shown.length, matching.length),
      ...(hiddenByState ? { other_states: `${hiddenByState} more ad(s) are archived; pass include_archived to list them.` } : {}),
      product_ads: shown.map((x) => ({
        product_ad_id: x.adId, ad_type: x.adType, asin: asinOf(x) || null, sku: x.sku ?? null, state: x.state,
        campaign_id: x.campaignId, campaign: names.get(x.campaignId)?.name ?? null, campaign_state: names.get(x.campaignId)?.state ?? null,
        ad_group_id: x.adGroupId,
      })),
      ...(missing.length || (!inScope.length && conflicts.length)
        ?{ data_conflict: conflictNote(missing.length ? missing : conflicts, 'the product ad list') }
        : {}),
    };
  },

  /**
   * The Dashboard popup's own list ("products with stock and no campaign"), through the same
   * service, so B Mate and the popup can never disagree. Never answered from other lookups.
   */
  async products_without_ads(ctx, a) {
    const scope = a['scope'] === 'no_running_campaign' ? 'running' : 'any';
    const res = await unadvertisedProductsService.list(ctx.userId, ctx.marketplaceId, { scope, waitMs: ADS_WAIT_MS, all: true });
    const what = scope === 'running'
      ? 'Active listings with stock and no running product ad (no enabled ad in a campaign and ad group that are on), read live from Amazon. Products a stock rule paused are left out.'
      : 'Active listings with stock and no product ad at all on Amazon (not even a paused or archived one, in Sponsored Products, Display or Brands): the same list as the Dashboard popup.';
    if (res.pending) {
      return { status: 'still_reading_amazon', note: "Amazon's ad list for this account is large and is still being read, so it is not known yet which products are advertised. Say exactly that and ask the admin to ask again in a minute. Do not answer from other lookups." };
    }
    if (res.unavailable) {
      return { status: 'unavailable', note: `${res.unavailable} So it is not known which products are advertised. Say so; do not answer from other lookups.` };
    }
    const min = a['min_units'] == null ? null : Number(a['min_units']);
    const max = a['max_units'] == null ? null : Number(a['max_units']);
    const filtered = res.products.filter((p) => (min == null || p.stock >= min) && (max == null || p.stock <= max));
    // An ASIN in this list with recent ad spend contradicts Amazon's ad list: it is taken out
    // and named, so the answer is never a confident table built on a contradiction.
    const spent = await reportedAds(ctx, { asins: filtered.map((p) => p.asin) }, daysAgo(scope === 'any' ? 60 : 3));
    const conflictAsins = new Set(spent.map((r) => r.asin));
    const clean = filtered.filter((p) => !conflictAsins.has(p.asin));
    const offset = clampInt(a['offset'], 0, MAX_OFFSET, 0);
    const shown = clean.slice(offset, offset + clampInt(a['limit'], 1, PAGE_MAX, 50));
    return {
      what,
      ...(res.skipped?.length ? { not_read: `${res.skipped.join(' and ')} ads could not be read from Amazon, so products advertised only there may be listed. Say so.` } : {}),
      stock_note: 'units_in_stock is fulfillable units (FBA inventory report, the figure Seller Central shows as available; the listings report for seller-fulfilled), the same figure the stock rule uses. stock_as_of is when that report was saved: Seller Central may have moved since, so say the time with the figure. days_of_cover is units over the last 30 days of sales (null = not known; no_recent_sales = no sales to measure).',
      stock_as_of: res.stock_as_of ?? null,
      without_ads_any_stock: res.count,
      ...(res.left_out_low_stock ? { left_out_low_stock: res.left_out_low_stock, left_out_note: 'Products left out: a switched-on stock rule would pause their ads straight away (days of cover under its pause level). Say how many.' } : {}),
      ...(min != null || max != null ? { filter: { min_units: min, max_units: max } } : {}),
      result: pageInfo(offset, shown.length, clean.length),
      products: shown.map((p) => ({
        asin: p.asin, sku: p.sku, title: p.title?.slice(0, 120) ?? null, units_in_stock: p.stock,
        days_of_cover: p.days_of_cover ?? null, ...(p.no_recent_sales ? { no_recent_sales: true } : {}), ...(p.low_stock ? { low_stock: true } : {}),
        stock_as_of: p.stock_as_of ?? null, ...(p.is_new ? { new_launch: true } : {}),
      })),
      ...(spent.length ? { data_conflict: conflictNote(spent, scope === 'any' ? 'the product ad list' : 'the running ad list') } : {}),
    };
  },

  async list_negatives(ctx, a) {
    const out = await advertisingService.listNegativeTargeting(ctx.userId, {
      marketplace_id: ctx.marketplaceId,
      ...(a['campaign_id'] ? { campaign_id: String(a['campaign_id']) } : {}),
      ...(a['search'] ? { search: String(a['search']) } : {}),
      page: 1, pageSize: clampInt(a['limit'], 1, 50, 30),
    });
    return {
      totals: out.totals,
      negatives: (out.records as Array<Record<string, unknown>>).map((r) => ({
        id: r['id'], kind: r['entity'], level: r['level'], value: r['value'], match_type: r['match_type'], campaign_id: r['campaign_id'], ad_group_id: r['ad_group_id'],
      })),
    };
  },

  async get_placements(ctx, a) {
    const data = await advertisingService.getCampaignPlacements(ctx.userId, { marketplace_id: ctx.marketplaceId, campaign_id: String(a['campaign_id'] ?? '') });
    return { campaign_id: a['campaign_id'], bidding: data };
  },

  async list_automations(ctx) {
    const [strategies, rules, schedules, settings, plans, owned] = await Promise.all([
      rulePresetService.listActiveStrategies(ctx.userId, ctx.marketplaceId).catch(() => ({ records: [] as Array<Record<string, unknown>> })),
      advertisingService.listRules(ctx.userId, { marketplace_id: ctx.marketplaceId, rule_mode_not: 'AI_STRATEGY', page: 1, pageSize: 100 } as never)
        .catch(() => ({ records: [] as Array<Record<string, unknown>> })),
      advertisingService.listDayparting(ctx.userId, { marketplace_id: ctx.marketplaceId } as never).catch(() => [] as unknown),
      autopilotRepository.getSettings(ctx.dbName, ctx.marketplaceId).catch(() => null),
      autopilotService.listPlans(ctx.userId, { marketplace_id: ctx.marketplaceId }, 5, 0).catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
      autopilotRepository.listOwnMasterIds(ctx.dbName, ctx.marketplaceId).catch(() => new Set<number>()),
    ]);
    const sched = (Array.isArray(schedules) ? schedules : ((schedules as { records?: unknown[] })?.records ?? [])) as Array<Record<string, unknown>>;
    return {
      ai_strategies: (strategies.records as Array<Record<string, unknown>>).map((s) => ({
        id: Number(s['id']), name: s['name'], on: s['rule_status'] === 'ACTIVE', preset_key: s['preset_key'], preset: s['preset_name'],
        ad_type: s['ad_type'], target_acos: s['target_acos'], campaigns: Object.values((s['campaign_list'] ?? {}) as Record<string, string>).slice(0, 20),
        campaign_count: Object.keys((s['campaign_list'] ?? {}) as object).length, run_by_autopilot: owned.has(Number(s['id'])), last_run_at: s['last_run_at'] ?? null,
        // A strategy can only switch within its ad type; listing the choices saves refused tries.
        can_switch_to: listPresetsForClient()
          .filter((p) => p.ad_type === (s['ad_type'] ?? 'SPONSORED_PRODUCTS') && p.key !== s['preset_key'])
          .map((p) => ({ preset_key: p.key, name: noEmDash(p.name), needs_break_even: p.needs_break_even })),
      })),
      custom_rules: (rules.records as Array<Record<string, unknown>>).map((r) => ({
        id: Number(r['id']), name: noEmDash(r['name'] == null ? null : String(r['name'])), on: r['rule_status'] === 'ACTIVE', type: r['rule_type'] ?? null,
        campaign_count: Object.keys((r['campaign_list'] ?? {}) as object).length,
      })),
      dayparting_schedules: sched.map((d) => ({
        id: Number(d['id']), name: d['name'], on: ['1', 'ACTIVE', 'true'].includes(String(d['status']).toUpperCase()), source: d['source'] ?? 'manual',
      })),
      autopilot: settings
        ? { mode: settings.mode, paused: settings.paused_at != null, target_acos: settings.target_acos, monthly_budget_cap: settings.monthly_budget_cap }
        : { mode: 'off' },
      autopilot_latest_plans: ((plans as { rows: Array<Record<string, unknown>> }).rows ?? []).map((p) => ({ plan_id: Number(p['id']), status: p['status'], created_at: p['created_at'] ?? null })),
    };
  },

  async sales_summary(ctx, a) {
    const per = periodOf(a);
    const { flat } = await campaignTotals(ctx, per.from, per.to);
    let spend = 0, adSales = 0, orders = 0;
    for (const v of flat.values()) { spend += v.kpi?.spend ?? 0; adSales += v.kpi?.sales ?? 0; orders += v.kpi?.orders ?? 0; }
    const store = await storeSales(ctx, per.from, per.to, spend);
    return {
      period: per.label, currency: currencySymbolFor(ctx.marketplaceId),
      ...(await coverage(ctx, 'order_report_data', per, 'purchase_date_n')),
      ad_spend: r2(spend), ad_sales: r2(adSales), ad_orders: Math.round(orders), acos: acos(spend, adSales),
      ...store,
      note: 'total_sales is every order (the dashboard Total Sales). TACoS = ad spend / total sales. Ad sales are credited by Amazon up to 7 days after a click, so they can be higher than order sales for short periods.',
    };
  },

  async list_stock(ctx, a) {
    const pool = getTenantPool(ctx.dbName);
    let asins: string[];
    if (a['asin']) asins = [String(a['asin']).trim().toUpperCase()];
    else if (a['all_products']) {
      // Every active listing: products never advertised are not in the ad report below.
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT DISTINCT UPPER(asin1) AS asin FROM product_report_data
          WHERE marketplace_id = ? AND asin1 IS NOT NULL AND asin1 <> '' AND UPPER(COALESCE(status, '')) = 'ACTIVE' LIMIT 2000`,
        [ctx.marketplaceId],
      );
      asins = (rows as RowDataPacket[]).map((r) => String(r['asin']));
    } else {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT UPPER(advertised_asin) AS asin FROM sp_advertised_product_report
          WHERE marketplace_id = ? AND report_date >= ? AND advertised_asin IS NOT NULL AND advertised_asin <> ''
          GROUP BY UPPER(advertised_asin) ORDER BY SUM(sales7d) DESC LIMIT 200`,
        [ctx.marketplaceId, daysAgo(30)],
      );
      asins = (rows as RowDataPacket[]).map((r) => String(r['asin']));
    }
    if (!asins.length) return { products: [], note: a['all_products'] ? 'No active listings in this account.' : 'No advertised products in the last 30 days. Pass all_products to see every active listing.' };
    const start = daysAgo(30), end = yesterday();
    const [{ stock, unknown }, sales, oos, inbound, titles] = await Promise.all([
      loadStockByAsin(pool, ctx.marketplaceId, asins),
      loadDailyUnitsByAsin(pool, ctx.marketplaceId, asins, start, end),
      loadOutOfStockDates(pool, ctx.marketplaceId, asins, start, end),
      inboundByAsin(ctx, asins),
      titlesByAsin(ctx, asins),
    ]);
    let out = asins.map((asin) => {
      const s = stock.get(asin);
      const d = computeDaysOfStock({
        stockQty: s ? s.qty : null, stockSource: s?.source, stockUnknownReason: unknown.get(asin),
        dailyUnits: sales.units.get(asin) ?? [], salesSource: sales.sources.get(asin),
        outOfStockDates: oos.get(asin), windowDays: 30,
      });
      return {
        asin, name: titles.get(asin)?.slice(0, 100) ?? null,
        in_stock: s ? s.qty : null,
        ...stockView(s, unknown.get(asin)),
        inbound: inbound.get(asin) ?? 'not available: no FBA inventory row',
        units_sold_30d: unitsSold(sales.units.get(asin), sales.sources.get(asin), salesDataExists(sales.coveredDates)),
        avg_units_a_day: d.ok ? r2(d.avgDailyUnits) : null,
        days_left: d.ok ? (d.infinite ? 'no recent sales' : Math.round(d.daysRemaining * 10) / 10) : null,
        // A suggestion only (30 days of recent sales, minus what is in stock and on its way); B Mate never orders stock.
        suggested_restock_30d: d.ok && !d.infinite ? restockFor30Days(d.avgDailyUnits, s ? s.qty : 0, inbound.get(asin) ?? 0) : null,
        note: d.ok ? null : d.explain,
      };
    });
    const daysOf = (p: { days_left: unknown }): number => (typeof p.days_left === 'number' ? p.days_left : Infinity);
    if (a['only_low']) out = out.filter((p) => daysOf(p) <= 14);
    if (a['max_units'] != null) out = out.filter((p) => p.in_stock != null && p.in_stock <= Number(a['max_units']));
    if (a['min_units'] != null) out = out.filter((p) => p.in_stock != null && p.in_stock >= Number(a['min_units']));
    out.sort((x, y) => daysOf(x) - daysOf(y) || x.asin.localeCompare(y.asin));
    const offset = clampInt(a['offset'], 0, MAX_OFFSET, 0);
    const shown = out.slice(offset, offset + clampInt(a['limit'], 1, PAGE_MAX, 20));
    return {
      as_of: 'latest inventory report (stock_as_of per product)', sales_window: `${start} to ${end}`,
      stock_note: STOCK_NOTE,
      result: pageInfo(offset, shown.length, out.length),
      // in_stock is kept for the filters above; the model reads fba_fulfillable_units.
      products: shown.map(({ in_stock: _n, ...p }) => p),
    };
  },

  async list_alerts(ctx, a) {
    const counts = await advertisingService.getRecommendationAlerts(ctx.userId, { marketplace_id: ctx.marketplaceId });
    if (!a['alert_type']) return { counts_by_type: counts, note: 'Pass one alert_type to see its items.' };
    const list = await advertisingService.getRecommendationProductList(ctx.userId, {
      marketplace_id: ctx.marketplaceId, alert_type: String(a['alert_type']) as never, page: 1, 'per-page': clampInt(a['limit'], 1, 30, 10),
    } as never);
    return {
      alert_type: a['alert_type'], total: (list.pagination as { totalCount?: number } | undefined)?.totalCount ?? list.records.length,
      items: list.records.map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v != null && v !== '').slice(0, 12))),
    };
  },

  /**
   * One or several products (up to 20 in one call). Every figure is present or says "not
   * available" and why: an empty field used to be dropped from the result, and the model filled
   * the gap with a number of its own (That Mouse, 6 Nov).
   */
  async get_product(ctx, a) {
    const listOf = (v: unknown, up: boolean): string[] =>
      (Array.isArray(v) ? v : v == null ? [] : [v]).map((x) => String(x ?? '').trim()).filter(Boolean).map((x) => (up ? x.toUpperCase() : x));
    const skus = [...new Set([...listOf(a['skus'], false), ...listOf(a['sku'], false)])].slice(0, MAX_PRODUCTS_PER_LOOKUP);
    const asinsAsked = [...new Set([...listOf(a['asins'], true), ...listOf(a['asin'], true)])].slice(0, MAX_PRODUCTS_PER_LOOKUP);
    if (!skus.length && !asinsAsked.length) throw new ToolRefused('Give a sku or an asin (or skus / asins for several).');
    const found = await Promise.all([
      ...skus.map((sku) => latestListings(ctx, { sku }).then((rows) => ({ key: `SKU ${sku}`, rows }))),
      ...asinsAsked.map((asin) => latestListings(ctx, { asin }).then((rows) => ({ key: `ASIN ${asin}`, rows }))),
    ]);
    const notFound = found.filter((f) => !f.rows.length).map((f) => f.key);
    const seenSku = new Set<string>();
    const listings = found.flatMap((f) => f.rows).filter((l) => {
      const s = String(l['seller_sku']);
      if (seenSku.has(s)) return false;
      seenSku.add(s); return true;
    });
    if (!listings.length) {
      return { found: false, not_found: notFound, note: `${notFound.join(', ')}: not in this account's listings report. It does not exist here, or it was never listed in this marketplace.` };
    }
    const asins = [...new Set(listings.map((l) => String(l['asin1'] ?? '').toUpperCase()).filter(Boolean))];
    const pool = getTenantPool(ctx.dbName);
    const [{ stock, unknown }, sales, issues, ads, everAdvertised] = await Promise.all([
      loadStockByAsin(pool, ctx.marketplaceId, asins),
      loadDailyUnitsByAsin(pool, ctx.marketplaceId, asins, daysAgo(30), yesterday()),
      listingIssues(ctx, listings.map((l) => String(l['seller_sku']))),
      pool.query<RowDataPacket[]>(
        `SELECT advertised_sku AS sku, SUM(cost) AS spend, SUM(sales7d) AS sales, SUM(purchases7d) AS orders
           FROM sp_advertised_product_report WHERE marketplace_id = ? AND report_date >= ? AND advertised_sku IN (${marks(listings.length)})
          GROUP BY advertised_sku`,
        [ctx.marketplaceId, daysAgo(30), ...listings.map((l) => String(l['seller_sku']))],
      ).then(([r]) => new Map((r as RowDataPacket[]).map((x) => [String(x['sku']), x]))).catch(() => null),
      adHistory(ctx, asins),
    ]);
    const anySales = salesDataExists(sales.coveredDates);
    return {
      found: true,
      ...(notFound.length ? { not_found: notFound } : {}),
      stock_note: STOCK_NOTE,
      products: listings.slice(0, MAX_PRODUCTS_PER_LOOKUP).map((l) => {
        const asinOf = String(l['asin1'] ?? '').toUpperCase();
        const s = stock.get(asinOf);
        const d = computeDaysOfStock({ stockQty: s ? s.qty : null, dailyUnits: sales.units.get(asinOf) ?? [], windowDays: 30 });
        const ad = ads?.get(String(l['seller_sku']));
        return {
          sku: l['seller_sku'], asin: asinOf || null, title: String(l['item_name'] ?? '').slice(0, 160) || null,
          price: l['price'] == null ? 'not available: no price in the listings report' : Number(l['price']), listing_status: l['status'] ?? null,
          ...listingWhy(l, issues.get(String(l['seller_sku']))),
          ...stockView(s, unknown.get(asinOf)),
          // The listings report's own quantity: for FBA it is not the fulfillable stock.
          listing_quantity: l['quantity'] == null ? 'not available' : Number(l['quantity']), fulfilment: l['fulfillment_channel'] ?? null,
          units_sold_30d: unitsSold(sales.units.get(asinOf), sales.sources.get(asinOf), anySales),
          avg_units_a_day: d.ok ? r2(d.avgDailyUnits) : 'not available',
          days_of_stock_left: d.ok ? (d.infinite ? 'no recent sales' : Math.round(d.daysRemaining * 10) / 10) : 'not available',
          ads_30d: ads == null ? 'not available: the ad report could not be read'
            : ad ? { spend: r2(Number(ad['spend'] ?? 0)), sales: r2(Number(ad['sales'] ?? 0)), orders: Number(ad['orders'] ?? 0) } : 'no Sponsored Products ad spend in the last 30 days',
          ever_advertised: everAdvertised.get(asinOf) ?? everAdvertised.get('*') ?? 'not available',
        };
      }),
      currency: currencySymbolFor(ctx.marketplaceId),
    };
  },

  async list_listings(ctx, a) {
    const status = ['active', 'incomplete', 'all'].includes(String(a['status'])) ? String(a['status']) : 'inactive';
    const rows = await latestListings(ctx, { status: status === 'all' ? null : status, search: a['search'] ? String(a['search']) : null, limit: clampInt(a['limit'], 1, 50, 20) });
    const counts = await listingCounts(ctx);
    const issues = await listingIssues(ctx, rows.map((r) => String(r['seller_sku'])));
    return {
      counts_by_status: counts, showing: status, currency: currencySymbolFor(ctx.marketplaceId),
      ...(issues.size ? {} : { reasons_note: "Amazon's listing-issue report has no rows for this account, so exact reasons are not available; likely reasons are labelled as such." }),
      listings: rows.map((r) => ({
        sku: r['seller_sku'], asin: r['asin1'] ?? null, title: String(r['item_name'] ?? '').slice(0, 100) || null,
        price: r['price'] == null ? null : Number(r['price']), status: r['status'] ?? null,
        quantity: r['quantity'] == null ? null : Number(r['quantity']), fulfilment: r['fulfillment_channel'] ?? null,
        ...listingWhy(r, issues.get(String(r['seller_sku']))),
      })),
    };
  },

  async list_orders(ctx, a) {
    const days = clampInt(a['days'], 1, 90, 7);
    const status = String(a['status'] ?? 'all');
    const where = ['marketplace_id = ?', 'purchase_date_n >= ?'];
    const params: unknown[] = [ctx.marketplaceId, daysAgo(days)];
    if (status === 'unshipped') { where.push(`order_status IN (${marks(UNSHIPPED.length)})`); params.push(...UNSHIPPED); }
    else if (status === 'shipped') where.push(`order_status = 'Shipped'`);
    else if (status === 'cancelled') where.push(`order_status LIKE 'Cancel%'`);
    if (a['sku']) { where.push('sku = ?'); params.push(String(a['sku']).trim()); }
    if (a['asin']) { where.push('UPPER(asin) = ?'); params.push(String(a['asin']).trim().toUpperCase()); }
    const pool = getTenantPool(ctx.dbName);
    // Only order and item facts: buyer names, addresses and contact details are never read.
    const [rows] = await pool.query<RowDataPacket[]>(
      // `day` is formatted by MySQL: a Date read back with toISOString() on a server not on UTC
      // lands on the wrong day. `ts` keeps the sort exact.
      `SELECT amazon_order_id, MAX(purchase_date_n) AS ts, DATE_FORMAT(MAX(purchase_date_n), '%Y-%m-%d') AS day, MAX(order_status) AS status, MAX(fulfillment_channel) AS channel, MAX(ship_country) AS country,
              sku, MAX(asin) AS asin, MAX(quantity) AS qty, MAX(item_price) AS price, MAX(currency) AS currency
         FROM order_report_data WHERE ${where.join(' AND ')}
        GROUP BY amazon_order_id, sku ORDER BY ts DESC, amazon_order_id LIMIT 500`,
      params,
    );
    const [counts] = await pool.query<RowDataPacket[]>(
      `SELECT order_status AS status, COUNT(DISTINCT amazon_order_id) AS orders FROM order_report_data
        WHERE marketplace_id = ? AND purchase_date_n >= ? GROUP BY order_status`,
      [ctx.marketplaceId, daysAgo(days)],
    );
    const [fresh] = await pool.query<RowDataPacket[]>(`SELECT DATE_FORMAT(MAX(purchase_date_n), '%Y-%m-%d') AS d FROM order_report_data WHERE marketplace_id = ?`, [ctx.marketplaceId]);
    const orders = groupOrders(rows as Array<Record<string, unknown>>).slice(0, clampInt(a['limit'], 1, 50, 20));
    const latest = (fresh as RowDataPacket[])[0]?.['d'];
    // From the per-status totals (not the listed rows, which are capped), filtered like the list.
    const inFilter = (st: string): boolean => status === 'unshipped' ? UNSHIPPED.includes(st)
      : status === 'shipped' ? st === 'Shipped' : status === 'cancelled' ? /^cancel/i.test(st) : true;
    const matching = a['sku'] || a['asin']
      ? new Set((rows as RowDataPacket[]).map((r) => String(r['amazon_order_id']))).size
      : (counts as RowDataPacket[]).filter((c) => inFilter(String(c['status'] ?? ''))).reduce((n, c) => n + Number(c['orders']), 0);
    return {
      period: `${daysAgo(days)} to today`, filter: status,
      matching_orders: matching,
      ...(status === 'unshipped' ? { unshipped_means: UNSHIPPED.join(', ') } : {}),
      orders_by_status: Object.fromEntries((counts as RowDataPacket[]).map((c) => [String(c['status'] ?? 'unknown'), Number(c['orders'])])),
      data_through: latest instanceof Date ? ymd(latest) : latest ? String(latest).slice(0, 10) : null,
      note: 'From the orders report, refreshed daily: statuses can lag Seller Central by up to a day. Buyer details are not shown.',
      orders,
    };
  },

  async ai_results(ctx) {
    const { aiActivityService } = await import('./ai-activity.service.js');
    const [summary, scoreboard, checks] = await Promise.all([
      aiActivityService.summary(ctx.dbName, ctx.marketplaceId).catch(() => null),
      aiActivityService.scoreboard(ctx.dbName, ctx.marketplaceId).catch(() => null),
      aiActivityService.checks(ctx.dbName, ctx.marketplaceId, 3).catch(() => []),
    ]);
    if (!summary?.total_checks) return { has_results: false, note: 'The AI has not run a check on this marketplace yet, so there are no results to report.' };
    return {
      has_results: true,
      strategies_on: summary.active_strategies, checks_done: summary.total_checks, running_now: summary.running,
      next_check_at: summary.next_check_at, last_checks: checks,
      verdicts: scoreboard?.success ?? summary.outcomes,
      success_rate_note: scoreboard?.success?.rate == null ? `Not enough verdicts yet for a success rate (needs ${scoreboard?.success?.min_needed ?? 5}).` : undefined,
      wasted_spend_stopped: scoreboard?.saved, keywords_found: scoreboard?.found, bid_decisions: scoreboard?.decisions,
      before_after: scoreboard?.performance ?? null,
      caveat: 'Before/after numbers also move for reasons other than the AI (season, prices, stock); say so when quoting them.',
    };
  },

  async strategy_results(ctx, a) {
    const id = Number(a['strategy_id']);
    const { master } = await advertisingRepository.getMasterRuleById(ctx.dbName, id);
    const m = master as Record<string, unknown> | null;
    if (!m || String(m['marketplace_id']) !== ctx.marketplaceId) return { found: false, note: 'No AI strategy with that id here. Use list_automations.' };
    const r = await rulePresetService.getInsights(ctx.userId, id).catch((e: Error) => ({ error: e.message }));
    if ('error' in r) return { found: false, note: r.error };
    return {
      found: true, strategy: noEmDash(String(m['name'] ?? id)), campaigns: r.campaigns, target_acos: r.target_acos, data_through: r.data_through,
      last_30_vs_prev_30: r.kpis, before_vs_after_applied: r.compare,
      changes: { ...r.changes, recent: r.changes.recent.slice(0, 5) },
      products: { total: r.products.total, asins: r.products.items.slice(0, 10).map((p) => p.asin) },
    };
  },

  async autopilot_status(ctx) {
    const [enabled, settings, status, kpis, outcomes, plans] = await Promise.all([
      appSettingsRepository.getAutopilotEnabled().catch(() => false),
      autopilotRepository.getSettings(ctx.dbName, ctx.marketplaceId).catch(() => null),
      autopilotInsightsService.status(ctx.userId, ctx.dbName, ctx.marketplaceId).catch(() => null),
      autopilotInsightsService.kpis(ctx.dbName, ctx.marketplaceId).catch(() => null),
      autopilotInsightsService.outcomes(ctx.dbName, ctx.marketplaceId).catch(() => null),
      autopilotService.listPlans(ctx.userId, { marketplace_id: ctx.marketplaceId }, 5, 0).catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
    ]);
    return {
      available: enabled,
      status: status ? { state: status.state, title: noEmDash(status.title), detail: status.detail ? noEmDash(status.detail) : null, plan_id: status.plan_id } : null,
      settings: settings ? autopilotSettingsView(settings) : { mode: 'off', mode_label: AUTOPILOT_MODE_LABEL.off },
      this_month: kpis, results: outcomes,
      latest_plans: ((plans as { rows: Array<Record<string, unknown>> }).rows ?? []).map((p) => ({
        plan_id: Number(p['id']), status: p['status'], summary: p['summary'] ? noEmDash(String(p['summary'])) : null,
        campaigns: p['assignment_count'] ?? null, created_at: p['created_at'] ?? null,
      })),
    };
  },

  async autopilot_plan(ctx, a) {
    let plan = a['plan_id'] != null ? await autopilotRepository.getPlanById(ctx.dbName, Number(a['plan_id'])) : null;
    if (a['plan_id'] == null) {
      const { rows } = await autopilotService.listPlans(ctx.userId, { marketplace_id: ctx.marketplaceId }, 10, 0);
      const pick = rows.find((p) => p.status === 'staged') ?? rows[0];
      plan = pick ? await autopilotRepository.getPlanById(ctx.dbName, pick.id) : null;
    }
    if (!plan || plan.marketplace_id !== ctx.marketplaceId) return { found: false, note: 'No Autopilot plan on this marketplace yet.' };
    const meta = await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId }).catch(() => []);
    const names = new Map(meta.map((m) => [String(m['campaign_id']), String(m['campaign_name'] ?? '')]));
    return planView(plan, names);
  },

  async list_strategy_presets() {
    return {
      presets: listPresetsForClient().map((p) => ({
        key: p.key, name: noEmDash(p.name), what_it_does: noEmDash(p.tagline ?? null), ad_type: p.ad_type, needs_break_even: p.needs_break_even, recommended: p.recommended,
      })),
    };
  },
};

// ─── write tools: prepare (check + summary) and execute ──────────────────────

export interface Prepared {
  summary: string;
  args: Record<string, unknown>;
  /**
   * A small change that is easy to take back (History undo, or switching it on again). It runs
   * straight away instead of waiting for Confirm. Anything bigger, new or permanent leaves this
   * unset and waits for the admin.
   */
  auto?: boolean;
}

/** Most items a small change may touch and still run without Confirm. */
export const AUTO_MAX_ITEMS = 20;
/** Largest move (as a share of the current value) that still counts as small. */
export const AUTO_MAX_SHARE = 0.2;

/** True when new is within AUTO_MAX_SHARE of a KNOWN old value. Pure, for the tests. */
export function smallMove(oldV: number | null | undefined, newV: number): boolean {
  if (oldV == null || !(Number(oldV) > 0)) return false;
  return Math.abs(newV - Number(oldV)) / Number(oldV) <= AUTO_MAX_SHARE + 1e-9;
}

function minBid(ctx: ToolContext): number { return getBidLimits(ctx.marketplaceId).minBid ?? 0.02; }
function money(ctx: ToolContext, n: number): string { return `${currencySymbolFor(ctx.marketplaceId)}${Number(n).toFixed(2)}`; }

export const bmateWriteTools: Record<string, {
  prepare: (ctx: ToolContext, a: Record<string, unknown>) => Promise<Prepared>;
  execute: (ctx: ToolContext, a: Record<string, unknown>) => Promise<unknown>;
}> = {
  change_keyword_bids: {
    async prepare(ctx, a) {
      const ups = (a['updates'] as Array<{ keyword_id: string; new_bid?: number; change_percent?: number }>) ?? [];
      const meta = await targetMeta(ctx, ups.map((u) => String(u.keyword_id)));
      const live = await liveFor(ctx, meta);
      const maxOf = await maxBidResolver(ctx.dbName, ctx.marketplaceId);
      const lines: string[] = [];
      const clean: Array<Record<string, unknown>> = [];
      let small = ups.length <= AUTO_MAX_ITEMS;
      for (const u of ups) {
        const m = meta.get(String(u.keyword_id));
        if (!m) throw new ToolRefused(`Keyword ${u.keyword_id} was not found in this account. Use list_keywords to get real ids.`);
        const ctype = String(m['campaign_type'] ?? 'SPONSORED_PRODUCTS').toUpperCase();
        // Sponsored Display bid changes have not been checked live: always ask first.
        if (ctype.includes('DISPLAY')) small = false;
        // The bid Amazon has now; the synced copy only when Amazon could not be read.
        const lv = live.get(String(u.keyword_id));
        const old = lv ? lv.bid : Number(m['bid_from_ad_group']) === 1 || m['keyword_bid'] == null ? null : Number(m['keyword_bid']);
        const bid = targetBid(old, u, labelOf(m, u.keyword_id));
        if (!(bid >= minBid(ctx))) throw new ToolRefused(`A bid cannot be below ${money(ctx, minBid(ctx))}.`);
        // The account's max bid (account_max_bids): the app would send the max instead, so the
        // card must not promise more.
        const max = maxOf(ctype, m['campaign_id'] == null ? null : String(m['campaign_id']));
        if (max != null && bid > max + 1e-9) throw new ToolRefused(`${money(ctx, bid)} is above this account's max bid of ${money(ctx, max)} for "${labelOf(m, u.keyword_id)}". Offer ${money(ctx, max)} or less; the max is set on the Keyword Report page.`);
        if (old != null && r2(old) === bid) throw new ToolRefused(`"${labelOf(m, u.keyword_id)}" already bids ${money(ctx, bid)}. Nothing would change; pick a different amount.`);
        if (old != null && bid > old * 5 && bid - old > 1) throw new ToolRefused(`${money(ctx, bid)} is more than 5 times the current ${money(ctx, old)} bid for "${labelOf(m, u.keyword_id)}". Ask the admin to confirm such a big jump in chat first, then use a smaller step.`);
        // Sponsored Brands needs the ad group with the bid (verified live).
        clean.push({ keyword_id: String(u.keyword_id), bid, ...(ctype.includes('BRAND') && m['ad_group_id'] ? { ad_group_id: String(m['ad_group_id']) } : {}), campaign_type: m['campaign_type'] ?? 'SPONSORED_PRODUCTS', targeting_type: /TARGETING_EXPRESSION/i.test(`${m['match_type'] ?? ''} ${m['targeting_type'] ?? ''}`) ? 'TARGETING_EXPRESSION' : undefined });
        if (!smallMove(old, bid)) small = false;
        const dir = old == null ? '' : bid > old ? ` (up ${Math.round(((bid - old) / old) * 100)}%)` : ` (down ${Math.round(((old - bid) / old) * 100)}%)`;
        const paused = lv && lv.state !== 'ENABLED' ? ` [${lv.state.toLowerCase()} on Amazon]` : '';
        lines.push(`${cardLabel(m, u.keyword_id)} (${m['campaign_name'] ?? 'campaign'}): ${old == null ? 'current bid unknown' : money(ctx, old)} -> ${money(ctx, bid)}${dir}${paused}`);
      }
      const unread = ups.filter((u) => !live.has(String(u.keyword_id))).length;
      const note = unread ? `\n(${unread} current bid(s) could not be read from Amazon just now; shown from the last sync.)` : '';
      return { summary: `Change ${clean.length} bid(s):\n${lines.join('\n')}${note}`, args: { updates: clean }, auto: small && !unread };
    },
    async execute(ctx, a) {
      return advertisingService.updateKeywordBids(ctx.userId, { marketplace_id: ctx.marketplaceId, updates: a['updates'] as never });
    },
  },

  pause_or_enable_keywords: {
    async prepare(ctx, a) {
      const ids = ((a['keyword_ids'] as string[]) ?? []).map(String);
      const state = a['state'] === 'ENABLED' ? 'ENABLED' : 'PAUSED';
      const meta = await targetMeta(ctx, ids);
      const live = await liveFor(ctx, meta);
      const lines: string[] = [];
      const clean: Array<Record<string, unknown>> = [];
      const already: string[] = [];
      for (const id of ids) {
        const m = meta.get(id);
        if (!m) throw new ToolRefused(`Keyword ${id} was not found in this account.`);
        // Already in that state on Amazon: not a change (the synced copy can be out of date).
        if (live.get(id)?.state === state) { already.push(labelOf(m, id)); continue; }
        clean.push({ keyword_id: id, state, campaign_type: m['campaign_type'] ?? 'SPONSORED_PRODUCTS', targeting_type: /TARGETING_EXPRESSION/i.test(`${m['match_type'] ?? ''} ${m['targeting_type'] ?? ''}`) ? 'TARGETING_EXPRESSION' : undefined });
        lines.push(`${cardLabel(m, id)} (${m['campaign_name'] ?? 'campaign'})`);
      }
      if (!clean.length) throw new ToolRefused(`Nothing to change: on Amazon ${already.length === 1 ? `"${already[0]}" is` : `all ${already.length} are`} already ${state === 'PAUSED' ? 'paused' : 'on'}.`);
      if (already.length) lines.push(`(Left out, already ${state === 'PAUSED' ? 'paused' : 'on'} on Amazon: ${already.map((t) => `"${t}"`).join(', ')})`);
      // Sponsored Display on/off has not been checked live: ask first.
      const sd = clean.some((c) => String(c['campaign_type'] ?? '').toUpperCase().includes('DISPLAY'));
      return { summary: `${state === 'PAUSED' ? 'Pause' : 'Turn on'} ${clean.length} keyword(s):\n${lines.join('\n')}`, args: { updates: clean }, auto: clean.length <= AUTO_MAX_ITEMS && !sd };
    },
    async execute(ctx, a) {
      return advertisingService.updateKeywordStates(ctx.userId, { marketplace_id: ctx.marketplaceId, updates: a['updates'] as never });
    },
  },

  change_campaign: {
    async prepare(ctx, a) {
      const cid = String(a['campaign_id'] ?? '');
      const meta = (await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId }))
        .find((m) => String(m['campaign_id']) === cid);
      if (!meta) throw new ToolRefused(`Campaign ${cid} was not found in this account. Use list_campaigns to get real ids.`);
      const parts: string[] = [];
      const item: Record<string, unknown> = { campaign_id: cid };
      let small = true;
      if (a['daily_budget'] != null) {
        const b = r2(Number(a['daily_budget']));
        if (!(b >= 1)) throw new ToolRefused('A daily budget must be at least 1.');
        item['budget'] = b;
        if (!smallMove(meta['budget_amount'] == null ? null : Number(meta['budget_amount']), b)) small = false;
        parts.push(`daily budget ${meta['budget_amount'] == null ? '?' : money(ctx, Number(meta['budget_amount']))} -> ${money(ctx, b)}`);
      }
      // A state it already has is not a change (the model tends to add ENABLED to a budget raise).
      if (a['state'] && String(meta['state'] ?? '').toUpperCase() !== a['state']) {
        item['state'] = a['state']; parts.push(a['state'] === 'PAUSED' ? 'pause it' : 'turn it on');
      }
      if (!parts.length) throw new ToolRefused(a['state'] ? `The campaign is already ${String(a['state']).toLowerCase()}.` : 'Say what to change: daily_budget and/or state.');
      return { summary: `Campaign "${meta['campaign_name']}": ${parts.join(', ')}`, args: { campaigns: [item] }, auto: small };
    },
    async execute(ctx, a) {
      return advertisingService.bulkUpdateCampaigns(ctx.userId, { marketplace_id: ctx.marketplaceId, campaigns: a['campaigns'] as never });
    },
  },

  create_sp_campaign: {
    async prepare(ctx, a) {
      const name = String(a['campaign_name'] ?? '').trim();
      if (!name) throw new ToolRefused('The campaign needs a name.');
      const budget = r2(Number(a['daily_budget']));
      if (!(budget >= 1)) throw new ToolRefused('The daily budget must be at least 1.');
      const bid = r2(Number(a['default_bid']));
      if (!(bid >= minBid(ctx))) throw new ToolRefused(`The default bid cannot be below ${money(ctx, minBid(ctx))}.`);
      // A made-up $100 budget on three campaigns is $300 a day nobody asked for: an amount far
      // above what this account normally uses is sent back to the admin as a question.
      const norm = await accountNorms(ctx);
      const tooHigh = checkAgainstNorms(budget, bid, norm);
      if (tooHigh) throw new ToolRefused(`${tooHigh} Ask the admin (ask_admin) with amounts near the usual ones.`);
      const targeting = a['targeting_type'] === 'AUTO' ? 'AUTO' : 'MANUAL';
      let asins = [...new Set(((a['asins'] as string[]) ?? []).map((x) => String(x).trim().toUpperCase()).filter(Boolean))];
      let allNote = '';
      if (a['all_products'] === true) {
        // "All products" is every active product the seller sells, not the few the model saw.
        const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
          `SELECT UPPER(asin1) AS asin FROM product_report_data
            WHERE marketplace_id = ? AND asin1 IS NOT NULL AND asin1 <> '' AND seller_sku IS NOT NULL AND seller_sku <> ''
              AND COALESCE(status, '') LIKE 'Active%'
            GROUP BY UPPER(asin1) ORDER BY MAX(id) DESC LIMIT 1001`,
          [ctx.marketplaceId],
        );
        const found = (rows as RowDataPacket[]).map((r) => String(r['asin']));
        if (!found.length) throw new ToolRefused('This account has no active products with a SKU to advertise.');
        // Amazon's limit is 1,000 products per ad group; the app's own screen has no other cap.
        allNote = found.length > MAX_PRODUCTS_PER_AD_GROUP
          ? ` (the first ${MAX_PRODUCTS_PER_AD_GROUP} of more than ${MAX_PRODUCTS_PER_AD_GROUP} active products: Amazon allows ${MAX_PRODUCTS_PER_AD_GROUP} per ad group)`
          : ' (all active products)';
        asins = found.slice(0, MAX_PRODUCTS_PER_AD_GROUP);
      }
      if (!asins.length) throw new ToolRefused('Say which products (asins), or set all_products for all of them.');
      if (asins.length > MAX_PRODUCTS_PER_AD_GROUP) throw new ToolRefused(`Amazon allows at most ${MAX_PRODUCTS_PER_AD_GROUP} products in one ad group.`);
      const keywords = ((a['keywords'] as Array<{ text: string; match_type: string; bid?: number }>) ?? [])
        .filter((k) => String(k.text ?? '').trim());
      // Product targeting: ASINs (product pages) or categories, one kind of targeting per ad group.
      const productTargets = ((a['product_targets'] as Array<{ asin?: string; category_id?: string; bid?: number }>) ?? [])
        .filter((t) => String(t.asin ?? t.category_id ?? '').trim());
      const targetAsins = asinList(productTargets.filter((t) => String(t.asin ?? '').trim()).map((t) => t.asin));
      const badCategory = productTargets.find((t) => !String(t.asin ?? '').trim() && !/^\d+$/.test(String(t.category_id ?? '').trim()));
      if (badCategory) throw new ToolRefused(`${badCategory.category_id} is not a category id (a number).`);
      for (const t of productTargets) {
        if (t.bid != null && !(Number(t.bid) >= minBid(ctx))) throw new ToolRefused(`A bid cannot be below ${money(ctx, minBid(ctx))}.`);
      }
      if (targeting === 'AUTO' && productTargets.length) throw new ToolRefused('An automatic campaign chooses its own targets. Make it MANUAL to target products.');
      // Settings of the campaign itself (Sleep Mate, 7 Nov 2026: all set by hand in the console).
      const autoGroups = ((a['auto_groups'] as Array<{ group: string; bid?: number; state?: string }>) ?? []).filter((g) => AUTO_GROUP_WORDS[g.group]);
      if (autoGroups.length && targeting !== 'AUTO') throw new ToolRefused('Targeting groups (close match, loose match, substitutes, complements) exist only in an automatic campaign.');
      for (const g of autoGroups) {
        if (g.bid != null && !(Number(g.bid) >= minBid(ctx))) throw new ToolRefused(`A bid cannot be below ${money(ctx, minBid(ctx))}.`);
      }
      if (autoGroups.length && autoGroups.every((g) => g.state === 'PAUSED') && autoGroups.length === 4) throw new ToolRefused('Every targeting group would be paused, so the campaign could not show. Keep at least one on.');
      const negMatch = a['negative_match_type'] === 'PHRASE' ? 'NEGATIVE_PHRASE' : 'NEGATIVE_EXACT';
      const negCampaignLevel = a['negatives_level'] === 'campaign';
      const strategy = BID_STRATEGY_WORDS[String(a['bidding_strategy'] ?? '')] ? String(a['bidding_strategy']) : null;
      const placementsIn = (a['placements'] ?? null) as Record<string, unknown> | null;
      const placements: Record<string, number> = {};
      for (const k of ['top', 'rest', 'product'] as const) {
        if (placementsIn?.[k] == null) continue;
        const v = Number(placementsIn[k]);
        if (!Number.isFinite(v) || v < 0 || v > 900) throw new ToolRefused('A placement adjustment must be between 0% and 900%.');
        placements[k] = Math.round(v);
      }
      const reach = a['off_amazon_reach'] === 'limit' || a['off_amazon_reach'] === 'increase' ? String(a['off_amazon_reach']) : null;
      if (keywords.length && productTargets.length) throw new ToolRefused('Amazon allows keywords OR product targets in one ad group, not both. Make two campaigns, or pick one kind.');
      if (targeting === 'MANUAL' && !keywords.length && !productTargets.length) throw new ToolRefused('A manual campaign needs keywords or product targets. Ask the admin which to target, or make it AUTO.');
      const source = await negateSourceOf(ctx, a['negate_in_source']);
      if (source && !targetAsins.length) throw new ToolRefused('negate_in_source blocks the targeted ASINs in their source campaign, so it needs ASIN product_targets.');
      // SP product ads need the seller's SKU; find it from the account's own reports.
      const skuOf = await skusFor(ctx, asins);
      const negs = ((a['negative_keywords'] as string[]) ?? []).map((t) => String(t).trim()).filter(Boolean);
      const summary = [
        `Create Sponsored Products campaign "${name}" (${targeting === 'AUTO' ? 'automatic' : 'manual'} targeting)`,
        `Daily budget ${money(ctx, budget)}, default bid ${money(ctx, bid)}`,
        `Products (${asins.length})${allNote}: ${asins.slice(0, 12).join(', ')}${asins.length > 12 ? ', ...' : ''}`,
        ...(await overlapLine(ctx, asins)),
        ...(keywords.length ? [`Keywords (${keywords.length}): ${keywords.slice(0, 15).map((k) => `"${k.text}" ${k.match_type.toLowerCase()} ${money(ctx, k.bid ?? bid)}`).join(', ')}${keywords.length > 15 ? ', ...' : ''}`] : []),
        ...(negs.length ? [`Negative ${negMatch === 'NEGATIVE_PHRASE' ? 'phrase' : 'exact'} keywords${negCampaignLevel ? ' (whole campaign)' : ''}: ${negs.slice(0, 15).join(', ')}${negs.length > 15 ? ', ...' : ''}`] : []),
        ...(autoGroups.length ? [`Targeting groups: ${autoGroups.map((g) => `${AUTO_GROUP_WORDS[g.group]} ${g.state === 'PAUSED' ? 'paused' : `on at ${money(ctx, r2(Number(g.bid ?? bid)))}`}`).join(', ')}`] : []),
        ...(strategy ? [`Bidding: ${BID_STRATEGY_WORDS[strategy]}`] : []),
        ...(Object.keys(placements).length ? [`Placement adjustments: ${(['top', 'rest', 'product'] as const).filter((k) => placements[k] != null).map((k) => `${PLACEMENT_WORDS[PLACEMENT_PREDICATE[k]]} ${placements[k]}%`).join(', ')}`] : []),
        ...(reach ? [reach === 'limit' ? 'Limit reach to Amazon (ads on Amazon only)' : 'Reach on and off Amazon (Amazon\'s default)'] : []),
        ...(productTargets.length ? [`Product targets (${productTargets.length}): ${productTargets.slice(0, 15).map((t) => `${String(t.asin ?? '').trim() ? `product ${String(t.asin).trim().toUpperCase()}` : `category ${String(t.category_id).trim()}`} ${money(ctx, r2(Number(t.bid ?? bid)))}`).join(', ')}${productTargets.length > 15 ? ', ...' : ''}`] : []),
        ...(source ? [negateLine(source, targetAsins)] : []),
      ].join('\n');
      return {
        summary,
        args: {
          campaign_data: {
            name, daily_budget: budget, campaign_ad_type: 'SP', targeting_type: targeting, state: 'ENABLED',
            ...(strategy ? { bidding_strategy: strategy } : {}),
            ...(Object.keys(placements).length ? { placement_adjustments: placements } : {}),
            ...(reach ? { off_amazon_reach: reach } : {}),
          },
          ad_groups_data: [{
            name: `${name} - Ad Group`,
            default_bid: bid,
            product_ads: asins.map((x) => ({ asin: x, sku: skuOf.get(x) })),
            keyword_targeting: keywords.map((k) => ({ keyword: k.text.trim(), match_type: k.match_type, bid: r2(Number(k.bid ?? bid)) })),
            negative_keyword_targeting: negs.map((t) => ({ keyword_text: t, match_type: negMatch, ...(negCampaignLevel ? { level: 'campaign' } : {}) })),
            product_targeting: targeting === 'AUTO'
              ? autoGroups.map((g) => ({ match_type: g.group, ...(g.bid != null ? { bid: r2(Number(g.bid)) } : {}), state: g.state === 'PAUSED' ? 'PAUSED' : 'ENABLED' }))
              : productTargets.map((t) => String(t.asin ?? '').trim()
              ? { expression_type: 'asinSameAs', expression_value: String(t.asin).trim().toUpperCase(), bid: r2(Number(t.bid ?? bid)) }
              : { expression_type: 'ASIN_CATEGORY_SAME_AS', expression_value: String(t.category_id).trim(), bid: r2(Number(t.bid ?? bid)) }),
          }],
          ...(source ? { negate_in_source: source, negate_asins: targetAsins } : {}),
        },
      };
    },
    async execute(ctx, a) {
      const { negate_in_source: source, negate_asins: asins, ...campaign } = a as Record<string, unknown>;
      const res = await advertisingService.createCampaign(ctx.userId, { marketplace_id: ctx.marketplaceId, ...campaign } as never);
      return negateAfterTargets(ctx, res, (source as NegateSource | undefined) ?? null, (asins as string[] | undefined) ?? []);
    },
  },

  add_keywords: {
    async prepare(ctx, a) {
      const cid = String(a['campaign_id']), agid = String(a['ad_group_id']);
      const kws = (a['keywords'] as Array<{ text: string; match_type: string; bid: number }>) ?? [];
      for (const k of kws) if (!(Number(k.bid) >= minBid(ctx))) throw new ToolRefused(`A bid cannot be below ${money(ctx, minBid(ctx))}.`);
      return {
        summary: `Add ${kws.length} keyword(s) to ad group ${agid}:\n${kws.map((k) => `"${k.text}" ${k.match_type.toLowerCase()} at ${money(ctx, k.bid)}`).join('\n')}`,
        args: { keywords: kws.map((k) => ({ campaign_id: cid, ad_group_id: agid, keyword_text: k.text.trim(), match_type: k.match_type, bid: r2(Number(k.bid)), state: 'ENABLED' })) },
      };
    },
    async execute(ctx, a) {
      return advertisingService.createKeywords(ctx.userId, { marketplace_id: ctx.marketplaceId, keywords: a['keywords'] as never });
    },
  },

  add_negative_keywords: {
    async prepare(ctx, a) {
      const cid = String(a['campaign_id']), agid = String(a['ad_group_id']);
      const terms = ((a['terms'] as string[]) ?? []).map((t) => String(t).trim()).filter(Boolean);
      const mt = a['match_type'] === 'NEGATIVE_PHRASE' ? 'NEGATIVE_PHRASE' : 'NEGATIVE_EXACT';
      const asins = terms.filter((t) => /^b0[a-z0-9]{8}$/i.test(t));
      const words = terms.filter((t) => !/^b0[a-z0-9]{8}$/i.test(t));
      // What these would have blocked in the last 30 days in this ad group (a line on the card).
      const impact = words.length ? await negativeImpactLine(ctx, cid, agid, words, mt) : null;
      return {
        summary: [
          `Block in ad group ${agid}:`,
          ...(words.length ? [`${words.length} search term(s) as negative ${mt === 'NEGATIVE_EXACT' ? 'exact' : 'phrase'}: ${words.join(', ')}`] : []),
          ...(asins.length ? [`${asins.length} product page(s) as negative product targets: ${asins.map((x) => x.toUpperCase()).join(', ')}`] : []),
          ...(impact ? [impact] : []),
        ].join('\n'),
        args: { negative_keywords: terms.map((t) => ({ campaign_id: cid, ad_group_id: agid, keyword_text: t, match_type: mt })) },
      };
    },
    async execute(ctx, a) {
      return advertisingService.createNegativeKeywords(ctx.userId, { marketplace_id: ctx.marketplaceId, negative_keywords: a['negative_keywords'] as never });
    },
  },

  change_campaign_settings: {
    async prepare(ctx, a) {
      const meta = await campaignMeta(ctx, String(a['campaign_id'] ?? ''));
      const body: Record<string, unknown> = { campaign_id: String(meta['campaign_id']) };
      const parts: string[] = [];
      if (a['new_name']) { body['campaign_name'] = String(a['new_name']).trim(); parts.push(`rename to "${body['campaign_name']}"`); }
      if (a['bid_strategy']) {
        if (adTypeOfCampaign(meta) !== 'SP') throw new ToolRefused('Bidding strategy can only be changed on Sponsored Products campaigns.');
        body['bid_strategy'] = a['bid_strategy'];
        parts.push(`bidding: ${BID_STRATEGY_WORDS[String(a['bid_strategy'])] ?? a['bid_strategy']}`);
      }
      if (a['end_date']) {
        const d = String(a['end_date']);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < ymd(new Date())) throw new ToolRefused('The end date must be today or later, as YYYY-MM-DD.');
        body['end_date'] = d; parts.push(`end on ${d}`);
      }
      if (a['portfolio_id']) {
        const pf = (await advertisingService.getAllPortfolios(ctx.userId, ctx.marketplaceId) as unknown as Array<Record<string, unknown>>)
          .find((p) => String(p['portfolioId']) === String(a['portfolio_id']));
        if (!pf) throw new ToolRefused('That portfolio was not found. Use list_portfolios.');
        body['portfolio_id'] = String(a['portfolio_id']); parts.push(`move into portfolio "${pf['name']}"`);
      }
      if (!parts.length) throw new ToolRefused('Say what to change: new_name, bid_strategy, end_date or portfolio_id.');
      return { summary: `Campaign "${meta['campaign_name']}": ${parts.join(', ')}`, args: body };
    },
    async execute(ctx, a) {
      return advertisingService.updateCampaign(ctx.userId, { marketplace_id: ctx.marketplaceId, ...(a as object) } as never);
    },
  },

  create_sd_campaign: {
    async prepare(ctx, a) {
      const name = noEmDash(String(a['campaign_name'] ?? '').trim().slice(0, 128)) ?? '';
      if (!name) throw new ToolRefused('The campaign needs a name.');
      const budget = r2(Number(a['daily_budget']));
      const bid = r2(Number(a['default_bid']));
      const check = sdCampaignCheck(budget, bid);
      if (check) throw new ToolRefused(check);
      const norm = await accountNorms(ctx);
      const tooHigh = checkAgainstNorms(budget, bid, norm);
      if (tooHigh) throw new ToolRefused(`${tooHigh} Ask the admin (ask_admin) with amounts near the usual ones.`);
      const asins = [...new Set(((a['asins'] as unknown[]) ?? []).map((x) => String(x).trim().toUpperCase()).filter(Boolean))].slice(0, 100);
      if (!asins.length) throw new ToolRefused('Say which products to advertise.');
      const skuOf = await skusFor(ctx, asins);
      const goal = a['goal'] === 'reach' ? 'REACH' : a['goal'] === 'conversions' ? 'CONVERSIONS' : 'PAGE_VISITS';
      const past = a['who'] === 'past_shoppers';
      const targets = past
        ? sdAudienceItems({}).filter((t) => t['id'] === 'views-exact-30' || t['id'] === 'purchases-exact-365')
        : [];
      return {
        summary: [
          `Create Sponsored Display campaign "${name}"`,
          `Daily budget ${money(ctx, budget)}, bid ${money(ctx, bid)} ${goal === 'REACH' ? 'per 1,000 viewable impressions' : 'per click'}, goal: ${goal === 'REACH' ? 'reach' : goal === 'CONVERSIONS' ? 'conversions' : 'page visits'}`,
          past ? 'Shown to shoppers who viewed these products (last 30 days) or bought them (last year)' : 'Shown on product pages similar to these products',
          `Products (${asins.length}): ${asins.slice(0, 8).join(', ')}${asins.length > 8 ? ', ...' : ''}`,
        ].join('\n'),
        args: {
          campaign_data: {
            campaign_ad_type: 'SPONSORED_DISPLAY', name, daily_budget: budget, state: 'ENABLED',
            optimization_strategy: goal, cost_per_click: bid, tactic: past ? 'T00030' : 'T00020',
          },
          ad_groups_data: [{
            name: `${name} - Ad Group`, state: 'ENABLED', default_bid: bid,
            product_ads: asins.map((x) => ({ asin: x, sku: skuOf.get(x) })),
            product_targeting: targets.map((t) => ({ expression_type: t['expression_type'], expression_value: t['expression_value'], expression: t['expression'] })),
          }],
        },
      };
    },
    async execute(ctx, a) {
      return advertisingService.createCampaign(ctx.userId, { marketplace_id: ctx.marketplaceId, ...(a as object) } as never);
    },
  },

  create_bid_rule: {
    async prepare(ctx, a) {
      const name = noEmDash(String(a['name'] ?? '').trim().slice(0, 100)) ?? '';
      if (!name) throw new ToolRefused('Give the rule a name.');
      const ids = [...new Set(((a['campaign_ids'] as unknown[]) ?? []).map(String))];
      const campaigns: Array<{ campaign_id: string; campaign_name: string; campaign_type: string }> = [];
      for (const id of ids) {
        const m = await campaignMeta(ctx, id);
        if (shortAdType(String(m['ad_type'] ?? m['campaign_type'] ?? '')) !== 'SP') throw new ToolRefused(`"${noEmDash(String(m['campaign_name'] ?? id))}" is not Sponsored Products. Rule Book bid rules from chat are for Sponsored Products keywords.`);
        campaigns.push({ campaign_id: id, campaign_name: String(m['campaign_name'] ?? id), campaign_type: 'SPONSORED_PRODUCTS' });
      }
      const rule = bidRuleForm(a, { minBid: minBid(ctx), name, campaigns, marketplaceId: ctx.marketplaceId });
      return { summary: `Create Rule Book rule "${name}" (starts switched OFF):\n${rule.lines.map((l) => `- ${l}`).join('\n')}\n- ${campaigns.length} campaign(s)`, args: rule.body };
    },
    async execute(ctx, a) {
      const r = await advertisingService.createRule(ctx.userId, { ...(a as object), marketplace_id: ctx.marketplaceId } as never);
      return { message: `Rule created (id ${r.id}), switched off. Test it with a test run, then switch it on.`, id: r.id };
    },
  },

  create_dayparting_schedule: {
    async prepare(ctx, a) {
      const name = noEmDash(String(a['name'] ?? '').trim().slice(0, 100)) ?? '';
      if (!name) throw new ToolRefused('Give the schedule a name.');
      const plan = daypartingPlan(a);
      const ids = [...new Set(((a['campaign_ids'] as unknown[]) ?? []).map(String))];
      const campaigns: Array<{ campaign_id: string; campaign_name: string }> = [];
      for (const id of ids) {
        const m = await campaignMeta(ctx, id);
        const cname = String(m['campaign_name'] ?? id);
        if (shortAdType(String(m['ad_type'] ?? m['campaign_type'] ?? '')) !== 'SP') {
          throw new ToolRefused(`"${noEmDash(cname)}" is not a Sponsored Products campaign. Day-parting changes Sponsored Products keyword bids only.`);
        }
        campaigns.push({ campaign_id: id, campaign_name: cname });
      }
      return {
        summary: `Create day-parting schedule "${name}" (starts switched OFF):\n`
          + `- Bids ${plan.percent > 0 ? '+' : ''}${plan.percent}% on ${plan.dayLabel}, ${plan.hourLabel} (marketplace time); other hours unchanged\n`
          + `- ${campaigns.length} campaign(s): ${campaigns.slice(0, 5).map((c) => `"${noEmDash(c.campaign_name)}"`).join(', ')}${campaigns.length > 5 ? ', ...' : ''}`,
        args: {
          profile_name: name, campaign_type: 'SPONSORED_PRODUCTS', marketplace_id: ctx.marketplaceId,
          campaign_list: campaigns.map((c) => ({ ...c, campaign_type: 'SPONSORED_PRODUCTS', marketplace_id: ctx.marketplaceId, ad_group: [], keyword_type: [], keyword: [] })),
          dayparting_configuration: plan.grid,
          days_data: Object.fromEntries(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => [d, 1])),
          timing_data: Object.fromEntries(HOUR_LABELS.map((h) => [h, 1])),
        },
      };
    },
    async execute(ctx, a) {
      const r = await advertisingService.createDayparting(ctx.userId, { ...a, marketplace_id: ctx.marketplaceId });
      return { message: `Schedule created (id ${r.id}), switched off. Switch it on when ready.`, id: r.id };
    },
  },

  archive_campaigns: {
    async prepare(ctx, a) {
      const ids = [...new Set(((a['campaign_ids'] as unknown[]) ?? []).map(String))];
      const items: Array<{ campaign_id: string; ad_type: string; name: string }> = [];
      for (const id of ids) {
        const m = await campaignMeta(ctx, id);
        const ad = shortAdType(String(m['ad_type'] ?? m['campaign_type'] ?? 'SPONSORED_PRODUCTS'));
        const name = noEmDash(String(m['campaign_name'] ?? id)) ?? id;
        if (String(m['state'] ?? '').toUpperCase() === 'ARCHIVED') throw new ToolRefused(`"${name}" is already archived.`);
        if (ad === 'TV') throw new ToolRefused(`"${name}" is a Sponsored TV campaign. Amazon does not allow archiving those through the API; pause it, or archive it in the Amazon Ads console.`);
        items.push({ campaign_id: id, ad_type: ad, name });
      }
      return {
        summary: `ARCHIVE ${items.length} campaign(s). This cannot be undone: they stop for good and cannot be turned on again.\n${items.map((x) => `- "${x.name}" (${x.ad_type})`).join('\n')}`,
        args: { items },
      };
    },
    async execute(ctx, a) {
      const items = (a['items'] as Array<{ campaign_id: string; ad_type: 'SP' | 'SB' | 'SD'; name: string }>) ?? [];
      const client = new AmazonAdvertisingClient(ctx.dbName, ctx.marketplaceId);
      const done: string[] = [];
      const failed: string[] = [];
      for (const type of ['SP', 'SB', 'SD'] as const) {
        const group = items.filter((x) => x.ad_type === type);
        if (!group.length) continue;
        const res = await client.archiveCampaigns(type, group.map((x) => x.campaign_id)).catch((e: Error) => group.map(() => ({ code: 'ERROR', details: e.message })));
        group.forEach((x, i) => (res[i]?.code === 'SUCCESS' ? done : failed).push(x.campaign_id));
      }
      const pool = getTenantPool(ctx.dbName);
      for (const id of done) {
        await pool.query('UPDATE all_campaign_list SET state = ? WHERE campaign_id = ? AND marketplace_id = ?', ['ARCHIVED', id, ctx.marketplaceId]).catch(() => undefined);
      }
      const { changeEventService } = await import('./change-event.service.js');
      changeEventService.recordInBackground(ctx.dbName, items.filter((x) => done.includes(x.campaign_id)).map((x) => ({
        marketplace_id: ctx.marketplaceId, ad_type: x.ad_type, entity_type: 'campaign' as const, entity_id: x.campaign_id,
        entity_label: x.name, campaign_id: x.campaign_id, campaign_name: x.name, field: 'state' as const, new_value: 'ARCHIVED', source: 'you' as const,
      })));
      return { affected_count: done.length, failed_count: failed.length, actions: [...done.map(() => ({ status: 'applied' })), ...failed.map(() => ({ status: 'failed', error: 'Amazon did not archive it' }))] };
    },
  },

  change_placement: {
    async prepare(ctx, a) {
      const meta = await campaignMeta(ctx, String(a['campaign_id'] ?? ''));
      if (adTypeOfCampaign(meta) !== 'SP') throw new ToolRefused('Placement boosts can only be changed on Sponsored Products campaigns.');
      const pct = clampInt(a['percentage'], 0, 900, -1);
      if (pct < 0) throw new ToolRefused('The boost must be between 0 and 900 percent.');
      const placement = String(a['placement']);
      return {
        summary: `Campaign "${meta['campaign_name']}": ${PLACEMENT_WORDS[placement] ?? placement} boost to ${pct}%`,
        args: { campaign_id: String(meta['campaign_id']), placement, percentage: pct },
      };
    },
    async execute(ctx, a) {
      return advertisingService.updateCampaignPlacement(ctx.userId, { marketplace_id: ctx.marketplaceId, ...(a as object) } as never);
    },
  },

  change_ad_group: {
    async prepare(ctx, a) {
      const meta = await campaignMeta(ctx, String(a['campaign_id'] ?? ''));
      const agid = String(a['ad_group_id'] ?? '');
      const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
        `SELECT MAX(ad_group_name) AS name FROM all_targeting_list WHERE marketplace_id = ? AND campaign_id = ? AND ad_group_id = ?`,
        [ctx.marketplaceId, String(meta['campaign_id']), agid],
      );
      const name = (rows as RowDataPacket[])[0]?.['name'];
      if (name == null) throw new ToolRefused('That ad group was not found in this campaign. Use list_ad_groups.');
      const body: Record<string, unknown> = { campaign_id: String(meta['campaign_id']), ad_group_id: agid };
      const parts: string[] = [];
      if (a['default_bid'] != null) {
        const bid = r2(Number(a['default_bid']));
        if (!(bid >= minBid(ctx))) throw new ToolRefused(`A bid cannot be below ${money(ctx, minBid(ctx))}.`);
        body['default_bid'] = bid; parts.push(`default bid ${money(ctx, bid)}`);
      }
      if (a['state']) { body['state'] = a['state']; parts.push(a['state'] === 'PAUSED' ? 'pause it' : 'turn it on'); }
      if (a['new_name']) { body['ad_group_name'] = String(a['new_name']).trim(); parts.push(`rename to "${body['ad_group_name']}"`); }
      if (!parts.length) throw new ToolRefused('Say what to change: default_bid, state or new_name.');
      return { summary: `Ad group "${name}" in "${meta['campaign_name']}": ${parts.join(', ')}`, args: body, auto: body['default_bid'] == null && body['ad_group_name'] == null };
    },
    async execute(ctx, a) {
      return advertisingService.updateAdGroup(ctx.userId, { marketplace_id: ctx.marketplaceId, ...(a as object) } as never);
    },
  },

  pause_or_enable_product_ads: {
    async prepare(ctx, a) {
      const ids = [...new Set(((a['product_ad_ids'] as string[]) ?? []).map(String))];
      const state = a['state'] === 'ENABLED' ? 'ENABLED' : 'PAUSED';
      const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
        `SELECT product_ad_id, MAX(asin) AS asin, MAX(sku) AS sku FROM advertising_product_ads
          WHERE marketplace_id = ? AND product_ad_id IN (${marks(ids.length)}) GROUP BY product_ad_id`,
        [ctx.marketplaceId, ...ids],
      );
      const found = new Map((rows as RowDataPacket[]).map((r) => [String(r['product_ad_id']), r]));
      const missing = ids.filter((i) => !found.has(i));
      if (missing.length) throw new ToolRefused(`Product ad ${missing[0]} was not found in this account. Use list_product_ads.`);
      return {
        summary: `${state === 'PAUSED' ? 'Pause' : 'Turn on'} ${ids.length} product ad(s):\n${ids.map((i) => `${found.get(i)!['asin']} (SKU ${found.get(i)!['sku'] ?? '?'})`).join('\n')}`,
        args: { ids, state },
        auto: ids.length <= AUTO_MAX_ITEMS,
      };
    },
    async execute(ctx, a) {
      const actions: Array<{ status: string; error: string | null }> = [];
      for (const id of a['ids'] as string[]) {
        try {
          await advertisingService.updateProductAdState(ctx.userId, id, { marketplace_id: ctx.marketplaceId, state: a['state'] } as never);
          actions.push({ status: 'success', error: null });
        } catch (err) { actions.push({ status: 'failed', error: (err as Error).message }); }
      }
      return { actions };
    },
  },

  add_product_targets: {
    async prepare(ctx, a) {
      const meta = await campaignMeta(ctx, String(a['campaign_id'] ?? ''));
      if (adTypeOfCampaign(meta) !== 'SP') throw new ToolRefused('Product targets can be added here only to Sponsored Products campaigns.');
      const asins = asinList(a['asins']);
      if (!asins.length) throw new ToolRefused('Say which ASINs to target.');
      const bid = r2(Number(a['bid']));
      if (!(bid >= minBid(ctx))) throw new ToolRefused(`A bid cannot be below ${money(ctx, minBid(ctx))}.`);
      const agid = String(a['ad_group_id']);
      const source = await negateSourceOf(ctx, a['negate_in_source'], String(meta['campaign_id']));
      return {
        summary: [
          `Target ${asins.length} product page(s) in "${meta['campaign_name']}" (ad group ${agid}) at ${money(ctx, bid)}:\n${asins.join(', ')}`,
          ...(source ? [negateLine(source, asins)] : []),
        ].join('\n'),
        args: {
          targets: asins.map((x) => ({ campaign_id: String(meta['campaign_id']), ad_group_id: agid, expression_type: 'asinSameAs', value: x, bid, state: 'ENABLED' })),
          ...(source ? { negate_in_source: source, negate_asins: asins } : {}),
        },
      };
    },
    async execute(ctx, a) {
      const res = await advertisingService.createProductTargets(ctx.userId, { marketplace_id: ctx.marketplaceId, targets: a['targets'] as never });
      return negateAfterTargets(ctx, res, (a['negate_in_source'] as NegateSource | undefined) ?? null, (a['negate_asins'] as string[] | undefined) ?? []);
    },
  },

  add_negative_product_targets: {
    async prepare(ctx, a) {
      const meta = await campaignMeta(ctx, String(a['campaign_id'] ?? ''));
      if (adTypeOfCampaign(meta) !== 'SP') throw new ToolRefused('Product pages can be blocked here only in Sponsored Products campaigns.');
      const asins = asinList(a['asins']);
      if (!asins.length) throw new ToolRefused('Say which ASINs to block.');
      const agid = a['ad_group_id'] ? String(a['ad_group_id']) : null;
      return {
        summary: `Block ${asins.length} product page(s) in "${meta['campaign_name']}" (${agid ? `ad group ${agid}` : 'every ad group of the campaign'}) as negative product target(s):\n${asins.join(', ')}`,
        args: { negative_keywords: asins.map((asin) => ({ campaign_id: String(meta['campaign_id']), ...(agid ? { ad_group_id: agid } : {}), keyword_text: asin, match_type: 'NEGATIVE_EXACT' })) },
      };
    },
    async execute(ctx, a) {
      return advertisingService.createNegativeKeywords(ctx.userId, { marketplace_id: ctx.marketplaceId, negative_keywords: a['negative_keywords'] as never });
    },
  },

  remove_negatives: {
    async prepare(ctx, a) {
      const ids = [...new Set(((a['ids'] as string[]) ?? []).map(String))];
      const found = await advertisingRepository.getNegativesByIds(ctx.dbName, ctx.marketplaceId, ids);
      const byId = new Map(found.map((f) => [String(f.id), f]));
      const missing = ids.filter((i) => !byId.has(i));
      if (missing.length) throw new ToolRefused(`Negative ${missing[0]} was not found. Use list_negatives to get real ids.`);
      return {
        summary: `Remove ${ids.length} negative(s), so these can show ads again (cannot be undone on Amazon):\n${ids.map((i) => `"${byId.get(i)!.value ?? byId.get(i)!.amazon_id}"`).join(', ')}`,
        args: { ids },
      };
    },
    async execute(ctx, a) {
      return advertisingService.deleteNegativeTargeting(ctx.userId, { marketplace_id: ctx.marketplaceId, ids: a['ids'] as string[] });
    },
  },

  create_portfolio: {
    async prepare(ctx, a) {
      const name = String(a['name'] ?? '').trim();
      if (!name) throw new ToolRefused('The portfolio needs a name.');
      const body: Record<string, unknown> = { name, state: 'ENABLED' };
      let line = `Create portfolio "${name}"`;
      if (a['monthly_budget'] != null) {
        const amt = r2(Number(a['monthly_budget']));
        if (!(amt >= 1)) throw new ToolRefused('A monthly budget must be at least 1.');
        Object.assign(body, { amount: amt, policy: 'MONTHLY_RECURRING', currency_code: getMarketplaceById(ctx.marketplaceId)?.currency_code ?? undefined });
        line += ` with a monthly budget of ${money(ctx, amt)}`;
      }
      return { summary: line, args: body };
    },
    async execute(ctx, a) {
      return portfolioOutcome(await advertisingService.createPortfolio(ctx.userId, { marketplace_id: ctx.marketplaceId, ...(a as object) } as never));
    },
  },

  change_portfolio: {
    async prepare(ctx, a) {
      const pf = (await advertisingService.getAllPortfolios(ctx.userId, ctx.marketplaceId) as unknown as Array<Record<string, unknown>>)
        .find((p) => String(p['portfolioId']) === String(a['portfolio_id']));
      if (!pf) throw new ToolRefused('That portfolio was not found. Use list_portfolios.');
      const body: Record<string, unknown> = { portfolio_id: String(a['portfolio_id']), name: String(a['new_name'] ?? pf['name'] ?? '').trim() };
      const parts: string[] = [];
      if (a['new_name']) parts.push(`rename to "${body['name']}"`);
      const change = portfolioBudgetChange(a, pf['budget'] as Record<string, unknown> | undefined, getMarketplaceById(ctx.marketplaceId)?.currency_code ?? undefined);
      if (change) {
        Object.assign(body, change.args);
        parts.push(change.line(ctx));
      }
      if (!parts.length) throw new ToolRefused('Say what to change: new_name, monthly_budget, date_range_budget or remove_budget.');
      return { summary: `Portfolio "${pf['name']}": ${parts.join(', ')}`, args: body };
    },
    async execute(ctx, a) {
      return portfolioOutcome(await advertisingService.updatePortfolio(ctx.userId, { marketplace_id: ctx.marketplaceId, ...(a as object) } as never));
    },
  },

  apply_ai_strategy: {
    async prepare(ctx, a) {
      const preset = getPresetByKey(String(a['preset_key'] ?? ''));
      if (!preset) throw new ToolRefused('That preset does not exist. Use list_strategy_presets.');
      const presetType = TYPE_OF_AD[preset.adType ?? 'SPONSORED_PRODUCTS'] ?? 'SP';
      const all = await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId });
      const ids = [...new Set(((a['campaign_ids'] as string[]) ?? []).map(String))];
      const campaigns: Array<{ campaign_id: string; campaign_name: string }> = [];
      const existing = (await rulePresetService.listActiveStrategies(ctx.userId, ctx.marketplaceId).catch(() => ({ records: [] }))).records as Array<Record<string, unknown>>;
      const autopilotOwned = await autopilotRepository.listOwnMasterIds(ctx.dbName, ctx.marketplaceId).catch(() => new Set<number>());
      for (const id of ids) {
        const m = all.find((x) => String(x['campaign_id']) === id);
        if (!m) throw new ToolRefused(`Campaign ${id} was not found. Use list_campaigns.`);
        const owner = existing.find((s) => s['rule_status'] === 'ACTIVE' && Object.keys((s['campaign_list'] ?? {}) as object).includes(id));
        if (owner && autopilotOwned.has(Number(owner['id']))) {
          throw new ToolRefused(`"${m['campaign_name']}" is managed by Autopilot (its strategy "${owner['name']}"). Tell the admin: to put a different strategy on it, take it out of Autopilot's products first, or pause Autopilot.`);
        }
        if (owner) {
          throw new ToolRefused(`"${m['campaign_name']}" is already run by the AI strategy "${owner['name']}" (id ${owner['id']}). Two strategies on one campaign would fight. Ask the admin: switch that strategy instead (change_ai_strategy changes it for ALL its ${Object.keys((owner['campaign_list'] ?? {}) as object).length} campaigns), or leave this campaign out.`);
        }
        if (adTypeOfCampaign(m) !== presetType) throw new ToolRefused(`"${m['campaign_name']}" is not a ${presetType} campaign, and this preset is for ${presetType} only.`);
        campaigns.push({ campaign_id: id, campaign_name: String(m['campaign_name'] ?? id) });
      }
      const p = presetParams(a, Boolean(preset.needsBreakEven));
      const startNow = a['start_now'] !== false;
      return {
        summary: [
          `Apply AI strategy "${noEmDash(preset.name)}" to ${campaigns.length} campaign(s), target ACoS ${p.target_acos}%${p.break_even != null ? `, break-even ${p.break_even}%` : ''}`,
          `${startNow ? 'Switch it on and run it now' : 'Create it switched off'}`,
          `Campaigns: ${campaigns.slice(0, 10).map((c) => c.campaign_name).join(', ')}${campaigns.length > 10 ? ', ...' : ''}`,
        ].join('\n'),
        args: { preset_key: preset.key, campaigns, ...p, activate: startNow, run_now: startNow },
      };
    },
    async execute(ctx, a) {
      return rulePresetService.bulkApplyPreset(ctx.userId, { marketplace_id: ctx.marketplaceId, marketplace_name: getMarketplaceById(ctx.marketplaceId)?.name, ...(a as object) } as never);
    },
  },

  change_ai_strategy: {
    async prepare(ctx, a) {
      const s = await strategyById(ctx, Number(a['strategy_id']));
      const camps = (s['campaign_list'] ?? {}) as Record<string, string>;
      if (a['campaign_id'] != null && !(String(a['campaign_id']) in camps)) {
        throw new ToolRefused(`That campaign is not in the strategy "${s['name']}" (it runs: ${Object.values(camps).slice(0, 5).join(', ')}). To put a preset on that campaign, use apply_ai_strategy instead.`);
      }
      const preset = getPresetByKey(String(a['preset_key'] ?? ''));
      if (!preset) throw new ToolRefused('That preset does not exist. Use list_strategy_presets.');
      if ((preset.adType ?? 'SPONSORED_PRODUCTS') !== (s['ad_type'] ?? 'SPONSORED_PRODUCTS')) throw new ToolRefused('A strategy can only switch to a preset of the same ad type.');
      const p = presetParams({ target_acos: s['target_acos'], break_even_acos: s['break_even'], bid_floor: s['bid_floor'], bid_ceiling: s['bid_ceiling'], ...a }, Boolean(preset.needsBreakEven));
      const samePreset = preset.key === s['preset_key'];
      const same = (x: unknown, y: unknown): boolean => (x == null || Number(x) === 0 ? null : Number(x)) === (y == null || Number(y) === 0 ? null : Number(y));
      if (samePreset && same(p.target_acos, s['target_acos']) && same(p.break_even, s['break_even']) && same(p.bid_floor, s['bid_floor']) && same(p.bid_ceiling, s['bid_ceiling'])) {
        throw new ToolRefused(`Nothing would change: "${s['name']}" already uses ${s['preset_name']} at ${s['target_acos']}% target ACoS. Ask the admin which preset (list_strategy_presets, same ad type) or which target ACoS to switch to.`);
      }
      const acosPart = same(p.target_acos, s['target_acos']) ? `target ACoS stays ${p.target_acos}%` : `target ACoS ${s['target_acos'] ?? '?'}% -> ${p.target_acos}%`;
      return {
        summary: (samePreset
          ? `AI strategy "${s['name']}": keep ${noEmDash(preset.name)}, ${acosPart}. Same campaigns, same on/off.`
          : `Switch AI strategy "${s['name']}" from ${s['preset_name'] ?? 'its preset'} to ${noEmDash(preset.name)}, ${acosPart}. Same campaigns, same on/off.`
        ) + `
Affects ${Object.keys(camps).length} campaign(s): ${Object.values(camps).slice(0, 8).join(', ')}${Object.keys(camps).length > 8 ? ', ...' : ''}`,
        args: { strategy_id: Number(s['id']), preset_key: preset.key, ...p },
      };
    },
    async execute(ctx, a) {
      const { strategy_id, ...rest } = a as Record<string, unknown>;
      return rulePresetService.changeStrategy(ctx.userId, Number(strategy_id), { marketplace_id: ctx.marketplaceId, ...rest } as never);
    },
  },

  switch_automation: {
    async prepare(ctx, a) {
      const kind = String(a['kind']); const id = Number(a['id']); const action = String(a['action']);
      let name: string;
      if (kind === 'strategy') {
        const s = await strategyById(ctx, id);
        name = `AI strategy "${s['name']}"`;
      } else if (kind === 'rule') {
        const { master } = await advertisingRepository.getMasterRuleById(ctx.dbName, id);
        const m = master as Record<string, unknown> | null;
        if (!m || String(m['marketplace_id']) !== ctx.marketplaceId || m['rule_mode'] === 'AI_STRATEGY') throw new ToolRefused('That rule was not found. Use list_automations.');
        name = `rule "${noEmDash(String(m['name'] ?? id))}"`;
      } else {
        const d = await advertisingRepository.getDaypartingById(ctx.dbName, id) as Record<string, unknown> | null;
        if (!d || String(d['marketplace_id']) !== ctx.marketplaceId) throw new ToolRefused('That day-parting schedule was not found. Use list_automations.');
        if (String(d['source'] ?? '') === 'autopilot') throw new ToolRefused('Autopilot runs this schedule. Pause Autopilot instead.');
        name = `day-parting schedule "${d['name']}"`;
      }
      const verb = action === 'on' ? 'Switch on' : action === 'off' ? 'Switch off' : 'Delete';
      return { summary: `${verb} ${name}${action === 'delete' ? ' (cannot be undone)' : ''}`, args: { kind, id, action }, auto: action === 'off' };
    },
    async execute(ctx, a) {
      const id = Number(a['id']); const action = String(a['action']);
      if (a['kind'] === 'strategy') {
        return action === 'delete' ? rulePresetService.deleteStrategy(ctx.userId, id) : rulePresetService.setStrategyStatus(ctx.userId, id, action === 'on' ? 'ACTIVE' : 'INACTIVE');
      }
      if (a['kind'] === 'rule') {
        return action === 'delete' ? advertisingService.deleteRule(ctx.userId, id) : advertisingService.updateRuleStatus(ctx.userId, id, action === 'on' ? 'ACTIVE' : 'INACTIVE');
      }
      return action === 'delete' ? advertisingService.deleteDayparting(ctx.userId, id) : advertisingService.toggleDaypartingStatus(ctx.userId, id, action === 'on' ? '1' : '0');
    },
  },

  run_rule_now: {
    async prepare(ctx, a) {
      const id = Number(a['id']);
      const { master } = await advertisingRepository.getMasterRuleById(ctx.dbName, id);
      const m = master as Record<string, unknown> | null;
      if (!m || String(m['marketplace_id']) !== ctx.marketplaceId) throw new ToolRefused('That strategy or rule was not found. Use list_automations.');
      const live = a['mode'] === 'live';
      return {
        summary: `Run "${noEmDash(String(m['name'] ?? id))}" now, ${live ? 'LIVE: it will change bids on Amazon' : 'as a test: it shows what it would change and changes nothing'}`,
        args: { id, mode: live ? 'live' : 'dry_run' },
        auto: !live,
      };
    },
    async execute(ctx, a) {
      return advertisingService.runRuleNow(ctx.userId, Number(a['id']), a['mode'] === 'live' ? 'live' : 'dry_run');
    },
  },

  autopilot: {
    async prepare(ctx, a) {
      const s = await autopilotRepository.getSettings(ctx.dbName, ctx.marketplaceId).catch(() => null);
      if (!s || s.mode === 'off') throw new ToolRefused('Autopilot is off on this marketplace. Set it up first (autopilot_settings).');
      const action = String(a['action']);
      if (action === 'pause') {
        if (s.paused_at != null) throw new ToolRefused('Autopilot is already paused.');
        return { summary: 'Pause Autopilot (its strategies and schedules switch off)', args: { action }, auto: true };
      }
      if (action === 'resume') {
        if (s.paused_at == null) throw new ToolRefused('Autopilot is not paused.');
        return { summary: 'Resume Autopilot', args: { action } };
      }
      if (action === 'generate_plan') {
        if (s.paused_at != null) throw new ToolRefused('Autopilot is paused. Resume it first.');
        if (!(await appSettingsRepository.getAutopilotEnabled().catch(() => false))) throw new ToolRefused('Autopilot is not available on this platform yet.');
        return {
          summary: s.mode === 'auto'
            ? 'Make a new Autopilot plan now. Autopilot is on "Do it for me", so the plan is applied straight away'
            : 'Make a new Autopilot plan now. It waits for approval; nothing changes on Amazon until it is approved',
          args: { action },
        };
      }
      const planId = Number(a['plan_id']);
      const plan = Number.isFinite(planId) ? await autopilotRepository.getPlanById(ctx.dbName, planId) : null;
      if (!plan || plan.marketplace_id !== ctx.marketplaceId) throw new ToolRefused('That plan was not found. Use autopilot_status.');
      const refusal = planActionRefusal(action, plan.status);
      if (refusal) throw new ToolRefused(refusal);
      const n = plan.applied_master_ids.length;
      if (action === 'approve_plan') return { summary: `Approve and apply Autopilot plan #${planId}`, args: { action, plan_id: planId } };
      if (action === 'discard_plan') return { summary: `Throw away Autopilot plan #${planId} (it was never applied; nothing changes on Amazon)`, args: { action, plan_id: planId } };
      return {
        summary: `Stop Autopilot plan #${planId}: its ${n} strateg${n === 1 ? 'y switches' : 'ies switch'} off and the strategies it replaced switch back on. Bids already sent to Amazon stay as they are`,
        args: { action, plan_id: planId },
      };
    },
    async execute(ctx, a) {
      const action = a['action'];
      if (action === 'pause') return autopilotService.pause(ctx.userId, ctx.marketplaceId, 'Paused by a Bid Bison admin');
      if (action === 'resume') { await autopilotService.resume(ctx.userId, ctx.marketplaceId); return { message: 'Autopilot resumed.' }; }
      if (action === 'generate_plan') {
        const r = await autopilotService.generatePlan(ctx.userId, ctx.dbName, ctx.marketplaceId, 'manual');
        return { message: `Plan #${r.planId} made, status ${r.status}.`, plan_id: r.planId, status: r.status };
      }
      // Checked again here: the plan may have moved on since the card was made.
      const plan = await autopilotRepository.getPlanById(ctx.dbName, Number(a['plan_id']));
      const refusal = plan ? planActionRefusal(String(action), plan.status) : 'That plan was not found.';
      if (refusal) throw new ToolRefused(refusal);
      if (action === 'discard_plan') { await autopilotService.discardPlan(ctx.userId, Number(a['plan_id'])); return { message: `Plan #${a['plan_id']} thrown away.` }; }
      if (action === 'revert_plan') {
        const r = await autopilotService.revertPlan(ctx.userId, Number(a['plan_id']));
        return { message: `Plan #${a['plan_id']} stopped: ${r.deactivated} switched off, ${r.restored} switched back on. Bids already sent to Amazon are unchanged.` };
      }
      return autopilotService.activatePlan(ctx.userId, Number(a['plan_id']), ctx.dbName);
    },
  },

  autopilot_settings: {
    async prepare(ctx, a) {
      const existing = await autopilotRepository.getSettings(ctx.dbName, ctx.marketplaceId).catch(() => null);
      const change = autopilotSettingsChange(existing, a, { minBid: getBidLimits(ctx.marketplaceId).minBid, symbol: currencySymbolFor(ctx.marketplaceId) });
      if (change.mode !== 'off' && !(await appSettingsRepository.getAutopilotEnabled().catch(() => false))) {
        throw new ToolRefused('Autopilot is not available on this platform yet, so it cannot be switched on.');
      }
      return { summary: change.lines.join('\n'), args: change.input };
    },
    async execute(ctx, a) {
      const saved = await autopilotService.saveSettings(ctx.userId, ctx.marketplaceId, a as Partial<AutopilotSettings>);
      return { message: `Autopilot settings saved. Mode: ${AUTOPILOT_MODE_LABEL[saved.mode]}.`, settings: autopilotSettingsView(saved) };
    },
  },

  mark_alerts_read: {
    async prepare(_ctx, a) {
      const t = a['alert_type'] ? String(a['alert_type']) : null;
      return { summary: t ? `Mark the "${t}" alerts as read` : 'Mark all alerts as read', args: { alert_type: t }, auto: true };
    },
    async execute(ctx, a) {
      return advertisingService.markAlertsRead(ctx.userId, { marketplace_id: ctx.marketplaceId, ...(a['alert_type'] ? { alert_type: String(a['alert_type']) } : {}) });
    },
  },

  export_report: {
    async prepare(ctx, a) {
      const e = EXPORTS[String(a['report'] ?? '')];
      if (!e) throw new ToolRefused(`Pick one of: ${Object.keys(EXPORTS).join(', ')}.`);
      const per = periodOf(a);
      if (e.computed) {
        if ((Date.parse(per.to) - Date.parse(per.from)) / DAY + 1 > 90) throw new ToolRefused('The harvesting review covers at most 90 days.');
        const review = await harvestReviewService.review(ctx.dbName, ctx.marketplaceId, per);
        if (!review.rows.length) throw new ToolRefused(`No search term sold 2 or more times in ${per.label}, so there is nothing to review.`);
        return {
          summary: `Excel file: ${e.label}, ${per.label} (${review.rows.length} search terms)`,
          args: { slug: e.slug, start_date: per.from, end_date: per.to, filename: `${String(a['report'])}_${per.from}_to_${per.to}.xlsx` },
          auto: true,
        };
      }
      const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
        e.dated
          ? `SELECT COUNT(*) AS n FROM \`${e.table}\` WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?`
          : `SELECT COUNT(*) AS n FROM \`${e.table}\` WHERE marketplace_id = ?`,
        e.dated ? [ctx.marketplaceId, per.from, per.to] : [ctx.marketplaceId],
      );
      const n = Number((rows as RowDataPacket[])[0]?.['n'] ?? 0);
      if (!n) throw new ToolRefused(`There is no ${e.label} data${e.dated ? ` for ${per.label}` : ''}, so there is nothing to download.`);
      const filename = `${String(a['report'])}${e.dated ? `_${per.from}_to_${per.to}` : ''}.xlsx`;
      return {
        summary: `Excel file: ${e.label}${e.dated ? `, ${per.label}` : ''} (${Math.min(n, 50_000).toLocaleString('en-GB')} rows${n > 50_000 ? ', the first 50,000' : ''})`,
        args: { slug: e.slug, start_date: e.dated ? per.from : null, end_date: e.dated ? per.to : null, filename },
        auto: true,
      };
    },
    async execute() {
      return { message: 'The file is ready. Press Download on the card.' };
    },
  },

  undo_change: {
    async prepare(ctx, a) {
      const id = Number(a['change_id']);
      const row = await changeEventRepository.getById(ctx.dbName, id);
      if (!row || row.marketplace_id !== ctx.marketplaceId) throw new ToolRefused('That change was not found. Use recent_changes.');
      if (row.status === 'undone') throw new ToolRefused('That change was already undone.');
      const what = `${row.entity_type.replace(/_/g, ' ')} "${row.entity_label ?? row.entity_id ?? ''}"`;
      const line = row.field === 'created'
        ? `Undo adding ${what} (${row.entity_type.startsWith('negative') ? 'it is removed, permanent on Amazon' : 'it is paused'})`
        : row.field === 'strategy'
          ? `Undo the strategy switch on ${what}: back to ${row.old_value ?? 'the previous preset'}`
          : `Undo the ${row.field} change on ${what}: back from ${row.new_value ?? '?'} to ${row.old_value ?? '?'}`;
      return {
        summary: line,
        args: { change_id: id },
      };
    },
    async execute(ctx, a) {
      const out = await changeUndoService.undo(ctx.dbName, ctx.userId, ctx.marketplaceId, Number(a['change_id']));
      return { message: out.message };
    },
  },

  refresh_data: {
    async prepare(_ctx, a) {
      const what = String(a['what']);
      if (!['campaigns', 'orders', 'bids'].includes(what)) throw new ToolRefused('Pick campaigns, orders or bids.');
      return { summary: `Fetch fresh ${what} from Amazon now (changes nothing on Amazon)`, args: { what }, auto: true };
    },
    async execute(ctx, a) {
      if (a['what'] === 'campaigns') await advertisingService.triggerCampaignSync(ctx.userId, ctx.marketplaceId);
      else if (a['what'] === 'orders') await advertisingService.triggerOrderSync(ctx.userId, ctx.marketplaceId);
      else await advertisingService.backfillKeywordBids(ctx.userId, { marketplace_id: ctx.marketplaceId });
      return { message: `Started. Fresh ${a['what']} should show in a few minutes.` };
    },
  },
};

// ─── helpers for listings and orders ─────────────────────────────────────────

/** Units to order to cover 30 days at the recent rate, after stock on hand and inbound. Pure, for the tests. */
export function restockFor30Days(avgDailyUnits: number, inStock: number, inbound: number): number {
  return Math.max(0, Math.ceil(avgDailyUnits * 30 - inStock - inbound));
}

/** Order statuses that mean "not shipped yet" in the orders report. */
const UNSHIPPED = ['Pending', 'Unshipped', 'PartiallyShipped', 'Shipping'];

/**
 * The newest row of each SKU in the listings report (it keeps every snapshot), filtered by SKU,
 * ASIN, status or a search, newest first.
 */
async function latestListings(
  ctx: ToolContext,
  f: { sku?: string; asin?: string; status?: string | null; search?: string | null; limit?: number },
): Promise<RowDataPacket[]> {
  const where = ['p.marketplace_id = ?'];
  const params: unknown[] = [ctx.marketplaceId, ctx.marketplaceId];
  if (f.sku) { where.push('p.seller_sku = ?'); params.push(f.sku); }
  if (f.asin) { where.push('UPPER(p.asin1) = ?'); params.push(f.asin); }
  if (f.status) { where.push("LOWER(COALESCE(p.status, '')) = ?"); params.push(f.status); }
  if (f.search) {
    where.push('(p.item_name LIKE ? OR p.seller_sku LIKE ? OR p.asin1 LIKE ?)');
    const like = `%${f.search}%`;
    params.push(like, like, like);
  }
  const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
    `SELECT p.seller_sku, p.asin1, p.item_name, p.price, p.status, p.quantity, p.stock_quantity, p.fulfillment_channel, p.ineligible_status
       FROM product_report_data p
       JOIN (SELECT seller_sku, MAX(id) AS max_id FROM product_report_data WHERE marketplace_id = ? AND seller_sku IS NOT NULL AND seller_sku <> '' GROUP BY seller_sku) latest
         ON latest.max_id = p.id
      WHERE ${where.join(' AND ')}
      ORDER BY p.id DESC LIMIT ?`,
    [...params, f.limit ?? 20],
  );
  return rows as RowDataPacket[];
}

async function listingCounts(ctx: ToolContext): Promise<Record<string, number>> {
  const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
    `SELECT COALESCE(p.status, 'unknown') AS status, COUNT(*) AS n
       FROM product_report_data p
       JOIN (SELECT seller_sku, MAX(id) AS max_id FROM product_report_data WHERE marketplace_id = ? AND seller_sku IS NOT NULL AND seller_sku <> '' GROUP BY seller_sku) latest
         ON latest.max_id = p.id
      GROUP BY COALESCE(p.status, 'unknown')`,
    [ctx.marketplaceId],
  );
  return Object.fromEntries((rows as RowDataPacket[]).map((r) => [String(r['status']), Number(r['n'])]));
}

/** Amazon's own listing issues per SKU, newest first, when that report exists for the account. */
async function listingIssues(ctx: ToolContext, skus: string[]): Promise<Map<string, RowDataPacket>> {
  const out = new Map<string, RowDataPacket>();
  if (!skus.length) return out;
  const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
    `SELECT sku, status_text, reason, issue_description, status_change_date FROM merchants_listings_fyp_report
      WHERE marketplace_id = ? AND sku IN (${marks(skus.length)}) ORDER BY id DESC`,
    [ctx.marketplaceId, ...skus],
  ).catch(() => [[] as RowDataPacket[], null] as const);
  for (const r of rows as RowDataPacket[]) if (!out.has(String(r['sku']))) out.set(String(r['sku']), r);
  return out;
}

/**
 * Why a listing is not active: Amazon's stated reason when its listing-issue report has one,
 * otherwise a likely reason clearly labelled as such, never presented as fact. Pure, for the tests.
 */
export function listingWhy(l: Record<string, unknown>, issue?: Record<string, unknown>): Record<string, unknown> {
  if (String(l['status'] ?? '').toLowerCase() === 'active') return {};
  if (issue) {
    return { reason: [issue['status_text'], issue['reason'], issue['issue_description']].filter(Boolean).join(': ').slice(0, 300), reason_source: "Amazon's listing-issue report" };
  }
  if (l['ineligible_status']) return { likely_reason: String(l['ineligible_status']).slice(0, 200), reason_source: 'listings report (ineligible status)' };
  const qty = Number(l['quantity'] ?? l['stock_quantity'] ?? NaN);
  if (Number.isFinite(qty) && qty <= 0) return { likely_reason: 'no stock (quantity 0)', reason_source: 'inferred, not stated by Amazon' };
  return { likely_reason: null, reason_source: 'not available for this account' };
}

/** Order lines (one row per order and SKU) grouped into orders. Pure, for the tests. */
export function groupOrders(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const by = new Map<string, Record<string, unknown> & { items: Array<Record<string, unknown>>; total: number }>();
  for (const r of rows) {
    const id = String(r['amazon_order_id']);
    let o = by.get(id);
    if (!o) {
      const day = r['day'];
      o = {
        order_id: id, date: day instanceof Date ? ymd(day) : String(day ?? '').slice(0, 10), status: r['status'] ?? null,
        fulfilment: r['channel'] ?? null, ship_country: r['country'] ?? null, currency: r['currency'] ?? null, items: [], total: 0,
      };
      by.set(id, o);
    }
    const price = Number(r['price'] ?? 0);
    o.items.push({ sku: r['sku'] ?? null, asin: r['asin'] ?? null, quantity: Number(r['qty'] ?? 0), price: r2(price) });
    o.total = r2(o.total + price);
  }
  return [...by.values()];
}

// ─── helpers for new campaigns ───────────────────────────────────────────────

/** Amazon's limit for Sponsored Products: products (ASINs) in one ad group. */
export const MAX_PRODUCTS_PER_AD_GROUP = 1000;

/**
 * A line for the card when some of the products already run in live campaigns. Amazon allows
 * it (the new campaign runs alongside, nothing existing changes), but the admin should know.
 */
async function overlapLine(ctx: ToolContext, asins: string[]): Promise<string[]> {
  if (!asins.length) return [];
  const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
    `SELECT UPPER(pa.asin) AS asin, pa.campaign_id, MAX(c.campaign_name) AS campaign
       FROM advertising_product_ads pa
       JOIN all_campaign_list c ON c.campaign_id = pa.campaign_id AND c.marketplace_id = pa.marketplace_id
      WHERE pa.marketplace_id = ? AND UPPER(pa.asin) IN (${marks(asins.length)})
        AND UPPER(COALESCE(pa.product_ads_state, '')) = 'ENABLED' AND UPPER(COALESCE(c.state, '')) = 'ENABLED'
      GROUP BY UPPER(pa.asin), pa.campaign_id`,
    [ctx.marketplaceId, ...asins],
  ).catch(() => [[] as RowDataPacket[], null] as const);
  return overlapSummary(rows as Array<Record<string, unknown>>, asins.length);
}

/** Pure, for the tests: rows of (asin, campaign_id, campaign) into the card line. */
export function overlapSummary(rows: Array<Record<string, unknown>>, total: number): string[] {
  if (!rows.length) return [];
  const products = new Set(rows.map((r) => String(r['asin'])));
  const campaigns = new Map(rows.map((r) => [String(r['campaign_id']), String(r['campaign'] ?? r['campaign_id'])]));
  const names = [...campaigns.values()].slice(0, 3).join(', ');
  return [`Already advertised: ${products.size} of these ${total} products run in ${campaigns.size} live campaign(s) (${names}${campaigns.size > 3 ? ', ...' : ''}). The new campaign runs alongside them; nothing existing changes.`];
}

const normCache = new Map<string, { at: number; v: { medianBudget: number | null; avgCpc: number | null } }>();

/** The account's usual daily budget (median of live campaigns) and 30-day CPC, cached 10 minutes. */
async function accountNorms(ctx: ToolContext): Promise<{ medianBudget: number | null; avgCpc: number | null }> {
  const key = `${ctx.dbName}|${ctx.marketplaceId}`;
  const hit = normCache.get(key);
  if (hit && Date.now() - hit.at < 600_000) return hit.v;
  const meta = await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId });
  const budgets = meta
    .filter((m) => String(m['state'] ?? '').toUpperCase() === 'ENABLED' && Number(m['budget_amount']) > 0)
    .map((m) => Number(m['budget_amount'])).sort((x, y) => x - y);
  const medianBudget = budgets.length ? budgets[Math.floor(budgets.length / 2)]! : null;
  const { flat } = await campaignTotals(ctx, daysAgo(30), yesterday());
  let spend = 0, clicks = 0;
  for (const v of flat.values()) { spend += v.kpi?.spend ?? 0; clicks += v.kpi?.clicks ?? 0; }
  const v = { medianBudget, avgCpc: clicks > 0 ? r2(spend / clicks) : null };
  normCache.set(key, { at: Date.now(), v });
  return v;
}

/**
 * Why a new campaign's budget or bid is far above the account's usual (more than 3x the median
 * daily budget, or 3x the average CPC), or null when it is in line. Pure, for the tests.
 */
export function checkAgainstNorms(budget: number, bid: number, n: { medianBudget: number | null; avgCpc: number | null }): string | null {
  if (n.medianBudget != null && budget > Math.max(3 * n.medianBudget, n.medianBudget + 10)) {
    return `A ${budget.toFixed(2)} daily budget is more than 3 times this account's usual campaign budget (median ${n.medianBudget.toFixed(2)}).`;
  }
  if (n.avgCpc != null && bid > Math.max(3 * n.avgCpc, n.avgCpc + 0.3)) {
    return `A ${bid.toFixed(2)} default bid is more than 3 times this account's average cost per click (${n.avgCpc.toFixed(2)}).`;
  }
  return null;
}

// ─── helpers for the new reads ───────────────────────────────────────────────

/** Total store sales (the dashboard definition) and TACoS for a period, given its ad spend. */
async function storeSales(ctx: ToolContext, from: string, to: string, adSpend: number): Promise<{ total_sales: number; tacos: number | null }> {
  const rows = await advertisingRepository.getOrderSales(ctx.dbName, ctx.marketplaceId, from, to, false);
  const total = r2(Number((rows as RowDataPacket[])[0]?.['sales'] ?? 0));
  return { total_sales: total, tacos: total > 0 ? r2((adSpend / total) * 100) : null };
}

/**
 * How long a B Mate lookup waits for Amazon's full product ad list. A large account takes about
 * a minute; past this the tool says "still reading", never a guess.
 */
const ADS_WAIT_MS = 90_000;

/** Most products one get_product call reads. */
const MAX_PRODUCTS_PER_LOOKUP = 20;

const STOCK_NOTE = 'fba_fulfillable_units is the fulfillable quantity (what Seller Central shows as Available; reserved, inbound and unfulfillable units are not in it), from the FBA inventory report dated stock_as_of, the same figure the stock rule uses. listing_quantity is the listings report figure and is not FBA stock.';

/** A stock figure as B Mate reports it: the number with where and when it was read, or why there is none. Pure, for the tests. */
export function stockView(s: StockReading | undefined, unknownReason?: string): Record<string, unknown> {
  if (!s) return { fba_fulfillable_units: `not available: ${unknownReason ?? 'no inventory report row for this product'}` };
  return { fba_fulfillable_units: s.qty, stock_source: s.source, stock_as_of: s.asOf ?? 'not known' };
}

/** True when any sales data exists in the window (so a product with no rows sold 0). */
const salesDataExists = (covered: { salesTraffic: Set<string>; orders: Set<string> }): boolean => covered.salesTraffic.size > 0 || covered.orders.size > 0;

/**
 * Units sold in the window: the sum of the product's daily units, 0 when sales data exists but
 * the product has none, otherwise "not available" (no data is not zero sales). Pure, for the tests.
 */
export function unitsSold(rows: DailyUnitsRow[] | undefined, source: string | undefined, anyData: boolean): number | string {
  if (rows?.length) return rows.reduce((n, r) => n + Number(r.units || 0), 0);
  return anyData ? 0 : `not available: no sales report data for the last 30 days${source ? ` (${source})` : ''}`;
}

/** How long get_product waits for the product ad list before saying "not available". */
const AD_HISTORY_WAIT_MS = 60_000;

/**
 * Whether each ASIN has (or had) a product ad on Amazon, any state, from the live list. Key '*'
 * carries the reason when the list could not be read in time.
 */
async function adHistory(ctx: ToolContext, asins: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let live;
  try {
    live = await raceTimeout(unadvertisedProductsService.liveAds(ctx.dbName, ctx.marketplaceId, 'any'), AD_HISTORY_WAIT_MS, 'timeout');
  } catch (err) {
    out.set('*', (err as Error).message === 'timeout'
      ? "not available: Amazon's product ad list is still being read; ask again in a minute"
      : "not available: Amazon's product ad list could not be read just now");
    return out;
  }
  const skuToAsin = await skuAsinMap(ctx, live.ads.filter((x) => !x.asin && x.sku).map((x) => String(x.sku)));
  const want = new Set(asins);
  const byAsin = new Map<string, Map<string, number>>();
  for (const ad of live.ads) {
    const asin = (ad.asin || (ad.sku ? skuToAsin.get(ad.sku) : '') || '').toUpperCase();
    if (!want.has(asin)) continue;
    const states = byAsin.get(asin) ?? new Map<string, number>();
    states.set(ad.state.toLowerCase(), (states.get(ad.state.toLowerCase()) ?? 0) + 1);
    byAsin.set(asin, states);
  }
  const partial = live.skipped.length ? ` (${live.skipped.join(' and ')} ads could not be read)` : '';
  for (const asin of asins) {
    const s = byAsin.get(asin);
    out.set(asin, s
      ? `yes: ${[...s.values()].reduce((n, v) => n + v, 0)} product ad(s) on Amazon (${[...s].map(([k, v]) => `${v} ${k}`).join(', ')})`
      : `no: no product ad on Amazon in any state${partial}`);
  }
  return out;
}

/** The lazy local copy of product ads: only a fallback when Amazon cannot be read. */
async function cachedProductAds(ctx: ToolContext): Promise<Array<{ adId: string; adType: string; state: string; campaignId: string; adGroupId: string; asin?: string; sku?: string }>> {
  const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
    `SELECT DISTINCT product_ad_id, UPPER(asin) AS asin, sku, product_ads_state AS state, campaign_id, ad_group_id, advertising_type
       FROM advertising_product_ads WHERE marketplace_id = ? AND product_ad_id IS NOT NULL LIMIT 20000`,
    [ctx.marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null] as const);
  return (rows as RowDataPacket[]).map((r) => ({
    adId: String(r['product_ad_id']), adType: shortAdType(String(r['advertising_type'] ?? '')), state: String(r['state'] ?? '').toUpperCase(),
    campaignId: String(r['campaign_id'] ?? ''), adGroupId: String(r['ad_group_id'] ?? ''),
    ...(r['asin'] ? { asin: String(r['asin']) } : {}), ...(r['sku'] ? { sku: String(r['sku']) } : {}),
  }));
}

/** SKU -> ASIN from the listings report, for ads Amazon returns with a SKU only. */
async function skuAsinMap(ctx: ToolContext, skus: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const list = [...new Set(skus)].slice(0, 5000);
  if (!list.length) return out;
  const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
    `SELECT seller_sku, MAX(UPPER(asin1)) AS asin FROM product_report_data WHERE marketplace_id = ? AND seller_sku IN (${marks(list.length)}) GROUP BY seller_sku`,
    [ctx.marketplaceId, ...list],
  ).catch(() => [[] as RowDataPacket[], null] as const);
  for (const r of rows as RowDataPacket[]) if (r['asin']) out.set(String(r['seller_sku']), String(r['asin']));
  return out;
}

/** Campaign names and states from the daily sync. */
async function campaignNames(ctx: ToolContext, ids: string[]): Promise<Map<string, { name: string | null; state: string | null }>> {
  const out = new Map<string, { name: string | null; state: string | null }>();
  if (!ids.length) return out;
  const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
    `SELECT campaign_id, MAX(campaign_name) AS name, MAX(state) AS state FROM all_campaign_list
      WHERE marketplace_id = ? AND campaign_id IN (${marks(ids.length)}) GROUP BY campaign_id`,
    [ctx.marketplaceId, ...ids],
  ).catch(() => [[] as RowDataPacket[], null] as const);
  for (const r of rows as RowDataPacket[]) out.set(String(r['campaign_id']), { name: r['name'] ?? null, state: r['state'] ?? null });
  return out;
}

export interface ReportedAd { ad_id: string | null; asin: string; campaign_id: string | null; campaign: string | null; spend: number; last_day: string | null }

/** Product ads that spent money since `from`, per the Sponsored Products ad report. */
async function reportedAds(ctx: ToolContext, f: { asins?: string[]; campaignId?: string }, from: string): Promise<ReportedAd[]> {
  if (f.asins && !f.asins.length) return [];
  const where = ['marketplace_id = ?', 'report_date >= ?', 'cost > 0', "advertised_asin IS NOT NULL AND advertised_asin <> ''"];
  const params: unknown[] = [ctx.marketplaceId, from];
  if (f.asins) { where.push(`UPPER(advertised_asin) IN (${marks(f.asins.length)})`); params.push(...f.asins); }
  if (f.campaignId) { where.push('campaign_id = ?'); params.push(f.campaignId); }
  const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
    `SELECT NULLIF(ad_id, '') AS ad_id, UPPER(advertised_asin) AS asin, MAX(campaign_id) AS campaign_id, MAX(campaign_name) AS campaign,
            SUM(cost) AS spend, DATE_FORMAT(MAX(report_date), '%Y-%m-%d') AS last_day
       FROM sp_advertised_product_report WHERE ${where.join(' AND ')}
      GROUP BY NULLIF(ad_id, ''), UPPER(advertised_asin) LIMIT 500`,
    params,
  ).catch(() => [[] as RowDataPacket[], null] as const);
  return (rows as RowDataPacket[]).map((r) => ({
    ad_id: r['ad_id'] == null ? null : String(r['ad_id']), asin: String(r['asin']), campaign_id: r['campaign_id'] == null ? null : String(r['campaign_id']),
    campaign: r['campaign'] ?? null, spend: r2(Number(r['spend'] ?? 0)), last_day: r['last_day'] ?? null,
  }));
}

/**
 * A lookup that contradicts the ad report (ads that spent money missing from the ad list). The
 * chat must say the answer is not reliable instead of giving it as fact; bmate-reply-checks
 * enforces that in code. Pure, for the tests.
 */
export function conflictNote(rows: ReportedAd[], listName: string): { note: string; asins: string[]; evidence: Array<Record<string, unknown>> } {
  const asins = [...new Set(rows.map((r) => r.asin))];
  return {
    note: `NOT RELIABLE: the ad report shows ad spend for ${asins.length} product(s) (${asins.slice(0, 10).join(', ')}${asins.length > 10 ? ', ...' : ''}) that ${listName} does not account for. Tell the admin this answer is not reliable for them and show the evidence; do not present them as having no ads.`,
    asins,
    evidence: rows.slice(0, 10).map((r) => ({ asin: r.asin, campaign: r.campaign, campaign_id: r.campaign_id, ad_id: r.ad_id, spend: r.spend, last_day_with_spend: r.last_day })),
  };
}

/** Units on their way to Amazon per ASIN, from the latest FBA inventory row of each SKU. */
async function inboundByAsin(ctx: ToolContext, asins: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!asins.length) return out;
  const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
    `SELECT i.asin AS asin,
            SUM(COALESCE(i.afn_inbound_working_quantity, 0) + COALESCE(i.afn_inbound_shipped_quantity, 0) + COALESCE(i.afn_inbound_receiving_quantity, 0)) AS inbound
       FROM fba_fulfilled_inventory i
       JOIN (SELECT sku, MAX(id) AS max_id FROM fba_fulfilled_inventory WHERE marketplace_id = ? AND sku IS NOT NULL AND sku <> '' GROUP BY sku) latest
         ON latest.max_id = i.id
      WHERE i.marketplace_id = ? AND i.asin IN (${marks(asins.length)})
      GROUP BY i.asin`,
    [ctx.marketplaceId, ctx.marketplaceId, ...asins],
  ).catch(() => [[] as RowDataPacket[], null] as const);
  for (const r of rows as RowDataPacket[]) out.set(String(r['asin']).toUpperCase(), Number(r['inbound'] ?? 0));
  return out;
}

async function titlesByAsin(ctx: ToolContext, asins: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!asins.length) return out;
  const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
    `SELECT UPPER(asin1) AS asin, MAX(item_name) AS title FROM product_report_data
      WHERE marketplace_id = ? AND asin1 IN (${marks(asins.length)}) GROUP BY UPPER(asin1)`,
    [ctx.marketplaceId, ...asins],
  ).catch(() => [[] as RowDataPacket[], null] as const);
  for (const r of rows as RowDataPacket[]) if (r['title']) out.set(String(r['asin']), String(r['title']));
  return out;
}

// ─── helpers for the extra changes ───────────────────────────────────────────

const BID_STRATEGY_WORDS: Record<string, string> = {
  LEGACY_FOR_SALES: 'dynamic, down only', AUTO_FOR_SALES: 'dynamic, up and down', MANUAL: 'fixed bids',
};
const AUTO_GROUP_WORDS: Record<string, string> = {
  CLOSE_MATCH: 'close match', LOOSE_MATCH: 'loose match', SUBSTITUTES: 'substitutes', COMPLEMENTS: 'complements',
};
const PLACEMENT_WORDS: Record<string, string> = {
  PLACEMENT_TOP: 'top of search', PLACEMENT_REST_OF_SEARCH: 'rest of search', PLACEMENT_PRODUCT_PAGE: 'product pages',
};
const TYPE_OF_AD: Record<string, string> = { SPONSORED_PRODUCTS: 'SP', SPONSORED_BRANDS: 'SB', SPONSORED_DISPLAY: 'SD' };

/**
 * SB / SD / SP from an upper-cased campaign or ad type: any BRAND is SB, any DISPLAY is SD,
 * everything else SP. Unlike change-event's `adTypeOf`, a bare 'SB' or 'SD' gives SP here.
 */
function adTypeFromUpper(t: string): LiveAdType {
  return t.includes('BRAND') ? 'SB' : t.includes('DISPLAY') ? 'SD' : 'SP';
}

function adTypeOfCampaign(m: RowDataPacket | Record<string, unknown>): string {
  return adTypeFromUpper(String(m['ad_type'] ?? '').toUpperCase());
}

/** Amazon's portfolio reply ({ portfolios: { success, error } }) as a mutation summary. */
/**
 * The budget part of a change_portfolio request: a monthly cap, a date-range cap or no cap.
 * Pure apart from the money formatter, so the rules are testable. Null = no budget change asked.
 */
export function portfolioBudgetChange(
  a: Record<string, unknown>,
  current: Record<string, unknown> | undefined,
  currencyCode: string | undefined,
): { args: Record<string, unknown>; line: (ctx: ToolContext) => string } | null {
  const asked = [a['monthly_budget'] != null, a['date_range_budget'] != null, a['remove_budget'] === true].filter(Boolean).length;
  if (!asked) return null;
  if (asked > 1) throw new ToolRefused('Ask for one budget change at a time: a monthly budget, a date range budget, or no budget.');
  const had = current && current['policy'] && current['policy'] !== 'NO_CAP' && Number(current['amount']) > 0
    ? `${current['policy'] === 'DATE_RANGE' ? 'date range' : 'monthly'} ${Number(current['amount'])}` : null;

  if (a['remove_budget'] === true) {
    if (!had) throw new ToolRefused('That portfolio has no budget cap to remove.');
    return { args: { policy: 'NO_CAP' }, line: () => `remove its budget cap (was ${had}); it will have no spending limit` };
  }
  if (a['monthly_budget'] != null) {
    const amt = r2(Number(a['monthly_budget']));
    if (!(amt >= 1)) throw new ToolRefused('A monthly budget must be at least 1.');
    return { args: { amount: amt, policy: 'MONTHLY_RECURRING', currency_code: currencyCode }, line: (ctx) => `monthly budget ${money(ctx, amt)}` };
  }
  const amt = r2(Number(a['date_range_budget']));
  if (!(amt >= 1)) throw new ToolRefused('A date range budget must be at least 1.');
  const start = portfolioYmd(a['budget_start_date']);
  const end = portfolioYmd(a['budget_end_date']);
  if (!start || !end) throw new ToolRefused('A date range budget needs a start date and an end date (YYYY-MM-DD).');
  if (end < start) throw new ToolRefused('The end date is before the start date.');
  return {
    args: { amount: amt, policy: 'DATE_RANGE', start_date: start, end_date: end, currency_code: currencyCode },
    line: (ctx) => `budget ${money(ctx, amt)} from ${start} to ${end}`,
  };
}

export function portfolioOutcome(raw: unknown): { actions: Array<{ status: string; error: string | null }> } {
  const p = ((raw ?? {}) as Record<string, unknown>)['portfolios'] as Record<string, unknown> | undefined;
  const errs = ((p?.['error'] as Array<Record<string, unknown>>) ?? []);
  const ok = ((p?.['success'] as unknown[]) ?? []).length;
  const msg = (e: Record<string, unknown>): string => {
    const first = ((e['errors'] as Array<Record<string, unknown>>) ?? [])[0];
    return String(first?.['errorValue'] ? JSON.stringify(first['errorValue']).slice(0, 200) : e['message'] ?? 'Amazon refused it.');
  };
  if (!ok && !errs.length) return { actions: [{ status: 'success', error: null }] };
  return { actions: [...new Array(ok).fill({ status: 'success', error: null }), ...errs.map((e) => ({ status: 'failed', error: msg(e) }))] };
}

const RULE_METRIC: Record<string, { key: string; label: string; unit: '%' | 'money' | '' }> = {
  acos: { key: 'acos', label: 'ACoS', unit: '%' }, roas: { key: 'roas', label: 'ROAS', unit: '' },
  spend: { key: 'spends', label: 'Spend', unit: 'money' }, sales: { key: 'sales', label: 'Sales', unit: 'money' },
  clicks: { key: 'clicks', label: 'Clicks', unit: '' }, orders: { key: 'unit_ordered', label: 'Orders', unit: '' },
  impressions: { key: 'impressions', label: 'Impressions', unit: '' }, cpc: { key: 'cpc', label: 'CPC', unit: 'money' },
  ctr: { key: 'ctr', label: 'CTR', unit: '%' }, cvr: { key: 'cvr', label: 'CVR', unit: '%' },
};
const RULE_ACTION: Record<string, { token: string; words: string }> = {
  raise_percent: { token: 'increase_bids_percent', words: 'raise bids by' },
  lower_percent: { token: 'decrease_bids_percent', words: 'lower bids by' },
  raise_amount: { token: 'increase_bids_value', words: 'raise bids by' },
  lower_amount: { token: 'decrease_bids_value', words: 'lower bids by' },
  set_bid: { token: 'set_bids', words: 'set bids to' },
};

/**
 * A Rule Book keyword bid rule in EXACTLY the shape the Rule Book form sends (copied from
 * rules the form saved): master rule_type 'bid', sub rule_type 'keywords', criteria with
 * measurement_type 'in_total', the form's action token, the single limit box in max_bid
 * (a floor for decreases, a ceiling otherwise), a lookback time period. The engine reads
 * this through normalizeFormSubRule. Created OFF (rule_status INACTIVE). Pure, for the tests.
 */
export function bidRuleForm(a: Record<string, unknown>, c: { minBid: number; name: string; campaigns: Array<{ campaign_id: string; campaign_name: string; campaign_type: string }>; marketplaceId: string }): { body: Record<string, unknown>; lines: string[] } {
  const conds = (a['conditions'] as Array<{ metric: string; operator: string; value: number }>) ?? [];
  if (!conds.length) throw new ToolRefused('Say when the rule should act, e.g. ACoS over 40% with at least 10 clicks.');
  const criteria = conds.map((x) => {
    const m = RULE_METRIC[x.metric];
    if (!m) throw new ToolRefused(`"${x.metric}" is not a metric a rule can check.`);
    if (!['>', '>=', '<', '<=', '='].includes(x.operator)) throw new ToolRefused(`"${x.operator}" is not a comparison a rule can use.`);
    if (!Number.isFinite(Number(x.value)) || Number(x.value) < 0) throw new ToolRefused(`The value for ${m.label} must be a number of 0 or more.`);
    return { attribute: m.key, measurement_type: 'in_total', operator: x.operator, value: String(Number(x.value)) };
  });
  const act = RULE_ACTION[String(a['action'])];
  if (!act) throw new ToolRefused('The action must raise, lower or set bids.');
  const amount = Number(a['amount']);
  const limit = Number(a['limit']);
  const isPct = String(a['action']).endsWith('_percent');
  if (!(amount > 0)) throw new ToolRefused('Say how much to change the bids.');
  if (isPct && amount > 100 && String(a['action']).startsWith('lower')) throw new ToolRefused('A bid cannot be lowered by more than 100%.');
  if (isPct && amount > 200) throw new ToolRefused('Keep a raise at 200% or less per run.');
  if (!(limit >= c.minBid)) throw new ToolRefused(`Give a bid limit of at least ${c.minBid} (the lowest bid when lowering, the highest when raising).`);
  const lookback = [7, 14, 30, 60].includes(Number(a['lookback_days'])) ? Number(a['lookback_days']) : 14;
  const daily = a['run_daily'] !== false;
  const show = (x: { metric: string; operator: string; value: number }) => {
    const m = RULE_METRIC[x.metric]!;
    return `${m.label} ${x.operator} ${m.unit === 'money' ? `${Number(x.value).toFixed(2)}` : x.value}${m.unit === '%' ? '%' : ''}`;
  };
  const lines = [
    `When: ${conds.map(show).join(' and ')} (last ${lookback} days)`,
    `Then: ${act.words} ${isPct ? `${amount}%` : amount.toFixed(2)}, ${String(a['action']).startsWith('lower') ? 'never below' : 'never above'} ${limit.toFixed(2)}`,
    daily ? 'Checks every day once switched on' : 'Runs only when run by hand',
  ];
  const sub = {
    id: 0, rule_name: c.name, rule_status: 'ACTIVE', rule_type: 'keywords',
    filtered_by: { campaign_list: c.campaigns }, criteria,
    bid_change_type: act.token, bid_value: amount, max_bid: limit,
    asin_included: [], negative_criteria: [], move_to_negative_targeting_type: [], move_to_negative_targeting_ids: [],
    time_periods: { type: 'lookback_period', days: lookback, delay_days: 1, start_date: '', end_date: '' },
    exclude_campaigns: [],
  };
  return {
    lines,
    body: {
      name: c.name, marketplace_id: c.marketplaceId, advertising_type: 'SPONSORED_PRODUCTS', rule_type: 'bid',
      rule_mode: daily ? 'auto-run' : 'manual', schedule_type: 'daily', schedule_day: null, schedule_day_name: null, schedule_week_days: null,
      rule_status: 'INACTIVE', campaign_list: [], sub_rules: [sub], delete_sub_rules: [],
    },
  };
}

/** Amazon's SD rules for a new campaign's money (verified live). Null when fine. Pure, for the tests. */
export function sdCampaignCheck(budget: number, bid: number): string | null {
  if (!(budget >= 1)) return 'A Sponsored Display daily budget must be at least 1.';
  if (!(bid >= 0.02)) return 'The bid must be at least 0.02.';
  if (bid >= budget / 2) return `Amazon needs the bid under half the daily budget: with a budget of ${budget}, keep the bid under ${(budget / 2).toFixed(2)}.`;
  return null;
}

/** The hour labels the day-parting page keys its grid by. */
const HOUR_LABELS = Array.from({ length: 24 }, (_, h) => (h === 0 ? '12am' : h < 12 ? `${h}am` : h === 12 ? '12pm' : `${h - 12}pm`));
const DAY_NAMES: Record<string, string> = { mon: 'monday', tue: 'tuesday', wed: 'wednesday', thu: 'thursday', fri: 'friday', sat: 'saturday', sun: 'sunday' };

/**
 * A day-parting grid in the page's shape (7 days x 24 hours, `cell_value` = bid multiplier,
 * 1 = unchanged) from plain words: days, an hour window and a percent. Pure, for the tests.
 */
export function daypartingPlan(a: Record<string, unknown>): {
  grid: Array<{ day_name: string; time_value: string; cell_value: number }>; percent: number; dayLabel: string; hourLabel: string;
} {
  const from = Math.floor(Number(a['from_hour']));
  const to = Math.floor(Number(a['to_hour']));
  const percent = Math.round(Number(a['change_percent']) * 10) / 10;
  if (!(from >= 0 && from <= 23 && to >= 1 && to <= 24 && to > from)) throw new ToolRefused('The hours must be a window like 18 to 22 (from 0 to 23, to 1 to 24, to after from).');
  if (!Number.isFinite(percent) || percent === 0) throw new ToolRefused('Say how much to change bids in those hours, e.g. +30 or -50 percent.');
  if (percent < -90 || percent > 200) throw new ToolRefused('Keep the change between -90% and +200%.');
  const picked = Array.isArray(a['days']) && (a['days'] as unknown[]).length
    ? [...new Set((a['days'] as unknown[]).map((d) => String(d).slice(0, 3).toLowerCase()).filter((d) => DAY_NAMES[d]))]
    : Object.keys(DAY_NAMES);
  if (!picked.length) throw new ToolRefused('Pick at least one day.');
  const mult = Math.round((1 + percent / 100) * 100) / 100;
  const grid = Object.entries(DAY_NAMES).flatMap(([key, day]) => Array.from({ length: 24 }, (_, h) => ({
    day_name: day, time_value: `${String(h).padStart(2, '0')}:00`,
    cell_value: picked.includes(key) && h >= from && h < to ? mult : 1,
  })));
  const order = Object.keys(DAY_NAMES);
  const dayLabel = picked.length === 7 ? 'every day'
    : picked.sort((x, y) => order.indexOf(x) - order.indexOf(y)).map((d) => d.charAt(0).toUpperCase() + d.slice(1)).join(', ');
  return { grid, percent, dayLabel, hourLabel: `${String(from).padStart(2, '0')}:00 to ${String(to - 1).padStart(2, '0')}:59` };
}

/** SP / SB / SD / TV from the stored ad type. Pure, for the tests. */
export function shortAdType(t: string): 'SP' | 'SB' | 'SD' | 'TV' {
  const u = t.toUpperCase();
  return u.includes('BRAND') ? 'SB' : u.includes('DISPLAY') ? 'SD' : u.includes('TV') || u.includes('TELEVISION') ? 'TV' : 'SP';
}

/** Each ASIN's seller SKU from the account's own reports; refuses ASINs this seller has no SKU for. */
async function skusFor(ctx: ToolContext, asins: string[]): Promise<Map<string, string>> {
  const skuOf = await loadSkusByAsin(getTenantPool(ctx.dbName), ctx.marketplaceId, asins);
  const missing = asins.filter((x) => !skuOf.has(x));
  if (missing.length) throw new ToolRefused(`No SKU found in this account for ${missing.join(', ')}. Use list_products to pick products this seller sells.`);
  return skuOf;
}

async function campaignMeta(ctx: ToolContext, cid: string): Promise<RowDataPacket> {
  const meta = (await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId }))
    .find((m) => String(m['campaign_id']) === cid);
  if (!meta) throw new ToolRefused(`Campaign ${cid} was not found in this account. Use list_campaigns to get real ids.`);
  return meta;
}

/** A product page id: an ASIN (B0...) or a 10-character ISBN. */
const ASIN_RE = /^B0[A-Z0-9]{8}$|^[0-9]{9}[0-9X]$/;

/** ASINs from the model, upper-cased and unique; refuses one that is not an ASIN. */
function asinList(raw: unknown): string[] {
  const asins = [...new Set(((raw as string[]) ?? []).map((x) => String(x).trim().toUpperCase()).filter(Boolean))];
  const bad = asins.find((x) => !ASIN_RE.test(x));
  if (bad) throw new ToolRefused(`${bad} does not look like an ASIN.`);
  return asins;
}

interface NegateSource { campaign_id: string; campaign_name: string; ad_group_id: string | null }

/**
 * negate_in_source, checked: a Sponsored Products campaign of this account, and not the campaign
 * the targets go to (blocking there would block the new target itself). Null when not asked.
 */
async function negateSourceOf(ctx: ToolContext, raw: unknown, targetCampaignId?: string): Promise<NegateSource | null> {
  const src = raw as { campaign_id?: unknown; ad_group_id?: unknown } | undefined;
  if (!src?.campaign_id) return null;
  const meta = await campaignMeta(ctx, String(src.campaign_id));
  if (adTypeOfCampaign(meta) !== 'SP') throw new ToolRefused('Product pages can be blocked here only in Sponsored Products campaigns.');
  if (targetCampaignId && String(meta['campaign_id']) === String(targetCampaignId)) {
    throw new ToolRefused('The source campaign is the one the targets go to: blocking the ASIN there would stop the new target. Name the campaign the search term came from.');
  }
  return { campaign_id: String(meta['campaign_id']), campaign_name: String(meta['campaign_name'] ?? meta['campaign_id']), ad_group_id: src.ad_group_id ? String(src.ad_group_id) : null };
}

const negateLine = (src: NegateSource, asins: string[]): string =>
  `Then block ${asins.join(', ')} in "${src.campaign_name}" (${src.ad_group_id ? `ad group ${src.ad_group_id}` : 'every ad group'}) as negative product target(s), once the target is added`;

type MutationLike = { status?: string; affected_count?: number; failed_count?: number; actions?: Array<{ entity_type?: string; status?: string; error?: string | null }> };

/**
 * Harvesting an ASIN: after the product targets were created, block the same ASINs in the source
 * campaign. Only when every target was accepted: blocking a term whose target failed would lose
 * the sales it brings. The two results are returned as one.
 */
async function negateAfterTargets(ctx: ToolContext, first: unknown, src: NegateSource | null, asins: string[]): Promise<unknown> {
  if (!src || !asins.length) return first;
  const r = (first ?? {}) as MutationLike;
  const targets = (r.actions ?? []).filter((x) => x.entity_type === 'target');
  const allAdded = targets.length > 0 && targets.every((x) => x.status !== 'failed' && !x.error);
  if (!allAdded) {
    return {
      ...r,
      failed_count: Number(r.failed_count ?? 0) + 1,
      actions: [...(r.actions ?? []), { entity_type: 'target', action: 'NEGATE_IN_SOURCE', status: 'failed', error: `Not blocked in "${src.campaign_name}": the product target was not added, so the search term keeps its ads there.` }],
    };
  }
  const second = (await advertisingService.createNegativeKeywords(ctx.userId, {
    marketplace_id: ctx.marketplaceId,
    negative_keywords: asins.map((asin) => ({ campaign_id: src.campaign_id, ...(src.ad_group_id ? { ad_group_id: src.ad_group_id } : {}), keyword_text: asin, match_type: 'NEGATIVE_EXACT' })),
  } as never)) as MutationLike;
  return {
    ...r,
    status: Number(second.failed_count ?? 0) ? 'partial' : r.status,
    affected_count: Number(r.affected_count ?? 0) + Number(second.affected_count ?? 0),
    failed_count: Number(r.failed_count ?? 0) + Number(second.failed_count ?? 0),
    actions: [...(r.actions ?? []), ...(second.actions ?? [])],
  };
}

async function strategyById(ctx: ToolContext, id: number): Promise<Record<string, unknown>> {
  const list = await rulePresetService.listActiveStrategies(ctx.userId, ctx.marketplaceId);
  const s = (list.records as Array<Record<string, unknown>>).find((r) => Number(r['id']) === id);
  if (!s) throw new ToolRefused('That AI strategy was not found. Use list_automations.');
  const owned = await autopilotRepository.listOwnMasterIds(ctx.dbName, ctx.marketplaceId).catch(() => new Set<number>());
  if (owned.has(id)) throw new ToolRefused('Autopilot runs this strategy. Change Autopilot instead (pause it, or its settings on the Autopilot page).');
  return s;
}

/** Target ACoS, break-even and bid limits for a preset, checked. Pure, for the tests. */
export function presetParams(a: Record<string, unknown>, needsBreakEven: boolean): { target_acos: number; break_even?: number; bid_floor?: number; bid_ceiling?: number } {
  const t = Number(a['target_acos']);
  if (!(t > 0 && t <= 200)) throw new ToolRefused('Target ACoS must be a percent between 1 and 200.');
  const out: { target_acos: number; break_even?: number; bid_floor?: number; bid_ceiling?: number } = { target_acos: r2(t) };
  const be = a['break_even_acos'] ?? a['break_even'];
  if (needsBreakEven) {
    if (!(Number(be) > 0)) throw new ToolRefused('This preset needs the break-even ACoS (the ACoS at which a sale makes no profit). Ask the admin for it.');
    out.break_even = r2(Number(be));
  }
  if (a['bid_floor'] != null && Number(a['bid_floor']) > 0) out.bid_floor = r2(Number(a['bid_floor']));
  if (a['bid_ceiling'] != null && Number(a['bid_ceiling']) > 0) out.bid_ceiling = r2(Number(a['bid_ceiling']));
  if (out.bid_floor != null && out.bid_ceiling != null && out.bid_floor >= out.bid_ceiling) throw new ToolRefused('The bid floor must be below the bid ceiling.');
  return out;
}

/** How a finished change went, from the app's own mutation summary, in one line. */
export function outcomeLine(result: unknown): { ok: boolean; text: string; uncertain?: boolean } {
  const r = (result ?? {}) as { affected_count?: number; failed_count?: number; actions?: Array<{ status?: string; error?: string | null }>; message?: unknown };
  if (r.affected_count == null && r.failed_count == null && !r.actions?.length) {
    return { ok: true, text: typeof r.message === 'string' && r.message ? noEmDash(r.message) ?? 'Done.' : 'Done.' };
  }
  const failed = Number(r.failed_count ?? (r.actions ?? []).filter((x) => x.status === 'failed').length);
  const done = Number(r.affected_count ?? (r.actions ?? []).filter((x) => x.status !== 'failed').length);
  const firstErr = (r.actions ?? []).find((x) => x.status === 'failed')?.error;
  // Amazon gave no clear answer (a 5xx or none at all): the change may have been made.
  // Never reported as done or as refused, and never sent again on its own.
  const unknown = (r.actions ?? []).filter((x) => x.status === 'failed' && String(x.error ?? '').startsWith(UNKNOWN_OUTCOME_PREFIX)).length;
  if (unknown) {
    return { ok: false, uncertain: true, text: `Amazon gave no clear answer for ${unknown} change(s), so they may or may not have been made${done ? ` (${done} other(s) accepted)` : ''}. Check them on Amazon, or ask me to look them up, before trying again.` };
  }
  if (failed && !done) return { ok: false, text: `Amazon did not accept it${firstErr ? `: ${firstErr}` : '.'}` };
  if (failed) return { ok: true, text: `${done} done, ${failed} not accepted by Amazon${firstErr ? ` (${firstErr})` : ''}.` };
  // "Accepted": Amazon said yes. Whether the value now shows is checked separately (verifyOnAmazon).
  return { ok: true, text: `Done. Amazon accepted ${done} change(s).` };
}

// ─── checking a change on Amazon after it ran ────────────────────────────────

/** Changes B Mate reads back from Amazon before it says they are done. */
export const VERIFIED_TOOLS = new Set(['change_keyword_bids', 'pause_or_enable_keywords', 'change_campaign']);

/** What a keyword, target or campaign should show now. */
export interface ExpectedValue { id: string; bid?: number; state?: string; budget?: number }

/**
 * Which changes Amazon now shows. A bid matches to the cent; a state matches ignoring case.
 * Pure, for the tests.
 */
export function compareWithAmazon(
  expected: ExpectedValue[],
  live: Map<string, { bid?: number | null; state: string; budget?: number | null }>,
): { matched: string[]; differ: Array<{ id: string; want: string; got: string }>; unread: string[] } {
  const out = { matched: [] as string[], differ: [] as Array<{ id: string; want: string; got: string }>, unread: [] as string[] };
  for (const e of expected) {
    const l = live.get(e.id);
    if (!l) { out.unread.push(e.id); continue; }
    if (e.budget != null) {
      // A budget Amazon did not return is unknown, not wrong.
      if (l.budget == null) out.unread.push(e.id);
      else if (Math.abs(l.budget - e.budget) < 0.005) out.matched.push(e.id);
      else out.differ.push({ id: e.id, want: e.budget.toFixed(2), got: l.budget.toFixed(2) });
    } else if (e.bid != null) {
      if (l.bid != null && Math.abs(l.bid - e.bid) < 0.005) out.matched.push(e.id);
      else out.differ.push({ id: e.id, want: e.bid.toFixed(2), got: l.bid == null ? 'no bid' : l.bid.toFixed(2) });
    } else if (e.state) {
      if (l.state.toUpperCase() === e.state.toUpperCase()) out.matched.push(e.id);
      else out.differ.push({ id: e.id, want: e.state.toLowerCase(), got: l.state.toLowerCase() });
    }
  }
  return out;
}

/** The expected values of a finished keyword change: only what Amazon accepted, as it was sent. Pure, for the tests. */
export function expectedAfter(tool: string, args: Record<string, unknown>, result: unknown): ExpectedValue[] {
  const ups = ((args['updates'] as Array<Record<string, unknown>>) ?? []);
  const actions = ((result as { actions?: Array<{ entity_id?: unknown; status?: string; new_value?: unknown }> })?.actions ?? []);
  const sent = new Map(actions.filter((a) => a.status !== 'failed' && a.entity_id != null).map((a) => [String(a.entity_id), a]));
  const refused = new Set(actions.filter((a) => a.status === 'failed').map((a) => String(a.entity_id)));
  if (tool === 'change_campaign') {
    // One expected value per field changed: a budget and an on/off are checked separately.
    return ((args['campaigns'] as Array<Record<string, unknown>>) ?? [])
      .filter((c) => !refused.has(String(c['campaign_id'])))
      .flatMap((c) => {
        const id = String(c['campaign_id']);
        const out: ExpectedValue[] = [];
        if (c['budget'] != null && Number.isFinite(Number(c['budget']))) out.push({ id, budget: Number(c['budget']) });
        if (c['state']) out.push({ id, state: String(c['state']) });
        return out;
      });
  }
  return ups
    .filter((u) => !refused.has(String(u['keyword_id'])))
    .map((u) => {
      const id = String(u['keyword_id']);
      if (tool === 'pause_or_enable_keywords') return { id, state: String(u['state']) };
      // new_value is what was really sent (a bid held at the account max, for example).
      const nv = Number(sent.get(id)?.new_value);
      return { id, bid: Number.isFinite(nv) && nv > 0 ? nv : Number(u['bid']) };
    });
}

/** Amazon can take a few seconds to show a change it has accepted. */
const READ_BACK_WAIT_MS = 4000;

/**
 * Reads a finished keyword change back from Amazon and says what it saw, in one line. Ran
 * after Vitalura (28 Oct): B Mate said "6 changes applied" from Amazon's yes alone, and the
 * seller could not tell from the console which had landed. Values that do not show yet are
 * read once more after a short wait. Never throws: on a failed read it says so.
 */
export type Verdict = 'verified' | 'not_shown' | 'unread' | 'nothing';

export async function verifyOnAmazon(ctx: ToolContext, tool: string, args: Record<string, unknown>, result: unknown): Promise<{ text: string; allShown: boolean; verdict: Verdict }> {
  const expected = expectedAfter(tool, args, result);
  if (!expected.length) return { text: '', allShown: true, verdict: 'nothing' };
  if (tool === 'change_campaign') return verifyCampaigns(ctx, expected);
  const ups = ((args['updates'] as Array<Record<string, unknown>>) ?? []);
  const typeOf = new Map(ups.map((u) => {
    return [String(u['keyword_id']), adTypeFromUpper(String(u['campaign_type'] ?? '').toUpperCase())];
  }));
  const read = async (ids: string[]) => liveTargetsByIds(ctx.dbName, ctx.marketplaceId, ids.map((id) => ({ id, adType: typeOf.get(id) ?? 'SP' })))
    .catch(() => new Map<string, LiveTarget>());

  let live = await read(expected.map((e) => e.id));
  let cmp = compareWithAmazon(expected, live);
  if (cmp.differ.length || cmp.unread.length) {
    await new Promise((r) => setTimeout(r, READ_BACK_WAIT_MS));
    const again = await read([...cmp.differ.map((d) => d.id), ...cmp.unread]);
    live = new Map([...live, ...again]);
    cmp = compareWithAmazon(expected, live);
  }

  const meta = await targetMeta(ctx, expected.map((e) => e.id)).catch(() => new Map<string, RowDataPacket>());
  const name = (id: string) => cardLabel(meta.get(id), id);
  const what = tool === 'pause_or_enable_keywords' ? 'state' : 'bid';
  const n = expected.length;
  if (cmp.matched.length === n) return { text: `Checked on Amazon: all ${n} now show the new ${what}.`, allShown: true, verdict: 'verified' };
  const parts = [`Checked on Amazon: ${cmp.matched.length} of ${n} show the new ${what}.`];
  if (cmp.differ.length) {
    const money = (v: string) => (/^\d/.test(v) ? `${currencySymbolFor(ctx.marketplaceId)}${v}` : v);
    parts.push(`Not showing yet: ${cmp.differ.slice(0, 5).map((d) => `${name(d.id)} (Amazon shows ${money(d.got)}, expected ${money(d.want)})`).join('; ')}${cmp.differ.length > 5 ? ` and ${cmp.differ.length - 5} more` : ''}. Check again in a few minutes.`);
  }
  if (cmp.unread.length) parts.push(`${cmp.unread.length} could not be read back from Amazon just now.`);
  return { text: parts.join(' '), allShown: false, verdict: cmp.differ.length ? 'not_shown' : 'unread' };
}

/** The campaign part of verifyOnAmazon: budget and on/off, read back the same way. */
async function verifyCampaigns(ctx: ToolContext, expected: ExpectedValue[]): Promise<{ text: string; allShown: boolean; verdict: Verdict }> {
  const meta = await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId }).catch(() => [] as RowDataPacket[]);
  const byId = new Map(meta.map((m) => [String(m['campaign_id']), m]));
  const typeOf = (id: string): LiveAdType => adTypeFromUpper(String(byId.get(id)?.['ad_type'] ?? '').toUpperCase());
  // Sponsored TV is not read back: there is no reliable read of its budget here.
  const ids = [...new Set(expected.map((e) => e.id))].filter((id) => !String(byId.get(id)?.['ad_type'] ?? '').toUpperCase().includes('TV'));
  const read = async (want: string[]) => liveCampaignsByIds(ctx.dbName, ctx.marketplaceId, want.map((id) => ({ id, adType: typeOf(id) })))
    .catch(() => new Map<string, LiveCampaign>());
  let live = await read(ids);
  let cmp = compareWithAmazon(expected, live);
  if (cmp.differ.length || cmp.unread.length) {
    await new Promise((r) => setTimeout(r, READ_BACK_WAIT_MS));
    const again = [...new Set([...cmp.differ.map((d) => d.id), ...cmp.unread])].filter((id) => ids.includes(id));
    live = new Map([...live, ...(await read(again))]);
    cmp = compareWithAmazon(expected, live);
  }
  const name = (id: string) => `"${String(byId.get(id)?.['campaign_name'] ?? id)}"`;
  const n = expected.length;
  if (cmp.matched.length === n) return { text: `Checked on Amazon: the campaign now shows ${n === 1 ? 'the change' : `all ${n} changes`}.`, allShown: true, verdict: 'verified' };
  const parts = [`Checked on Amazon: ${cmp.matched.length} of ${n} change(s) show.`];
  if (cmp.differ.length) {
    const money = (v: string) => (/^\d/.test(v) ? `${currencySymbolFor(ctx.marketplaceId)}${v}` : v);
    parts.push(`Not showing yet: ${cmp.differ.slice(0, 5).map((d) => `${name(d.id)} (Amazon shows ${money(d.got)}, expected ${money(d.want)})`).join('; ')}. Check again in a few minutes.`);
  }
  if (cmp.unread.length) parts.push(`${cmp.unread.length} could not be read back from Amazon just now.`);
  return { text: parts.join(' '), allShown: false, verdict: cmp.differ.length ? 'not_shown' : 'unread' };
}


// ─── Autopilot ───────────────────────────────────────────────────────────────

/** The same labels the Autopilot page uses. */
export const AUTOPILOT_MODE_LABEL: Record<AutopilotSettings['mode'], string> = { off: 'Off', suggest: 'Ask me first', auto: 'Do it for me' };

/** The settings a seller would recognise, for the model. Pure, for the tests. */
export function autopilotSettingsView(s: AutopilotSettings): Record<string, unknown> {
  return {
    mode: s.mode, mode_label: AUTOPILOT_MODE_LABEL[s.mode], paused: s.paused_at != null,
    target_acos: s.target_acos, break_even_acos: s.break_even_acos, bid_floor: s.bid_floor, bid_ceiling: s.bid_ceiling,
    monthly_budget_cap: s.monthly_budget_cap,
    products: s.included_asins.length ? s.included_asins : 'all products',
    harvesting_enabled: s.harvesting_enabled, negation_enabled: s.negation_enabled, dayparting_enabled: s.dayparting_enabled,
  };
}

/**
 * Why an action may not run on a plan in this state, or null. The service does not check:
 * discarding an APPLIED plan would delete strategies that are running. Pure, for the tests.
 */
export function planActionRefusal(action: string, status: string): string | null {
  if (action === 'approve_plan' || action === 'discard_plan') {
    return status === 'staged' ? null : `That plan is ${status}, not waiting for approval.`;
  }
  if (action === 'revert_plan') return status === 'applied' ? null : `That plan is ${status}; only an applied plan can be stopped.`;
  return null;
}

/**
 * Checks an autopilot_settings request against the current settings and turns it into the
 * saveSettings input plus one card line per change. Pure, for the tests.
 */
export function autopilotSettingsChange(
  existing: AutopilotSettings | null,
  a: Record<string, unknown>,
  m: { minBid: number | null; symbol: string },
): { input: Partial<AutopilotSettings>; lines: string[]; mode: AutopilotSettings['mode'] } {
  const input: Partial<AutopilotSettings> = {};
  const lines: string[] = [];
  const cur = existing?.mode ?? 'off';
  const money = (n: number): string => `${m.symbol}${n.toFixed(2)}`;
  const num = (k: string): number | undefined => {
    if (a[k] == null) return undefined;
    const n = Number(a[k]);
    if (!Number.isFinite(n)) throw new ToolRefused(`${k.replace(/_/g, ' ')} must be a number.`);
    return n;
  };

  const mode = a['mode'] != null ? String(a['mode']) as AutopilotSettings['mode'] : cur;
  if (!['off', 'suggest', 'auto'].includes(mode)) throw new ToolRefused('Mode must be off, suggest ("Ask me first") or auto ("Do it for me").');
  if (mode !== cur) {
    input.mode = mode;
    lines.push(cur === 'off'
      ? `Switch Autopilot ON, mode "${AUTOPILOT_MODE_LABEL[mode]}"${mode === 'auto' ? ' (it changes bids on Amazon by itself)' : ' (plans wait for approval)'}`
      : mode === 'off'
        ? 'Switch Autopilot OFF (its strategies and schedules stop)'
        : `Mode: "${AUTOPILOT_MODE_LABEL[cur]}" to "${AUTOPILOT_MODE_LABEL[mode]}"`);
  }

  const target = num('target_acos');
  if (target !== undefined) {
    if (!(target > 0 && target <= 1000)) throw new ToolRefused('Target ACoS is a percentage above 0, e.g. 30 for 30%.');
    if (target !== existing?.target_acos) { input.target_acos = target; lines.push(`Target ACoS: ${existing?.target_acos ?? 'not set'}${existing?.target_acos != null ? '%' : ''} to ${target}%`); }
  }
  if (mode !== 'off' && (input.target_acos ?? existing?.target_acos) == null) {
    throw new ToolRefused('Autopilot needs a target ACoS before it can run. Ask the admin for one.');
  }
  const be = num('break_even_acos');
  if (be !== undefined) {
    if (!(be > 0)) throw new ToolRefused('Break-even ACoS must be a percentage above 0.');
    input.break_even_acos = be; lines.push(`Break-even ACoS: ${be}%`);
  }

  const floor = num('bid_floor');
  const ceiling = num('bid_ceiling');
  if (floor !== undefined && !(floor > 0)) throw new ToolRefused('Bid floor must be above 0.');
  if (floor !== undefined && m.minBid != null && floor < m.minBid) throw new ToolRefused(`Bid floor must be at least ${money(m.minBid)} on this marketplace.`);
  if (ceiling !== undefined && !(ceiling > 0)) throw new ToolRefused('Bid ceiling must be above 0.');
  const f = floor ?? existing?.bid_floor ?? null;
  const c = ceiling ?? existing?.bid_ceiling ?? null;
  if (f != null && c != null && (floor !== undefined || ceiling !== undefined) && c <= f) throw new ToolRefused('Bid ceiling must be above the bid floor.');
  if (floor !== undefined) { input.bid_floor = floor; lines.push(`Lowest bid: ${money(floor)}`); }
  if (ceiling !== undefined) { input.bid_ceiling = ceiling; lines.push(`Highest bid: ${money(ceiling)}`); }
  if (mode !== 'off' && cur === 'off' && f == null && c == null) lines.push('Bid limits: set by the AI (marketplace minimum to 3x the average cost per click)');

  const cap = num('monthly_budget_cap');
  if (cap !== undefined) {
    if (cap < 0) throw new ToolRefused('The monthly budget cannot be negative.');
    input.monthly_budget_cap = cap === 0 ? null : cap;
    lines.push(cap === 0 ? 'Remove the monthly budget cap' : `Monthly budget cap: ${money(cap)}`);
  }

  if (a['all_products'] === true) {
    input.included_asins = [];
    lines.push('Products: all products');
  } else if (Array.isArray(a['included_asins'])) {
    const asins = normalizeAsins(a['included_asins']);
    if (!asins.length) throw new ToolRefused('Those do not look like ASINs (10 letters and numbers, like B0C1234567).');
    input.included_asins = asins;
    lines.push(`Products: ${asins.length} chosen (${asins.slice(0, 5).join(', ')}${asins.length > 5 ? ', ...' : ''})`);
  }

  for (const [k, label] of [['harvesting_enabled', 'Add search terms that sell as keywords'], ['negation_enabled', 'Block search terms that spend with no sale'], ['dayparting_enabled', 'Change bids by hour of the day']] as const) {
    if (typeof a[k] === 'boolean' && a[k] !== existing?.[k]) { input[k] = a[k] as boolean; lines.push(`${label}: ${a[k] ? 'on' : 'off'}`); }
  }

  if (!lines.length) throw new ToolRefused('Nothing would change: Autopilot already has these settings.');
  return { input, lines: [`Autopilot settings:`, ...lines.map((l) => `- ${l}`)], mode };
}

/** A plan as the admin would read it: each campaign's strategy and why. Pure, for the tests. */
export function planView(plan: AutopilotPlanRow, names: Map<string, string>): Record<string, unknown> {
  const parse = <T>(raw: string | null): T | null => { try { return raw ? JSON.parse(raw) as T : null; } catch { return null; } };
  const p = parse<{ summary?: string; assignments?: Array<{ campaignId: string; presetKey: string; reason?: string; confidence?: string }>; harvesting?: Record<string, unknown>; negation?: Record<string, unknown>; notes?: string[] }>(plan.validated_plan);
  const rejections = parse<Array<{ code: string; campaignId?: string; detail: string }>>(plan.rejections) ?? [];
  const assignments = p?.assignments ?? [];
  return {
    found: true, plan_id: plan.id, status: plan.status,
    waiting_for_approval: plan.status === 'staged',
    summary: p?.summary ? noEmDash(p.summary) : null,
    created_at: plan.created_at, applied_at: plan.applied_at,
    campaigns: assignments.slice(0, 25).map((x) => ({
      campaign_id: x.campaignId, campaign: names.get(String(x.campaignId)) ?? x.campaignId,
      strategy: noEmDash(getPresetByKey(x.presetKey)?.name ?? x.presetKey), why: x.reason ? noEmDash(x.reason) : null, confidence: x.confidence ?? null,
    })),
    campaign_count: assignments.length,
    harvesting: p?.harvesting ?? null, negation: p?.negation ?? null,
    notes: (p?.notes ?? []).map((n) => noEmDash(String(n))).slice(0, 10),
    left_out: rejections.filter((r) => r.code !== 'VALUE_CLAMPED').slice(0, 10).map((r) => ({
      campaign: r.campaignId ? names.get(String(r.campaignId)) ?? r.campaignId : null, why: noEmDash(r.detail),
    })),
    error: plan.error,
  };
}
