import { bidSyncQueue, campaignSyncQueue, keywordHarvestingQueue, negativeSyncQueue, orderSyncQueue, ruleEvaluationQueue, targetingSyncQueue } from '../lib/queue.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { targetingReportRepository } from '../repositories/targeting-report.repository.js';
import type { ProductAdStateEntry, DailyAdRows } from '../repositories/advertising.repository.js';
import { TtlCache } from '../utils/memory-cache.util.js';
import { currentAttributionWindow } from '../utils/attribution-window.util.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import {
  autoDefaultBid, autoGroupChoices, autoGroupUpdates, groupKeywordRecommendations, parseAsinList, sdAudienceItems, sdCostType, sdDefaultBid, sdStrategy, toSdAdGroup, toSdCampaign, toSdProductAd, toSdTargets, toStAdGroup, toStCampaign, toStTargets,
} from '../utils/campaign-create.util.js';
import { probeMp4File } from '../utils/mp4-probe.util.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { productLaunchRepository } from '../repositories/product-launch.repository.js';
import { capBid } from '../utils/max-bid.util.js';
import { blocksStockRule, isOwnStockRule, sameScopeRules, stockBidBandsProblem, stockClashMessage, stockProductClash, stockRuleSub, stockScopeLists, summarizeStockRule, type StockProducts } from '../utils/stock-rule.util.js';
import { stockBidCapRepository } from '../repositories/stock-bid-cap.repository.js';
import { loadStockByAsin, stockDataWarning } from '../repositories/inventory.repository.js';
import { stockRuleProducts } from '../repositories/stock-rule-products.repository.js';
import { getTenantPool as getTenantPoolFor } from '../lib/tenant-db.js';
import { maxBidResolver } from '../repositories/max-bid.repository.js';
import { unadvertisedProductsService } from './unadvertised-products.service.js';
import { amazonFileName, checkStvVideo } from '../utils/stv-video.util.js';
import { asinFromSearchTerm, ASIN_SAME_AS } from '../repositories/product-target-entity.repository.js';
import { buildPagination, buildPaginationMeta, paginateInMemory } from '../utils/pagination.util.js';
import { normalizeDateRange, getDefaultDateRange } from '../utils/date-range.util.js';
import { applyMetricFiltersInMemory, parseMetricFilters } from '../utils/advertising-filter.util.js';
import {
  calcAcos, calcRoas, calcRoasPer, calcCpc, calcCtr,
  calcCpm, calcSpm, calcSpc, calcCvr, sumColumn,
  ZERO_CAMPAIGN_METRICS,
} from '../utils/metrics.util.js';
import { buildMatchTypeBlock, mergeGraphDataByDate } from '../utils/analytics-grouping.util.js';
import { storeSalesStatus } from '../utils/store-sales-status.util.js';
import { buildPerformanceMetrics, kpiDelta } from '../utils/dashboard-metrics.util.js';
import { computeChangePercentage } from '../utils/time-series.util.js';
import { rowsToCsv } from '../utils/export.util.js';
import { getMarketplaceById, currencySymbolFor } from '../utils/marketplace.data.js';
import { sdBidControlRepository } from '../repositories/sd-bid-control.repository.js';
import { flagFromRefusals } from './sd-bid-control.service.js';
import { amazonSetsBidMessage } from '../utils/sd-bid-control.util.js';
import type { RowDataPacket } from 'mysql2/promise';
import { evaluateAllConditions } from '../utils/condition-evaluator.util.js';
import { classifyCampaignHealth } from '../utils/kpi-threshold.util.js';
import { generateRecommendations, prioritizeRecommendations } from '../utils/recommendation.util.js';
import {
  validateCreateCampaign, validateCampaignMutation, validateBulkCampaignMutation,
  validateKeywordMutation, validateNegativeKeywordMutation, validateBidUpdate,
  validateProductTargeting,
} from '../utils/mutation-validation.util.js';
import {
  createAuditEvent, initMutationHistory, finalizeMutationHistory, formatMutationSummary,
} from '../utils/execution-audit.util.js';
import { normalizeSchedule, serializeSchedule, isCurrentlyActive, getCurrentMultiplier } from '../utils/dayparting.util.js';
import { normalizeSuggestedBid } from '../utils/bid-adjustment.util.js';
import {
  buildSbAdPayload, mapAmazonSbAd, normalizeAdFormat, normalizeLandingPageType,
  parseJsonColumn, summarizeSbAds, toStringList,
} from '../utils/sb-creative.util.js';
import { logger } from '../utils/logger.js';
import { nextRuleRunAt, parseRunSummary } from '../utils/rule-run-summary.util.js';
import { campaignReportRuleMinute } from '../utils/jitter.util.js';
import { lifecycleActivationService } from './lifecycle-activation.service.js';
import type {
  CampaignListQuery, AllCampaignsQuery, PortfolioListQuery,
  AdGroupListQuery, AmazonPortfolio,
  DashboardQuery, DashboardCardData, PerformanceMetricsData, DailyTrendPoint,
  ActiveCampaignType, TargetingDataItem,
  CampaignsAnalyticsQuery, CampaignsListQuery,
  MasterRuleInput, SubRuleInput, RuleListQuery, RuleLogsQuery, ActionLogsQuery,
  RecommendationAlertQuery, CampaignHealthQuery, KpiEvaluationQuery,
  KpiSnapshot,
  CreateCampaignRequest, UpdateCampaignRequest, BulkCampaignUpdateRequest,
  UpdateAdGroupRequest, CampaignPlacementQuery, UpdatePlacementRequest,
  CreateKeywordsRequest, CreateNegativeKeywordsRequest, KeywordBidUpdateRequest,
  KeywordStateUpdateRequest, KeywordTargetingQuery, SearchTermQuery,
  CreateProductTargetsRequest, CreateCategoryTargetsRequest, ProductTargetingQuery,
  NegativeTargetingQuery, DeleteNegativeTargetingRequest,
  NegativeDeleteOutcome, NegativeDeleteTarget, NegativeResourceKey,
  PortfolioCampaignsQuery, BidSuggestionsQuery, ProductAnalyticsQuery, ProductAdStateUpdateRequest,
  ProductAdSkuStateUpdateRequest,
  DaypartingQuery, MutationResult,
  KeywordTargetingSuggestionsRequest, ProductTargetingSuggestionsRequest,
  CategoryTargetingSuggestionsRequest, BrandListRequest, AdGroupListRequest,
  CheckProductByAsinRequest, NegativeTargetingBrandRequest, ProductTargetingByAsinRequest,
  TargetingCategoriesRequest, UpdateCampaignFilterRequest,
  CreatePortfolioRequest, UpdatePortfolioRequest,
  ProductReportQuery, DaypartingKeywordQuery, DaypartingActionLogsQuery,
  TargetingKeywordListQuery, TargetingSearchTermQuery, TargetingProductSearchTermQuery, TargetingProductAudienceQuery,
  BudgetRecommendedEventsRequest,
  AdApiUpdateResponse,
  CampaignUpdatePayload,
  ExecutionMode,
  SbAdRecord, SbCreativeInput, SbCreativeQuery, UpdateSbCreativeRequest,
} from '../types/advertising.types.js';
import { changeEventService, acceptedIds, adTypeOf as changeAdTypeOf, type ChangeEventInput, type ChangeSource } from './change-event.service.js';
import { changeEventRepository } from '../repositories/change-event.repository.js';
import { lwaRefresh } from '../utils/lwa-refresh.util.js';
import { spApiHostFor } from '../lib/sp-api.client.js';
import { round2 as r2 } from '../utils/number.util.js';
import { requireTenantDbName } from '../repositories/tenant-lookup.repository.js';
import { BID_SETTING_ACTIONS } from '../utils/bid-lever.util.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { negativeKey, negativeOriginRepository } from '../repositories/negative-origin.repository.js';
import { originOf, type NegativeOrigin } from '../utils/negative-origin.util.js';

import { normalizePortfolioPolicy, portfolioBudgetBody, portfolioYmd } from '../utils/portfolio-budget.util.js';

/** The columns of campaign_portfolios that hold a cap, from the budget object sent to Amazon. */
function storedBudget(budget: Record<string, unknown> | undefined, currency?: string): {
  amount?: number; start_date?: string; end_date?: string; currency_code?: string; policy?: string;
} {
  if (!budget) return { currency_code: currency };
  const noCap = budget['policy'] === 'NO_CAP';
  return {
    amount: noCap ? 0 : Number(budget['amount']),
    start_date: portfolioYmd(budget['startDate']),
    end_date: portfolioYmd(budget['endDate']),
    currency_code: (budget['currencyCode'] as string | undefined) ?? currency,
    policy: budget['policy'] as string | undefined,
  };
}

async function requireDb(userId: string): Promise<{ dbName: string }> {
  return { dbName: await requireTenantDbName(userId) };
}

/**
 * Manage negatives: who added each negative on this page, and what made a rule block it
 * (utils/negative-origin.util.ts). Reads only this page's rows; any failed read leaves the
 * row as "no record" instead of failing the list.
 */
async function withNegativeOrigins(
  dbName: string,
  marketplaceId: string,
  rows: RowDataPacket[],
  owned: Set<number>,
): Promise<Array<RowDataPacket & { added_by: NegativeOrigin }>> {
  const entityType = (r: RowDataPacket): string => (r['entity'] === 'keyword' ? 'negative_keyword' : 'negative_target');
  const events = await negativeOriginRepository.createdEvents(
    dbName, marketplaceId,
    rows.filter((r) => r['amazon_id']).map((r) => ({ entity_type: entityType(r), entity_id: String(r['amazon_id']) })),
  ).catch(() => new Map());
  const list = [...events.values()];
  const automated = list.filter((e) => e.source === 'rule' || e.source === 'harvest');
  const [logs, movedTo, ruleNames] = await Promise.all([
    negativeOriginRepository.negateLogs(dbName, marketplaceId, automated).catch(() => []),
    negativeOriginRepository.movedTo(dbName, automated.map((e) => e.id)).catch(() => new Map()),
    changeEventRepository.ruleNames(dbName, list.filter((e) => !e.source_name && e.source_id).map((e) => Number(e.source_id))),
  ]);
  return rows.map((r) => Object.assign(r, {
    added_by: originOf(
      { entity: String(r['entity']), value: r['value'] == null ? null : String(r['value']) },
      r['amazon_id'] ? events.get(negativeKey(entityType(r), String(r['amazon_id']))) : undefined,
      { owned, ruleNames, logs, movedTo },
    ),
  }));
}


// ── Per-product ad state ─────────────────────────────────────────────────────
//
// The advertised-product report carries no per-ad state — only the campaign's. So the
// state shown per row comes from advertising_product_ads, which these helpers keep in
// step with Amazon: unseen ads are fetched on first view, known ones are revalidated
// in the background once stale, and a toggle writes through immediately.
//
// Every failure path here is a warning and a null state. This runs inside the product
// list; an Amazon outage must cost the user their state column, never their page.

/** How long a locally cached product-ad state is trusted before Amazon is re-checked. */
const PRODUCT_AD_STATE_TTL_SECONDS = 12 * 60 * 60;

type ProductAdIdentity = Pick<ProductAdStateEntry, 'campaign_id' | 'ad_group_id' | 'asin' | 'sku'>;

/**
 * Reads the live state of `adIds` from Amazon and persists it.
 *
 * `existing` says which write the caller needs — rows it already saw take an UPDATE,
 * rows it knows are absent take one bulk INSERT. Splitting it that way avoids an
 * exists-check per ad id, and the caller always knows the answer already.
 */
async function syncProductAdStates(
  dbName: string,
  marketplaceId: string,
  profileId: string | undefined,
  adIds: string[],
  identityByAdId: Map<string, ProductAdIdentity>,
  existing: boolean,
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (!adIds.length) return out;

  try {
    const client = new AmazonAdvertisingClient(dbName, marketplaceId, profileId);
    const live = await client.listSpProductAds({ adIds });
    const liveById = new Map(live.map(a => [a.adId, a.state || null]));

    const entries: ProductAdStateEntry[] = adIds.map(id => ({
      ...(identityByAdId.get(id) ?? {}),
      marketplace_id: marketplaceId,
      product_ad_id:  id,
      // An id Amazon did not return is archived, or deleted outside Bid-Bison. Recorded
      // as unknown so the next page load stops asking, and revalidated when it goes stale.
      state: liveById.get(id) ?? null,
    }));
    for (const e of entries) out.set(e.product_ad_id, e.state);

    if (existing) {
      for (const e of entries) await advertisingRepository.updateProductAdState(dbName, e);
    } else {
      await advertisingRepository.insertProductAdStates(dbName, entries);
    }
  } catch (err) {
    logger.warn(`productAdState: sync failed for ${dbName}/${marketplaceId} - ${(err as Error).message}`);
  }
  return out;
}

/**
 * Adds `product_ads_state` to each product-ads row.
 *
 * Ads with no local row are fetched from Amazon before returning — one call for the
 * whole page — so the column is populated on first view rather than after a refresh.
 * Ads whose cached state has gone stale render from cache and revalidate in the
 * background: a state that is twelve hours old is still worth far more than a spinner.
 */
async function attachProductAdStates(
  dbName: string,
  marketplaceId: string,
  profileId: string | undefined,
  rows: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  if (!rows.length) return rows;

  const identityByAdId = new Map<string, ProductAdIdentity>();
  for (const r of rows) {
    const id = String(r['ad_id'] ?? '').trim();
    // Rows for non-advertised products carry no ad id — there is nothing to toggle.
    if (!id || identityByAdId.has(id)) continue;
    identityByAdId.set(id, {
      campaign_id: (r['campaign_id'] as string) ?? null,
      ad_group_id: (r['ad_group_id'] as string) ?? null,
      asin:        (r['asin'] as string) ?? null,
      sku:         (r['sku'] as string) ?? null,
    });
  }
  const adIds = [...identityByAdId.keys()];
  // Nothing advertised on this page. The field is still stamped on, so a row's shape
  // does not depend on what else happened to be on the page with it.
  if (!adIds.length) return rows.map(r => ({ ...r, product_ads_state: null }));

  let known = new Map<string, { state: string | null; updated_at: number }>();
  try {
    known = await advertisingRepository.getProductAdStates(dbName, marketplaceId, adIds);
  } catch (err) {
    logger.warn(`productAdState: local read failed for ${dbName} - ${(err as Error).message}`);
  }

  const now = Math.floor(Date.now() / 1000);
  const missing = adIds.filter(id => !known.has(id));
  const stale = adIds.filter(id => {
    const entry = known.get(id);
    return entry !== undefined && now - entry.updated_at > PRODUCT_AD_STATE_TTL_SECONDS;
  });

  if (missing.length) {
    const fetched = await syncProductAdStates(dbName, marketplaceId, profileId, missing, identityByAdId, false);
    for (const [id, state] of fetched) known.set(id, { state, updated_at: now });
  }
  if (stale.length) {
    void syncProductAdStates(dbName, marketplaceId, profileId, stale, identityByAdId, true);
  }

  return rows.map(r => ({
    ...r,
    product_ads_state: known.get(String(r['ad_id'] ?? '').trim())?.state ?? null,
  }));
}

/**
 * Pull a Sponsored Brands creative out of a campaign-creation payload.
 *
 * Accepts two shapes so the API is usable from both a purpose-built client and the
 * existing campaign-creation form:
 *   1. an explicit `creative: { ad_format, headline, brand_name, ... }` object, and
 *   2. the flat fields the SB wizard already keeps in its form state
 *      (`product_store_video`, `landing_page_option`, `advertise_name`, ...).
 *
 * Returns undefined when the payload carries nothing renderable, so the caller can tell
 * "no creative supplied" apart from "an empty one", rather than sending Amazon an ad with
 * no headline and no products.
 */
/**
 * Campaign-goal values the SB wizard collects, mapped to Amazon's enum.
 * Live campaigns report `goal: "PAGE_VISIT"`, which is also the default here.
 */
const SB_GOALS: Record<string, string> = {
  drive_page_visits: 'PAGE_VISIT',
  grow_brand_impression_share: 'BRAND_IMPRESSION_SHARE',
};

/** YYYYMMDD → YYYY-MM-DD. Anything already dashed (or unrecognized) passes through. */
/**
 * One audit event for a batch of child entities created with a campaign (keywords, targets,
 * negatives, SD product ads). These used to fail with only a log line, so a campaign reported
 * success while its targeting was missing.
 */
function countEvent(
  entity: 'keyword' | 'target' | 'product_ad', id: string, action: string, total: number, created: number,
  firstFailure: { details?: unknown; code?: unknown } | undefined, mode: ExecutionMode,
): ReturnType<typeof createAuditEvent> {
  const ev = createAuditEvent(entity, id, action, null, { count: total, created, failed: total - created }, mode);
  if (created < total) {
    ev.status = created === 0 ? 'failed' : 'applied';
    ev.error = `${total - created} of ${total} not added: ${firstFailure ? amazonReason(firstFailure) : 'Amazon refused them'}`;
    logger.warn(`[createCampaign] ${entity} ${action}: ${ev.error}`);
  }
  return ev;
}

/**
 * Amazon's reason for refusing one item, wherever this API put it: SP/SB v3 `details` or
 * nested `errors[].errorValue.<kind>.message`, SD v2 `description`, plain `message`. A bare
 * code ("INVALID_ARGUMENT", "Unknown error") said a field was wrong without saying which.
 */
export function amazonReason(item: unknown): string {
  const e = (item ?? {}) as Record<string, any>;
  const nested = Array.isArray(e['errors']) ? e['errors'][0] : null;
  const fromNested = nested
    ? (nested.message ?? Object.values((nested.errorValue ?? {}) as Record<string, any>).map((v) => v?.message).find(Boolean))
    : null;
  let details: unknown = e['description'] ?? e['message'] ?? fromNested;
  if (!details && typeof e['details'] === 'string') {
    try { details = amazonReason(JSON.parse(e['details'])); } catch { details = e['details']; }
  }
  return String(details ?? e['code'] ?? (Object.keys(e).length ? JSON.stringify(e).slice(0, 400) : 'Unknown error'));
}

/** Amazon's reason from a bulk answer: its first item that was not a SUCCESS, or null. */
function firstRefusal(res: unknown): string | null {
  const bad = Array.isArray(res) ? (res as Array<Record<string, unknown>>).find((r) => String(r?.['code'] ?? '').toUpperCase() !== 'SUCCESS') : null;
  return bad ? amazonReason(bad) : null;
}

/** A request refused because it conflicts with existing data (HTTP 409). */
export class RuleConflictError extends Error {}

/**
 * Refuses a second stock rule that watches exactly the same products as an existing one:
 * both would pause (and resume) the same ads, so they act twice. That Mouse had two identical
 * stock rules, both on. A rule with different products, or narrower ones, is allowed.
 */
async function assertNoSameScopeStockRule(dbName: string, body: Partial<MasterRuleInput>, selfId: number | null): Promise<void> {
  if (body.rule_type !== 'inventory' || !body.marketplace_id || !body.sub_rules?.length) return;
  // Max bid by days of stock (utils/stock-rule.util.ts): every band readable, at least
  // Amazon's minimum bid, none overlapping. Refused rather than saved half-working.
  for (const sub of body.sub_rules as unknown as Record<string, unknown>[]) {
    const fb = sub['filtered_by'];
    const bands = fb && typeof fb === 'object' && !Array.isArray(fb) ? (fb as Record<string, unknown>)['max_bid_bands'] : undefined;
    const problem = bands === undefined ? null : stockBidBandsProblem(bands, getBidLimits(body.marketplace_id).minBid);
    if (problem) throw new Error(problem);
  }
  const scope = summarizeStockRule(body.sub_rules as unknown as Record<string, unknown>[]).scope;
  const existing = await advertisingRepository.listStockRulesWithSubs(dbName, body.marketplace_id).catch(() => []);
  // A pair that was already duplicated before this check existed stays editable (levels, name)
  // as long as the edit does not change its products; only moving INTO a clash is refused.
  const self = selfId != null ? existing.find((r) => r.id === selfId) : undefined;
  if (self && summarizeStockRule(self.subs as Record<string, unknown>[]).scope === scope) return;
  const clash = existing.find((r) => r.id !== selfId && summarizeStockRule(r.subs as Record<string, unknown>[]).scope === scope);
  if (clash) {
    throw new RuleConflictError(
      `The stock rule "${clash.name}" already watches the same products${clash.rule_status === 'ACTIVE' ? '' : ' (it is off)'}. ` +
      'Two rules on the same products pause them twice, so edit that rule instead.',
    );
  }
  // One stock rule per product: not even part of another rule's products (Basecamp, Dec 2026).
  // Checked only for a rule that will be on.
  if (String(body.rule_status ?? self?.rule_status ?? 'ACTIVE') !== 'ACTIVE') return;
  await assertStockProductsFree(dbName, body.marketplace_id, body.sub_rules as unknown as Record<string, unknown>[], {
    selfId, name: body.name ?? self?.name, existing,
    // An edit of a rule that was already on: only products it ADDS to an overlap count.
    before: self && self.rule_status === 'ACTIVE' ? self.subs as Record<string, unknown>[] : undefined,
  });
}

/**
 * Refuses (409) a stock rule that would watch a product another switched-on stock rule
 * watches. Off rules pause nothing and do not count; Autopilot's own stock rule is set from
 * Autopilot's settings and neither blocks nor is blocked (blocksStockRule: a product in both is
 * safe, the stricter rule wins). `before` = the rule's sub-rules as saved, for an edit.
 */
async function assertStockProductsFree(
  dbName: string, marketplaceId: string, subs: Array<Record<string, unknown>>,
  opts: { selfId: number | null; name?: string; before?: Array<Record<string, unknown>>; existing?: Awaited<ReturnType<typeof advertisingRepository.listStockRulesWithSubs>> },
): Promise<void> {
  if (isOwnStockRule({ name: opts.name })) return;
  const existing = opts.existing ?? await advertisingRepository.listStockRulesWithSubs(dbName, marketplaceId).catch(() => []);
  const others = existing.filter((r) => r.id !== opts.selfId && blocksStockRule(r));
  if (!others.length) return;
  const [mine, before, theirs] = await Promise.all([
    stockProductsOf(dbName, marketplaceId, subs),
    opts.before ? stockProductsOf(dbName, marketplaceId, opts.before) : Promise.resolve(undefined),
    Promise.all(others.map(async (r) => ({
      id: r.id, name: r.name, rule_status: r.rule_status,
      products: await stockProductsOf(dbName, marketplaceId, r.subs as Record<string, unknown>[]),
    }))),
  ]);
  const overlap = stockProductClash(mine, theirs, before);
  if (!overlap) return;
  const sub = stockRuleSub(subs);
  const lists = sub ? stockScopeLists(sub) : { campaigns: [], asins: [] };
  throw new RuleConflictError(stockClashMessage(overlap, lists.campaigns.length > 0 && !lists.asins.length));
}

/** The products a stock rule watches (inventory.repository stockRuleProducts). */
function stockProductsOf(dbName: string, marketplaceId: string, subs: Array<Record<string, unknown>>): Promise<StockProducts> {
  return stockRuleProducts(getTenantPoolFor(dbName), marketplaceId, subs);
}

/** The account's 30-day average cost per click (SP), the bid suggested when Amazon gives none. */
/** Each row's launch day and "new" flag (products launched in the last 30 days); rows unchanged on a read error. */
async function withLaunch<T extends Record<string, unknown>>(dbName: string, marketplaceId: string, rows: T[], asinKey: string): Promise<Array<T & { launched_at: string | null; is_new: boolean }>> {
  const asins = rows.map((r) => String(r[asinKey] ?? '')).filter(Boolean);
  const info = asins.length && marketplaceId
    ? await productLaunchRepository.launchInfo(dbName, marketplaceId, asins).catch(() => new Map())
    : new Map();
  return rows.map((r) => {
    const l = info.get(String(r[asinKey] ?? '').toUpperCase());
    return { ...r, launched_at: l?.launched_at ?? null, is_new: l?.is_new ?? false };
  });
}

async function accountAvgCpc(dbName: string, marketplaceId: string): Promise<number> {
  const pool = (await import('../lib/tenant-db.js')).getTenantPool(dbName);
  const [rows] = await pool.query<import('mysql2/promise').RowDataPacket[]>(
    `SELECT SUM(cost) AS cost, SUM(clicks) AS clicks FROM sp_targeting_report
      WHERE marketplace_id = ? AND report_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)`,
    [marketplaceId],
  ).catch(() => [[{}] as import('mysql2/promise').RowDataPacket[]]);
  const r = (rows as import('mysql2/promise').RowDataPacket[])[0] ?? {};
  const cpc = Number(r['clicks']) > 0 ? Number(r['cost']) / Number(r['clicks']) : 0;
  const min = getBidLimits(marketplaceId).minBid ?? 0.02;
  return Math.max(min, Math.round(cpc * 100) / 100 || 0.5);
}

/** SP categories to target for these ASINs (v3), in the shape the SP wizard reads. */
async function categorySuggestions(dbName: string, marketplaceId: string, client: AmazonAdvertisingClient, asins?: string[]) {
  const [raw, bid] = await Promise.all([client.getCategoryTargetingSuggestions({ asins }), accountAvgCpc(dbName, marketplaceId)]);
  const cats = ((raw ?? {}) as { categories?: Array<{ id?: string; name?: string; path?: string; canBeTargeted?: boolean }> }).categories ?? [];
  return cats.filter((c) => c.id && c.canBeTargeted !== false).map((c) => ({
    category_id: String(c.id), category_name: c.name ?? String(c.id), path: c.path ?? null, suggested_bid: bid,
  }));
}

/** The content genres Sponsored TV can target (CONTENT_CATEGORY_SIMILAR_TO), from the ST spec. */
const STV_GENRES = ([
  ['Action or Adventure', '325'], ['Animation or Anime', '641'], ['Biographies', '44'], ['Comedy', '646'], ['Documentary', '332'],
  ['Drama', '647'], ['Factual', '648'], ['Family or Children', '645'], ['Fantasy', '335'], ['History', 'EZWB7V'], ['Holiday', '649'],
  ['Horror', '336'], ['Lifestyle', 'TIFQA5'], ['Music Video', '650'], ['Musical', '156'], ['Mystery', '331'], ['Reality TV', '651'],
  ['Romance', '326'], ['Science Fiction', '652'], ['Soap Opera', '642'], ['Special Interest (Indie or Art House)', '643'],
  ['Talk Show', 'A0AH3G'], ['True Crime', 'KHPC5A'], ['Western', 'KHPC6A'], ['Young Adult', '51'], ['Video Game', '680'],
  ['News', '1020'], ['Sports', '483'],
] as const).map(([name, code]) => ({
  id: `genre-${code}`, item_name: name, description: 'Content genre', kind: 'genre',
  expression_type: 'CONTENT_CATEGORY_SIMILAR_TO', expression_value: `amzn1.iab-content.${code}`,
}));

function toSbDate(value: string): string {
  return /^\d{8}$/.test(value)
    ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`
    : value;
}

function extractSbCreative(src: Record<string, unknown>): SbCreativeInput | undefined {
  const explicit = (src['creative'] ?? {}) as Record<string, unknown>;
  const pick = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = explicit[k] ?? src[k];
      if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
    }
    return undefined;
  };

  const adFormat = normalizeAdFormat(pick('ad_format', 'product_store_video'));
  const headline = pick('headline');
  const brandName = pick('brand_name');
  const logoAssetId = pick('brand_logo_asset_id');
  const adName = pick('ad_name', 'advertise_name');
  const asins = toStringList(explicit['asins'] ?? src['asins']);
  const videoAssetIds = toStringList(explicit['video_asset_ids'] ?? src['video_asset_ids']);

  const landingSrc = (explicit['landing_page'] ?? src['landing_page'] ?? {}) as Record<string, unknown>;
  const pageType = normalizeLandingPageType(
    landingSrc['page_type'] ?? src['landing_page_type'] ?? src['landing_page_option'],
  );
  const url = String(landingSrc['url'] ?? src['landing_page_url'] ?? '').trim() || undefined;
  const landingAsins = toStringList(landingSrc['asins'] ?? src['landing_page_asins']);
  const landingPage = (pageType || url || landingAsins)
    ? { ...(pageType && { page_type: pageType }), ...(url && { url }), ...(landingAsins && { asins: landingAsins }) }
    : undefined;

  // An ad format or a landing page alone is just a leftover default from the wizard's
  // initial state — it does not describe an ad. Require something the shopper would see.
  if (!headline && !brandName && !logoAssetId && !asins && !videoAssetIds) return undefined;

  return {
    ...(adFormat && { ad_format: adFormat }),
    ...(adName && { ad_name: adName }),
    ...(brandName && { brand_name: brandName }),
    ...(headline && { headline }),
    ...(logoAssetId && { brand_logo_asset_id: logoAssetId }),
    ...(asins && { asins }),
    ...(videoAssetIds && { video_asset_ids: videoAssetIds }),
    ...(landingPage && { landing_page: landingPage }),
  };
}

// Upper bound on one delete request. Each id costs a DB lookup and a slot in an Amazon
// batch; a request larger than this is a script, not a person clicking "Delete selected",
// and would hold a request open long enough to look like a hang.
const NEGATIVE_DELETE_MAX = 1000;

const ALL_AD_TYPES = new Set(['SP', 'SB', 'SD', 'ST', 'SBV']);

// ── Dashboard cache ──────────────────────────────────────────────────────────
//
// The Dashboard asks for its panels all at once, and most of them sum the same report rows.
// Report-derived answers are kept 10 minutes per process: the report tables change when the
// daily reports land, never from a seller's action, so a 10-minute-old answer is right
// except just after a report lands. Concurrent requests for one key share one load.
// Not cached: the filters (credentials change on connect), active campaigns (campaign state
// changes on every pause, by rules and hourly by day-parting) and active keywords (opened on
// demand, and the largest answer). A read that fell back to empty rows is never kept.
const DASHBOARD_CACHE_MS = 10 * 60_000;
const dashboardCache = new TtlCache<unknown>({ ttlMs: DASHBOARD_CACHE_MS, maxEntries: 300 });

/** `load()`'s answer, cached under the tenant, the attribution window and every input that shapes it. */
function dashboardCached<T>(name: string, dbName: string, inputs: unknown[], load: () => Promise<T>): Promise<T> {
  const key = `${dbName}|${name}|${currentAttributionWindow()}|${JSON.stringify(inputs)}`;
  return dashboardCache.getOrLoad(key, load) as Promise<T>;
}

/**
 * The daily SP / SB / SD rows of one period, read once for the cards graph, the performance
 * metrics and the daily trend (the three asked for the same rows at the same moment).
 */
function dashboardDailyRows(
  dbName: string, marketplaceId: string, start: string, end: string, profileId?: string,
): Promise<DailyAdRows> {
  return dashboardCached('daily-rows', dbName, [marketplaceId, start, end, profileId ?? null], () =>
    advertisingRepository.getRawMetrics(dbName, marketplaceId, start, end, profileId));
}

function parseAdTypes(advertising_type?: string): Set<string> {
  if (!advertising_type) return ALL_AD_TYPES;
  const types = advertising_type.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
  if (!types.length) return ALL_AD_TYPES;
  return new Set(types);
}

function safeJsonParse<T = unknown>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val !== 'string') return val as T;
  try { return JSON.parse(val) as T; } catch { return fallback; }
}

/**
 * Normalizes a column that may hold either a legacy raw scalar string (rows saved before
 * multi-select support existed) or a JSON-stringified array (rows saved after) into a plain
 * string array. Deliberately NOT `safeJsonParse` — that returns the fallback (silently
 * discarding the value) when `JSON.parse` fails, which is exactly what happens for a legacy
 * scalar like `"NEGATIVE_EXACT"` (not valid JSON on its own). Here, a JSON.parse failure means
 * "this is an old single value" — it gets wrapped, never dropped.
 */
export function toStringArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map(String);
  if (val === null || val === undefined || val === '') return [];
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // not JSON — a legacy scalar value, fall through to wrap it below
    }
    return [val];
  }
  return [String(val)];
}

// `campaign_list` is stored in a 64KB TEXT column (master_rule_data + rule_management).
// Writing past that silently TRUNCATES the JSON, which the rule worker then parses to `{}`
// and — for a rule that was meant to be scoped — would run against the entire marketplace.
// Reject oversized writes with a clear message instead of persisting a value that will be
// truncated. Custom rules are a single master (unlike AI-strategy presets, which chunk into
// multiple strategies), so the user must split into multiple rules.
const MAX_CAMPAIGN_LIST_BYTES = 60_000; // margin under the 65535 column limit
/**
 * One strategy per lever: a switched-on Rule Book BID rule may not set bids on a campaign a
 * switched-on AI strategy runs (409 StrategyConflictError, or the campaigns are taken out of
 * the strategy for `takeOver`). See settleRuleBookBidOverlaps. Imported lazily, like the
 * other rule-preset calls in this file.
 */
async function settleRuleBookBidLever(
  dbName: string,
  rule: { id?: number; name: string; marketplace_id: string; rule_type?: unknown; rule_status?: unknown; rule_mode?: unknown; subs: Array<Record<string, unknown>> },
  takeOver: string[] | undefined,
  onlyCampaignIds?: string[],
): Promise<void> {
  const { settleRuleBookBidOverlaps } = await import('./rule-preset.service.js');
  await settleRuleBookBidOverlaps(dbName, rule, takeOver, onlyCampaignIds);
}

function assertCampaignListSize(map: Record<string, string>): string {
  const json = JSON.stringify(map ?? {});
  // Measure BYTES, not UTF-16 chars — the TEXT column limit is bytes, and multi-byte campaign
  // names (e.g. JP/CN marketplaces) can exceed the byte cap well before the char count does.
  if (Buffer.byteLength(json, 'utf8') > MAX_CAMPAIGN_LIST_BYTES) {
    throw new Error(
      `This rule covers too many campaigns for a single rule ` +
      `(${Object.keys(map ?? {}).length} campaigns, ~${Math.round(json.length / 1024)}KB; limit ~${Math.round(MAX_CAMPAIGN_LIST_BYTES / 1024)}KB). ` +
      `Please split them across multiple rules.`,
    );
  }
  return json;
}

// Validate a custom rule's criteria BEFORE it is stored. A non-numeric/empty threshold reaches
// the engine as NaN (a `!=` condition then matches every entity) or 0 (e.g. `acos >= 0` is
// always true) — both silently mis-fire. Reject at write time so a broken rule can never be
// saved. Empty criteria is allowed (the engine skips such rules). AI-strategy presets don't go
// through here, so their generated criteria are unaffected.
// Custom SB/SD rules carry their ad type in the master `description` as JSON (the convention
// parseStrategyAdType reads). SP rules keep their description untouched.
function buildRuleDescription(body: Partial<MasterRuleInput>): string | undefined {
  const at = body.advertising_type;
  if (at === 'SPONSORED_BRANDS' || at === 'SPONSORED_DISPLAY') {
    return JSON.stringify({ ad_type: at });
  }
  return body.description;
}

// SB/SD custom rules are BID-only this release (SB → keywords, SD → targets). Reject anything
// else at write time so a pause/enable, budget, or wrong-scope SB/SD rule can never be stored
// (which the worker would otherwise skip or misroute).
// Exported so agency-broadcast.service.ts can pre-filter a multi-ad-type broadcast's sub_rules
// down to only the ones valid for each ad type, using the exact same compatibility rule.
export const SBSD_ALLOWED_ACTIONS = new Set([...BID_SETTING_ACTIONS, 'do_nothing']);
function assertAdTypeSupported(body: Partial<MasterRuleInput>): void {
  const at = body.advertising_type;
  if (!at || at === 'SPONSORED_PRODUCTS') return;
  const label = at === 'SPONSORED_BRANDS' ? 'Sponsored Brands' : 'Sponsored Display';
  if (body.rule_type && body.rule_type !== 'bid') {
    throw new Error(`${label} rules currently support bid changes only.`);
  }
  const wantScope = at === 'SPONSORED_BRANDS' ? 'keywords' : 'targets';
  for (const sub of body.sub_rules ?? []) {
    const action = String(sub.bid_change_type ?? '');
    if (!SBSD_ALLOWED_ACTIONS.has(action)) {
      throw new Error(`${label} rules currently support bid changes only (pause/enable and budget are not yet available).`);
    }
    const scope = String(sub.rule_type ?? wantScope);
    if (scope !== wantScope) {
      throw new Error(at === 'SPONSORED_BRANDS'
        ? 'Sponsored Brands rules can target keywords only.'
        : 'Sponsored Display rules can target products/targets only.');
    }
  }
}

const VALID_RULE_OPERATORS = new Set(['>=', '<=', '>', '<', '=', '==', '!=']);
function assertValidCriteria(criteria: unknown, ruleName?: string): void {
  if (!Array.isArray(criteria) || criteria.length === 0) return;
  const where = ruleName ? ` (rule "${ruleName}")` : '';
  for (const c of criteria) {
    const cond = (c ?? {}) as Record<string, unknown>;
    const attr = String(cond['attribute'] ?? '').trim();
    const op   = String(cond['operator'] ?? '').trim();
    const raw  = cond['value'];
    if (!attr) throw new Error(`A rule condition is missing its metric${where}.`);
    if (!VALID_RULE_OPERATORS.has(op)) throw new Error(`A rule condition on "${attr}" has an invalid operator "${op}"${where}.`);
    const num = typeof raw === 'number' ? raw : (raw === '' || raw == null ? NaN : Number(raw));
    if (!Number.isFinite(num)) throw new Error(`The threshold for "${attr}" must be a valid number${where}.`);
  }
}

// Exported so agency-broadcast.service.ts can reconstruct a valid SubRuleInput from stored
// rule_management rows when replaying an agency's existing rules onto a newly added client.
export function parseSubRule(r: Record<string, unknown>) {
  // search_term harvesting stores its match-type filter as `filtered_by.keyword_match_type` —
  // normalize it in place so callers always see an array, whether the row predates multi-select
  // (a legacy scalar string) or was saved after (already an array). Scoped to rule_type ===
  // 'search_term' (the same discriminator keyword-harvesting.worker.ts itself queries by) —
  // a BID rule scoped to specific keywords stores an unrelated single-select
  // `filtered_by.keyword_match_type` too (which keyword match types the rule targets, not
  // which to create); touching that one here would break its single-select prefill.
  const filteredBy = safeJsonParse<Record<string, unknown> | unknown[]>(r['filtered_by'], []);
  if (
    r['rule_type'] === 'search_term' &&
    filteredBy && typeof filteredBy === 'object' && !Array.isArray(filteredBy) && 'keyword_match_type' in filteredBy
  ) {
    filteredBy['keyword_match_type'] = toStringArray(filteredBy['keyword_match_type']);
  }

  return {
    ...r,
    campaign_list:                 safeJsonParse(r['campaign_list'], {}),
    asin_included:                 safeJsonParse(r['asin_included'], []),
    criteria:                      safeJsonParse(r['criteria'], []),
    negative_criteria:             safeJsonParse(r['negative_criteria'], []),
    filtered_by:                   filteredBy,
    frequency:                     safeJsonParse(r['frequency'], []),
    time_periods:                  safeJsonParse(r['time_periods'], []),
    exclude_campaigns:             safeJsonParse(r['exclude_campaigns'], []),
    // search_term harvesting: which negative match type(s) to apply to a wasteful term.
    // toStringArray (not safeJsonParse) so a legacy scalar row is wrapped, never discarded.
    move_to_negative_targeting_type: toStringArray(r['move_to_negative_targeting_type']),
    move_to_negative_targeting_ids: safeJsonParse(r['move_to_negative_targeting_ids'], []),
    budget_date_range:             safeJsonParse(r['budget_date_range'], []),
    budget_recommended_events:     safeJsonParse(r['budget_recommended_events'], []),
    recurrence:                    safeJsonParse(r['recurrence'], []),
    performance_metric:            safeJsonParse(r['performance_metric'], []),
  };
}

function serializeSubRule(
  sub: SubRuleInput,
  masterId: number,
  master: Pick<MasterRuleInput, 'marketplace_id' | 'rule_type' | 'rule_status' | 'marketplace_name'>,
) {
  assertValidCriteria(sub.criteria, sub.rule_name); // reject non-numeric/invalid thresholds before storing
  assertValidCriteria(sub.negative_criteria, sub.rule_name); // same validation for the separate negative criteria
  return {
    master_rule_id:                   masterId,
    rule_name:                        sub.rule_name,
    rule_type:                        sub.rule_type ?? master.rule_type,
    marketplace_id:                   master.marketplace_id,
    marketplace_name:                 master.marketplace_name,
    rule_status:                      master.rule_status ?? 'ACTIVE',
    campaign_list:                    JSON.stringify(sub.campaign_list ?? {}),
    asin_included:                    JSON.stringify(sub.asin_included ?? []),
    criteria:                         JSON.stringify(sub.criteria ?? []),
    negative_criteria:                JSON.stringify(sub.negative_criteria ?? []),
    filtered_by:                      JSON.stringify(sub.filtered_by ?? []),
    bid_change_type:                  sub.bid_change_type,
    bid_value:                        sub.bid_value,
    bid_value_type:                   sub.bid_value_type,
    min_bid:                          sub.min_bid,
    max_bid:                          sub.max_bid,
    max_afford_bid:                   sub.max_afford_bid,
    move_from_negative_targeting:     sub.move_from_negative_targeting,
    // Always written as a JSON array now, regardless of whether the caller sent an array
    // (new multi-select UI) or a bare string (any lingering single-value caller) — keeps every
    // row written from now on in one consistent shape for the worker to read back.
    move_to_negative_targeting_type:  JSON.stringify(toStringArray(sub.move_to_negative_targeting_type)),
    move_to_negative_targeting_ids:   JSON.stringify(sub.move_to_negative_targeting_ids ?? []),
    time_periods:                     JSON.stringify(sub.time_periods ?? []),
    exclude_campaigns:                JSON.stringify(sub.exclude_campaigns ?? []),
    frequency:                        JSON.stringify(sub.frequency ?? []),
    budget_rule_type:                 sub.budget_rule_type,
    budget_date_range:                JSON.stringify(sub.budget_date_range ?? []),
    budget_recommended_events:        JSON.stringify(sub.budget_recommended_events ?? []),
    recurrence:                       JSON.stringify(sub.recurrence ?? []),
    performance_metric:               JSON.stringify(sub.performance_metric ?? []),
    increase_by_percentage:           sub.increase_by_percentage,
    increased_budget_amount:          sub.increased_budget_amount,
  };
}

function buildAdGroupSummary(rows: Record<string, unknown>[]) {
  const impressions = sumColumn(rows, 'impressions');
  const clicks = sumColumn(rows, 'clicks');
  const spend = sumColumn(rows, 'spend');
  const sales14d = sumColumn(rows, 'sales14d');
  const purchases = sumColumn(rows, 'purchases14d');
  return {
    impressions,
    clicks,
    spend,
    sales14d,
    purchases,
    ACoS: calcAcos(spend, sales14d),
    RoAS: calcRoas(sales14d, spend),
    RoAS_per: calcRoasPer(sales14d, spend),
    CPC: calcCpc(spend, clicks),
    CTR: calcCtr(clicks, impressions),
    CPM: calcCpm(spend, impressions),
    SPM: calcSpm(sales14d, impressions),
    SPC: calcSpc(sales14d, clicks),
    CVR: calcCvr(purchases, clicks),
  };
}

/**
 * Total row for the targeting / search-term tables, shaped like every other `sum_of_column_data`
 * (clicks, cost/spend, sales, impressions, orders + ratios) so the client's summary cells can read
 * the same keys as the row columns. The repository returns raw `total_*` sums; the ratios are
 * recomputed here from those sums — never averaged from per-row ratios.
 */
function buildTargetingTotals(sum: Record<string, unknown> | null | undefined) {
  const impressions = Number(sum?.['total_impressions'] ?? 0) || 0;
  const clicks      = Number(sum?.['total_clicks'] ?? 0) || 0;
  const cost        = Number(sum?.['total_cost'] ?? 0) || 0;
  const sales       = Number(sum?.['total_sales'] ?? 0) || 0;
  const orders      = Number(sum?.['total_orders'] ?? 0) || 0;
  return {
    // Raw keys kept for any caller that already read them.
    ...(sum ?? {}),
    impressions,
    clicks,
    cost,
    spend: cost,
    sales,
    orders,
    ACoS: calcAcos(cost, sales),
    RoAS: calcRoas(sales, cost),
    RoAS_per: calcRoasPer(sales, cost),
    CPC: calcCpc(cost, clicks),
    CTR: calcCtr(clicks, impressions),
    CPM: calcCpm(cost, impressions),
    SPM: calcSpm(sales, impressions),
    SPC: calcSpc(sales, clicks),
    CVR: clicks > 0 ? Math.round((orders / clicks) * 10000) / 100 : 0,
  };
}

/**
 * A text cell that Excel and Sheets will show as text.
 *
 * Search terms are typed by Amazon shoppers, and a cell beginning with = + - or @ is run as a
 * formula when the file is opened — a shopper who typed "=HYPERLINK(...)" would put a working
 * link in the seller's spreadsheet. A leading apostrophe keeps it inert and is not displayed.
 * Applied only to free-text columns: numbers and dates are ours, and a negative number must
 * stay a number.
 */
/** Characters that make a spreadsheet treat a cell as a formula (tab and CR included). */
const FORMULA_LEADS = new Set(['=', '+', '-', '@', String.fromCharCode(9), String.fromCharCode(13)]);

function csvText(v: unknown): string {
  const s = String(v ?? '');
  return FORMULA_LEADS.has(s.charAt(0)) ? `'${s}` : s;
}

/** A DATE column comes back as a Date or a string depending on the driver; both become YYYY-MM-DD. */
function dayOf(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v ?? '').slice(0, 10);
}

/** "NEGATIVE_EXACT" → "Negative exact"; "EXACT/PHRASE" → "Exact/Phrase". */
/**
 * Create keywords, routing ASIN-shaped terms to SP product targets (ASIN_SAME_AS) instead.
 * Results come back in the REQUEST's order. A product target has no match type, so several
 * items for the same ASIN in the same ad group (one per selected match type) are sent once
 * and share that one result. Exported for tests.
 */
export async function createKeywordsOrAsinTargets(
  client: Pick<AmazonAdvertisingClient, 'createKeywords' | 'createSpAsinTargets'>,
  items: CreateKeywordsRequest['keywords'],
): Promise<Array<AdApiUpdateResponse | undefined>> {
  const kwIdx: number[] = [], asinIdx: number[] = [];
  items.forEach((k, i) => (asinFromSearchTerm(k.keyword_text) ? asinIdx : kwIdx).push(i));
  if (!asinIdx.length) return client.createKeywords(items);

  const results: Array<AdApiUpdateResponse | undefined> = new Array(items.length);
  const keyOf = (i: number): string => `${items[i]!.ad_group_id}|${asinFromSearchTerm(items[i]!.keyword_text)}`;
  const sendSlot = new Map<string, number>();
  const toSend: number[] = [];
  for (const i of asinIdx) {
    if (!sendSlot.has(keyOf(i))) { sendSlot.set(keyOf(i), toSend.length); toSend.push(i); }
  }
  const [kwRes, asinRes] = await Promise.all([
    kwIdx.length ? client.createKeywords(kwIdx.map(i => items[i]!)) : Promise.resolve([] as AdApiUpdateResponse[]),
    client.createSpAsinTargets(toSend.map(i => {
      const k = items[i]!;
      return {
        campaign_id: String(k.campaign_id), ad_group_id: String(k.ad_group_id),
        asin: asinFromSearchTerm(k.keyword_text)!,
        ...(k.bid !== undefined && { bid: k.bid }), state: k.state ?? 'ENABLED',
      };
    })),
  ]);
  kwIdx.forEach((orig, j) => { results[orig] = kwRes[j]; });
  for (const i of asinIdx) results[i] = asinRes[sendSlot.get(keyOf(i))!];
  return results;
}

/** One harvest-log row per ad group + ASIN — several match types collapse to one target. */
function dedupeAsinLogRows<T extends { ad_group_id: string; keyword_text: string; match_type: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    if (r.match_type !== ASIN_SAME_AS) return true;
    const key = `${r.ad_group_id}|${r.keyword_text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function matchTypeLabel(v: unknown): string {
  // A harvested ASIN is a product target, not a keyword match type.
  if (String(v ?? '').toUpperCase() === ASIN_SAME_AS) return 'Product target (ASIN)';
  return String(v ?? '')
    .split('/')
    .map((t) => t.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()))
    .join('/');
}

/**
 * History rows for one campaign whose state and/or budget a seller just changed. Only the
 * fields that were actually sent are recorded; `before` is the synced row read beforehand.
 */
/**
 * After Bid Bison changed placements on Amazon: History rows (old value only when a sync has
 * read the placements) and the stored copy campaign-sync compares against, so Bid Bison's own
 * placement change is never reported as an outside one. Best-effort.
 */
async function recordPlacementChanges(
  dbName: string, marketplaceId: string, campaignId: string,
  sent: Array<{ predicate: string; percentage: number }>, source: ChangeSource,
  by: { sourceId?: number | null; sourceName?: string | null; record?: boolean } = {},
): Promise<void> {
  const { placementField } = await import('../utils/outside-change.util.js');
  const pool = (await import('../lib/tenant-db.js')).getTenantPool(dbName);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT campaign_name, ad_type, top_of_search_placement, rest_of_search_placement, product_pages_placement, placements_synced_at
       FROM all_campaign_list WHERE campaign_id = ? AND marketplace_id = ? LIMIT 1`,
    [campaignId, marketplaceId],
  ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
  const before = (rows as RowDataPacket[])[0];
  const known = before?.['placements_synced_at'] != null;
  const column: Record<string, string> = { placement_top: 'top_of_search_placement', placement_rest: 'rest_of_search_placement', placement_product: 'product_pages_placement' };
  const events: ChangeEventInput[] = [];
  for (const p of sent) {
    const field = placementField(p.predicate);
    if (!field) continue;
    events.push({
      marketplace_id: marketplaceId, ad_type: changeAdTypeOf(before?.['ad_type'] as string | undefined), entity_type: 'campaign', entity_id: campaignId,
      entity_label: (before?.['campaign_name'] as string | undefined) ?? null, campaign_id: campaignId, campaign_name: (before?.['campaign_name'] as string | undefined) ?? null,
      field, old_value: known ? Number(before?.[column[field]!] ?? 0) : null, new_value: Number(p.percentage), source,
      ...(by.sourceId != null ? { source_id: by.sourceId } : {}), ...(by.sourceName ? { source_name: by.sourceName } : {}),
    });
    await pool.query(`UPDATE all_campaign_list SET ${column[field]} = ? WHERE campaign_id = ? AND marketplace_id = ?`, [Number(p.percentage), campaignId, marketplaceId]).catch(() => undefined);
  }
  // An undo records its own History row (with undo_of_id), so it asks for none here.
  if (events.length && by.record !== false) changeEventService.recordInBackground(dbName, events);
}

function campaignChanges(
  marketplaceId: string,
  campaignId: string,
  sent: { state?: string; budget?: number; name?: string },
  before: { name: string | null; ad_type: string | null; state: string | null; budget: number | null } | undefined,
  source: ChangeSource = 'you',
): ChangeEventInput[] {
  const common = {
    marketplace_id: marketplaceId,
    ad_type: changeAdTypeOf(before?.ad_type),
    entity_type: 'campaign' as const,
    entity_id: campaignId,
    entity_label: before?.name ?? null,
    campaign_id: campaignId,
    campaign_name: before?.name ?? null,
    source,
  };
  const out: ChangeEventInput[] = [];
  if (sent.state !== undefined) out.push({ ...common, field: 'state', old_value: before?.state ?? null, new_value: sent.state });
  if (sent.budget !== undefined) out.push({ ...common, field: 'budget', old_value: before?.budget ?? null, new_value: sent.budget });
  // A rename is recorded too, so it shows in History and can be undone (it used to leave no
  // trace: one wrong rename could not be found or taken back).
  if (sent.name !== undefined && sent.name !== '' && sent.name !== before?.name) {
    out.push({ ...common, field: 'name', old_value: before?.name ?? null, new_value: sent.name });
  }
  return out;
}

/** History row for a day-parting schedule switched on, off, created or deleted. */
function scheduleChange(
  marketplaceId: unknown, id: number, name: unknown, what: 'created' | 'on' | 'off' | 'deleted',
): ChangeEventInput[] {
  const mkt = String(marketplaceId ?? '');
  if (!mkt) return [];
  return [{
    marketplace_id: mkt, entity_type: 'schedule', entity_id: String(id),
    entity_label: name == null ? null : String(name),
    field: 'schedule', new_value: what, source: 'you',
  }];
}

/** Found products and the asked-for ASINs that are not in the catalogue, as the wizard reads them. */
function productListOf(rows: RowDataPacket[], asked: string[]): { product_list: RowDataPacket[]; asin_not_found: string[] } {
  const found = new Set(rows.map((r) => String(r['asin1'] ?? '').toUpperCase()));
  return { product_list: rows, asin_not_found: [...new Set(asked)].filter((a) => !found.has(a)) };
}

export const advertisingService = {

  async getCampaigns(userId: string, q: CampaignListQuery) {
    const { dbName } = await requireDb(userId);
    const { limit, offset, page } = buildPagination(q.page, q.pageSize ?? 20);
    if (!q.ad_type) q.ad_type = 'SPONSORED_PRODUCTS';

    const { rows, total } = await advertisingRepository.listCampaigns(dbName, q, limit, offset);
    return {
      records: rows,
      pagination: buildPaginationMeta(page, limit, total),
    };
  },

  async getAllCampaigns(userId: string, q: AllCampaignsQuery) {
    const { dbName } = await requireDb(userId);
    const rows = await advertisingRepository.listAllCampaigns(dbName, q);
    return rows;
  },

  async getPortfolios(userId: string, body: PortfolioListQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(body.start_date, body.end_date);
    const perPage = body['per-page'] ?? body.pageSize ?? 20;
    const { limit, offset, page } = buildPagination(body.page, perPage);
    const metricFilters = parseMetricFilters(body.metric_filter);
    const orderKey = body.order_column;
    const orderDir = body.order_value === 'SORT_ASC' ? 1 : -1;

    // Fetch fresh portfolios from Amazon API
    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id, body.profile_id);
    const apiResp = await client.post<{ portfolios?: AmazonPortfolio[] }>(
      '/portfolios/list',
      {},
      'application/vnd.portfolios.v3+json',
    );
    const amazonPortfolios: AmazonPortfolio[] = apiResp?.portfolios ?? [];

    // Fetch campaign-level metrics grouped by portfolio_id
    const { campaigns, sp, sb, sd } = await advertisingRepository.getPortfolioCampaignMetrics(
      dbName, body.marketplace_id, start_date, end_date, body.profile_id,
    );

    // Build campaign_id → metrics lookup (SP + SB + SD, each campaign belongs to one type)
    const metricsMap = new Map<string, Record<string, number>>();
    for (const r of [...sp, ...sb, ...sd] as Record<string, unknown>[]) {
      metricsMap.set(String(r['campaign_id']), r as Record<string, number>);
    }

    // Aggregate metrics by portfolio_id
    const portfolioAgg = new Map<string, {
      impressions: number; clicks: number; spend: number; sales14d: number;
    }>();
    for (const c of campaigns as Record<string, unknown>[]) {
      const pid = String(c['portfolio_id']);
      const m = metricsMap.get(String(c['campaign_id'])) ?? {};
      const agg = portfolioAgg.get(pid) ?? { impressions: 0, clicks: 0, spend: 0, sales14d: 0 };
      agg.impressions += Number(m['impressions'] ?? 0);
      agg.clicks      += Number(m['clicks'] ?? 0);
      agg.spend       += Number(m['spend'] ?? 0);
      agg.sales14d    += Number(m['sales14d'] ?? 0);
      portfolioAgg.set(pid, agg);
    }

    // Merge Amazon portfolio list with DB metrics
    type PortfolioRow = AmazonPortfolio & Record<string, unknown>;
    let data: PortfolioRow[] = amazonPortfolios.map(item => {
      const pid = String(item.portfolioId);
      const agg = portfolioAgg.get(pid) ?? { impressions: 0, clicks: 0, spend: 0, sales14d: 0 };
      return {
        ...item,
        budget_amount:     item.budget?.amount ?? 0,
        budget_start_date: item.budget?.startDate ?? null,
        budget_end_date:   item.budget?.endDate ?? null,
        impressions: agg.impressions,
        clicks:      agg.clicks,
        spend:       agg.spend,
        sales14d:    agg.sales14d,
        ACoS:    calcAcos(agg.spend, agg.sales14d),
        RoAS:    calcRoas(agg.sales14d, agg.spend),
        RoAS_per: calcRoasPer(agg.sales14d, agg.spend),
        CPC:     calcCpc(agg.spend, agg.clicks),
        CTR:     calcCtr(agg.clicks, agg.impressions),
        CPM:     calcCpm(agg.spend, agg.impressions),
        SPM:     calcSpm(agg.sales14d, agg.impressions),
        SPC:     calcSpc(agg.sales14d, agg.clicks),
      };
    });

    // Search filter
    if (body.search) {
      const q = body.search.toLowerCase();
      data = data.filter(p => (String(p['name'] ?? '')).toLowerCase().includes(q));
    }

    // Metric filter (in-memory — portfolio list is small enough)
    data = applyMetricFiltersInMemory(data, metricFilters) as PortfolioRow[];

    // Sort
    if (orderKey) {
      data.sort((a, b) => {
        const av = a[orderKey] ?? 0;
        const bv = b[orderKey] ?? 0;
        if (typeof av === 'string' || typeof bv === 'string') {
          return String(av).localeCompare(String(bv)) * orderDir;
        }
        return (Number(av) - Number(bv)) * orderDir;
      });
    }

    // Totals
    const impressions = sumColumn(data, 'impressions');
    const clicks      = sumColumn(data, 'clicks');
    const spend       = sumColumn(data, 'spend');
    const sales       = sumColumn(data, 'sales14d');
    const sum_of_column_data = {
      budget_amount: sumColumn(data, 'budget_amount'),
      impressions,
      clicks,
      spend,
      sales,
      ACoS:    calcAcos(spend, sales),
      RoAS:    calcRoas(sales, spend),
      RoAS_per: calcRoasPer(sales, spend),
      CPC:     calcCpc(spend, clicks),
      CTR:     calcCtr(clicks, impressions),
      CPM:     calcCpm(spend, impressions),
      SPM:     calcSpm(sales, impressions),
      SPC:     calcSpc(sales, clicks),
    };

    const total = data.length;
    const records = paginateInMemory(data, page, limit);
    return {
      records,
      pagination: buildPaginationMeta(page, limit, total),
      sum_of_column_data,
    };
  },

  async getAllPortfolios(userId: string, marketplaceId: string) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, marketplaceId);
    const resp = await client.post<{ portfolios?: AmazonPortfolio[] }>(
      '/portfolios/list',
      {},
      'application/vnd.portfolios.v3+json',
    );
    return resp?.portfolios ?? [];
  },

  async getAdGroups(userId: string, q: AdGroupListQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    q.start_date = start_date;
    q.end_date   = end_date;

    const [{ sp, sb, sd }, bidRanges] = await Promise.all([
      advertisingRepository.listAdGroups(dbName, q),
      advertisingRepository.adGroupBidRanges(dbName, q.marketplace_id),
    ]);
    let allRows = [...sp, ...sb, ...sd] as Record<string, unknown>[];

    // "Active Default Bid" = the default bid of an ad group that is currently ENABLED; a paused or
    // archived ad group has no bid actively in effect. Derived here rather than as a third
    // correlated subquery per row, since ad_status and defaultBid are already on the row — this
    // costs one pass over rows already in memory instead of another index lookup each.
    // Assigned in place (not via .map) to avoid allocating a second array of row objects.
    for (const r of allRows) {
      // Sponsored Display's API reports states in lowercase ("enabled"); SP/SB use uppercase.
      // Rows synced before the sync normalised casing (or written by the SD create path) can
      // still hold the lowercase form, so normalise here too — one casing for the UI to match.
      if (typeof r['ad_status'] === 'string') r['ad_status'] = r['ad_status'].toUpperCase();
      if (typeof r['campaign_status'] === 'string') r['campaign_status'] = r['campaign_status'].toUpperCase();
      r['activeDefaultBid'] = r['ad_status'] === 'ENABLED' ? r['defaultBid'] : null;
      // The bids in effect: its enabled keywords' and targets' own bids (see adGroupBidRanges).
      const range = bidRanges.get(String(r['ad_group_id'] ?? ''));
      r['keyword_bid_min'] = range ? Math.round(range.min * 100) / 100 : null;
      r['keyword_bid_max'] = range ? Math.round(range.max * 100) / 100 : null;
      r['keyword_bid_count'] = range?.n ?? 0;
    }

    // Optional ad_type filter
    if (q.ad_type) {
      allRows = allRows.filter(r => r['campaign_type'] === q.ad_type);
    }

    // Sort
    if (q.order_key) {
      const dir = q.order_value === 'SORT_ASC' ? 1 : -1;
      const key = q.order_key;
      allRows.sort((a, b) => (Number(a[key] ?? 0) - Number(b[key] ?? 0)) * dir);
    }

    const sum_of_column_data = buildAdGroupSummary(allRows);

    // Ad group list is paginated client-side via ArrayDataProvider in PHP — keep same pattern
    const { limit, offset, page } = buildPagination(1, 200);
    const records = paginateInMemory(allRows, page, limit);

    return {
      records,
      pagination: buildPaginationMeta(page, limit, allRows.length),
      sum_of_column_data,
    };
  },

  getDashboardFilters() {
    return {
      match_type_data: {
        EXACT: 'Exact',
        PHRASE: 'Phrase',
        BROAD: 'Broad',
        TARGETING_EXPRESSION_PREDEFINED: 'Auto',
        TARGETING_EXPRESSION: 'PAT',
      },
      advertising_type_data: {
        SP: 'Sponsored Products',
        SB: 'Sponsored Brands',
        SD: 'Sponsored Display',
        ST: 'Sponsored Television',
      },
      metrics_data: {
        acos:         'ACoS',
        roas:         'RoAS',
        spend:        'Spend',
        sales:        'Total Sales',
        cpc:          'CPC',
        cvr:          'CVR',
        unit_ordered: 'Orders',
        clicks:       'Clicks',
        ctr:          'CTR',
        spc:          'SPC',
      },
    };
  },

  async getDashboardProfileData(userId: string) {
    const { dbName } = await requireDb(userId);
    const rows = await advertisingRepository.listAdCredentials(dbName);
    const result: Record<string, { seller_name: string | null; profile_id: string | null; marketplace: string; marketplace_id: string }[]> = {};
    for (const row of rows as Record<string, unknown>[]) {
      const details = row['credential_details']
        ? (JSON.parse(row['credential_details'] as string) as Record<string, unknown>)
        : {};
      const marketplace = String(row['marketplace'] ?? '');
      if (!result[marketplace]) result[marketplace] = [];
      result[marketplace].push({
        seller_name:   (details['seller_name'] as string) ?? null,
        profile_id:    (details['profile_id'] as string) ?? null,
        marketplace,
        marketplace_id: String(row['marketplace_id'] ?? ''),
      });
    }
    return result;
  },

  // ── Wave 4: Dashboard & Analytics ─────────────────────────────────────────

  async getDashboardCards(userId: string, q: DashboardQuery): Promise<DashboardCardData> {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { start_date: prevStart, end_date: prevEnd } = normalizeDateRange(q.prev_start_date, q.prev_end_date);
    const mid = q.marketplace_id ?? '';
    const matchTypes = q.match_type ? q.match_type.split(',').map(s => s.trim()).filter(Boolean) : undefined;
    const adTypes = parseAdTypes(q.advertising_type);
    const profileId = q.profile_id || undefined;

    return dashboardCached('cards', dbName, [mid, start_date, end_date, prevStart, prevEnd, matchTypes ?? null, [...adTypes].sort(), profileId ?? null], async () => {
      const period = async (from: string, to: string) => advertisingRepository.getMatchTypeMetrics(
        dbName, mid, from, to, matchTypes, profileId, await dashboardDailyRows(dbName, mid, from, to, profileId),
      );
      const [cur, prev] = await Promise.all([period(start_date, end_date), period(prevStart, prevEnd)]);

      const curMatchRows = [
        ...(adTypes.has('SP') ? cur.spByMatchType as Record<string, unknown>[] : []),
        ...(adTypes.has('SB') ? cur.sbByMatchType as Record<string, unknown>[] : []),
        ...(adTypes.has('SD') ? cur.sdByMatchType as Record<string, unknown>[] : []),
        ...(adTypes.has('ST') ? cur.stByMatchType as Record<string, unknown>[] : []),
      ];
      const prevMatchRows = [
        ...(adTypes.has('SP') ? prev.spByMatchType as Record<string, unknown>[] : []),
        ...(adTypes.has('SB') ? prev.sbByMatchType as Record<string, unknown>[] : []),
        ...(adTypes.has('SD') ? prev.sdByMatchType as Record<string, unknown>[] : []),
        ...(adTypes.has('ST') ? prev.stByMatchType as Record<string, unknown>[] : []),
      ];
      const curGraphRows = [
        ...(adTypes.has('SP') ? cur.spGraph as Record<string, unknown>[] : []),
        ...(adTypes.has('SB') ? cur.sbGraph as Record<string, unknown>[] : []),
        ...(adTypes.has('SD') ? cur.sdGraph as Record<string, unknown>[] : []),
        ...(adTypes.has('ST') ? cur.stGraph as Record<string, unknown>[] : []),
      ];
      const prevGraphRows = [
        ...(adTypes.has('SP') ? prev.spGraph as Record<string, unknown>[] : []),
        ...(adTypes.has('SB') ? prev.sbGraph as Record<string, unknown>[] : []),
        ...(adTypes.has('SD') ? prev.sdGraph as Record<string, unknown>[] : []),
        ...(adTypes.has('ST') ? prev.stGraph as Record<string, unknown>[] : []),
      ];

      return {
        all_ads_performance_data:           buildMatchTypeBlock(curMatchRows),
        all_ads_performance_graph_data:     mergeGraphDataByDate(curGraphRows) as never,
        all_prev_ads_performance_data:      buildMatchTypeBlock(prevMatchRows),
        all_prev_ads_performance_graph_data: mergeGraphDataByDate(prevGraphRows) as never,
      };
    });
  },

  async getPerformanceMetrics(userId: string, q: DashboardQuery): Promise<PerformanceMetricsData> {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { start_date: prevStart, end_date: prevEnd } = normalizeDateRange(q.prev_start_date, q.prev_end_date);
    const mid = q.marketplace_id ?? '';
    const adTypes = parseAdTypes(q.advertising_type);
    const profileId = q.profile_id || undefined;

    return dashboardCached('performance-metrics', dbName, [mid, start_date, end_date, prevStart, prevEnd, [...adTypes].sort(), profileId ?? null], async () => {
      const [curMetrics, prevMetrics, curOrders, prevOrders] = await Promise.all([
        dashboardDailyRows(dbName, mid, start_date, end_date, profileId),
        dashboardDailyRows(dbName, mid, prevStart, prevEnd, profileId),
        advertisingRepository.getOrderSales(dbName, mid, start_date, end_date, false),
        advertisingRepository.getOrderSales(dbName, mid, prevStart, prevEnd, false),
      ]);

      const curOrderSales  = (curOrders as Record<string,unknown>[]).reduce((a, r) => a + Number(r['sales'] ?? 0), 0);
      const prevOrderSales = (prevOrders as Record<string,unknown>[]).reduce((a, r) => a + Number(r['sales'] ?? 0), 0);

      const allCurRows = [
        ...(adTypes.has('SP') ? curMetrics.sp  : []),
        ...(adTypes.has('SB') ? curMetrics.sb  : []),
        ...(adTypes.has('SD') ? curMetrics.sd  : []),
      ] as Record<string, unknown>[];
      const allPrevRows = [
        ...(adTypes.has('SP') ? prevMetrics.sp : []),
        ...(adTypes.has('SB') ? prevMetrics.sb : []),
        ...(adTypes.has('SD') ? prevMetrics.sd : []),
      ] as Record<string, unknown>[];

      const metrics = buildPerformanceMetrics(allCurRows, allPrevRows, curOrderSales, prevOrderSales);
      // No order in the period: say whether that is a real zero or missing data (refused / failing report).
      if (curOrderSales === 0) {
        const evidence = await advertisingRepository.orderReportEvidence(dbName, mid, start_date, end_date)
          .catch(() => null);
        if (evidence) metrics.store_sales_status = storeSalesStatus(evidence);
      }
      return metrics;
    });
  },

  async getDailyTrend(userId: string, q: DashboardQuery): Promise<{
    advertising_all_data: DailyTrendPoint[];
    advertising_all_prev_data: DailyTrendPoint[];
  }> {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { start_date: prevStart, end_date: prevEnd } = normalizeDateRange(q.prev_start_date, q.prev_end_date);
    const mid = q.marketplace_id ?? '';
    const adTypes = parseAdTypes(q.advertising_type);
    const profileId = q.profile_id || undefined;

    return dashboardCached('daily-trend', dbName, [mid, start_date, end_date, prevStart, prevEnd, [...adTypes].sort(), profileId ?? null], async () => {
      const [metrics, orderRows, prevMetrics, prevOrderRows] = await Promise.all([
        dashboardDailyRows(dbName, mid, start_date, end_date, profileId),
        advertisingRepository.getOrderSales(dbName, mid, start_date, end_date, true),
        dashboardDailyRows(dbName, mid, prevStart, prevEnd, profileId),
        advertisingRepository.getOrderSales(dbName, mid, prevStart, prevEnd, true),
      ]);

      const buildTrend = (m: typeof metrics, orders: typeof orderRows): DailyTrendPoint[] => {
        const orderByDate = new Map<string, number>();
        for (const r of orders as Record<string,unknown>[]) {
          orderByDate.set(String(r['report_date'] ?? ''), Number(r['sales'] ?? 0));
        }

        const allRows = [
          ...(adTypes.has('SP') ? m.sp as Record<string,unknown>[] : []),
          ...(adTypes.has('SB') ? m.sb as Record<string,unknown>[] : []),
          ...(adTypes.has('SD') ? m.sd as Record<string,unknown>[] : []),
        ];

        // Only sum raw metrics; ratios are recalculated after merging to avoid
        // incorrect results when summing ROAS/ACoS across ad types for the same date.
        const sumKeys = ['impressions','clicks','unit_ordered','sales','spend','ad_sales_percentage'];
        const byDate = new Map<string, Record<string,unknown>>();
        for (const row of allRows) {
          const d = String(row['report_date'] ?? '');
          if (!byDate.has(d)) byDate.set(d, { report_date: d, ...Object.fromEntries(sumKeys.map(k => [k, 0])) });
          const entry = byDate.get(d)!;
          for (const k of sumKeys) {
            (entry[k] as number) = Math.round(((entry[k] as number) + Number(row[k] ?? 0)) * 100) / 100;
          }
        }

        return Array.from(byDate.values())
          .sort((a, b) => String(a['report_date']).localeCompare(String(b['report_date'])))
          .map(row => {
            const d          = String(row['report_date']);
            const spend      = Number(row['spend'] ?? 0);
            const adSales    = Number(row['sales'] ?? 0);
            const clicks     = Number(row['clicks'] ?? 0);
            const impressions = Number(row['impressions'] ?? 0);
            const unitOrdered = Number(row['unit_ordered'] ?? 0);
            // Order sales already include the ad-driven ones (order sales = ad +
            // organic), so they are the total on their own. Adding adSales here
            // double-counted them and pushed TACoS down.
            const totalSales = orderByDate.get(d) ?? 0;
            return {
              report_date:        d,
              impressions,
              clicks,
              unit_ordered:       unitOrdered,
              sales:              adSales,
              spend,
              CPC:                clicks > 0       ? r2(spend / clicks)           : 0,
              SPC:                clicks > 0       ? r2(adSales / clicks)          : 0,
              CTR:                impressions > 0  ? r2((clicks / impressions) * 100) : 0,
              CVR:                clicks > 0       ? r2((unitOrdered / clicks) * 100) : 0,
              roas:               spend > 0        ? r2(adSales / spend)           : 0,
              acos:               adSales > 0      ? r2((spend / adSales) * 100)   : 0,
              ACoS_percentage:    adSales > 0      ? r2((spend / adSales) * 100)   : 0,
              TACoS:              totalSales > 0   ? r2((spend / totalSales) * 100) : 0,
              ad_sales_percentage: Number(row['ad_sales_percentage'] ?? 0),
            } satisfies DailyTrendPoint;
          });
      };

      return {
        advertising_all_data:      buildTrend(metrics, orderRows),
        advertising_all_prev_data: buildTrend(prevMetrics, prevOrderRows),
      };
    });
  },

  async getActiveCampaigns(userId: string, q: DashboardQuery): Promise<Record<string, ActiveCampaignType>> {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { start_date: prevStart, end_date: prevEnd } = normalizeDateRange(q.prev_start_date, q.prev_end_date);
    const mid = q.marketplace_id ?? '';
    const adTypes = parseAdTypes(q.advertising_type);
    const profileId = q.profile_id || undefined;

    const [cur, prev] = await Promise.all([
      advertisingRepository.getActiveCampaignCounts(dbName, mid, start_date, end_date, profileId),
      advertisingRepository.getActiveCampaignCounts(dbName, mid, prevStart, prevEnd, profileId),
    ]);

    const zero: ActiveCampaignType = { current_count: 0, prev_count: 0, change: 0 };
    const build = (key: keyof typeof cur): ActiveCampaignType => ({
      current_count: cur[key],
      prev_count:    prev[key],
      change:        computeChangePercentage(cur[key], prev[key]),
    });

    return {
      SP:  adTypes.has('SP') ? build('sp')  : zero,
      SB:  adTypes.has('SB') ? build('sb')  : zero,
      SBV: adTypes.has('SB') ? build('sbv') : zero,
      SD:  adTypes.has('SD') ? build('sd')  : zero,
      ST:  adTypes.has('ST') ? build('st')  : zero,
    };
  },

  async getTargetingData(userId: string, q: DashboardQuery): Promise<{
    targeting_data: Record<string, Record<string, { current: number; prev: number; change_percentage: number }>>;
  }> {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { start_date: prevStart, end_date: prevEnd } = normalizeDateRange(q.prev_start_date, q.prev_end_date);
    const mid = q.marketplace_id ?? '';
    const adTypes = parseAdTypes(q.advertising_type);
    const profileId = q.profile_id || undefined;

    return dashboardCached('targeting', dbName, [mid, start_date, end_date, prevStart, prevEnd, adTypes.has('SP'), profileId ?? null], async () => {
      if (!adTypes.has('SP')) {
        const zeroKpi = { current: 0, prev: 0, change_percentage: 0 };
        return {
          targeting_data: {
            Keyword: { Active: zeroKpi, InActive: zeroKpi },
            PAT:     { Active: zeroKpi, InActive: zeroKpi },
            Auto:    { Active: zeroKpi, InActive: zeroKpi },
          },
        };
      }

      const [curRows, prevRows] = await Promise.all([
        advertisingRepository.getTargetingBreakdown(dbName, mid, start_date, end_date, undefined, profileId),
        advertisingRepository.getTargetingBreakdown(dbName, mid, prevStart, prevEnd, undefined, profileId),
      ]);

      type CountMap = Map<string, Map<string, number>>;
      const toMap = (rows: Record<string,unknown>[]): CountMap => {
        const m: CountMap = new Map();
        for (const r of rows) {
          const mt  = String(r['match_type'] ?? '').toUpperCase();
          const st  = String(r['ad_keyword_status'] ?? '').toUpperCase();
          const cnt = Number(r['targeting_count'] ?? 0);
          if (!m.has(mt)) m.set(mt, new Map());
          m.get(mt)!.set(st, (m.get(mt)!.get(st) ?? 0) + cnt);
        }
        return m;
      };

      const curMap  = toMap(curRows  as Record<string,unknown>[]);
      const prevMap = toMap(prevRows as Record<string,unknown>[]);

      const sumByStatus = (map: CountMap, matchTypes: string[], activeOnly: boolean): number => {
        let total = 0;
        for (const mt of matchTypes) {
          const inner = map.get(mt);
          if (!inner) continue;
          for (const [st, cnt] of inner.entries()) {
            if (activeOnly ? st === 'ENABLED' : st !== 'ENABLED') total += cnt;
          }
        }
        return total;
      };

      const buildKpi = (matchTypes: string[], activeOnly: boolean) => {
        const cur  = sumByStatus(curMap,  matchTypes, activeOnly);
        const prev = sumByStatus(prevMap, matchTypes, activeOnly);
        return { current: cur, prev, change_percentage: computeChangePercentage(cur, prev) };
      };

      const KEYWORD = ['EXACT', 'PHRASE', 'BROAD'];
      const PAT     = ['TARGETING_EXPRESSION'];
      const AUTO    = ['TARGETING_EXPRESSION_PREDEFINED'];

      return {
        targeting_data: {
          Keyword: { Active: buildKpi(KEYWORD, true), InActive: buildKpi(KEYWORD, false) },
          PAT:     { Active: buildKpi(PAT,     true), InActive: buildKpi(PAT,     false) },
          Auto:    { Active: buildKpi(AUTO,    true), InActive: buildKpi(AUTO,    false) },
        },
      };
    });
  },

  async getTopSearchTerms(userId: string, q: DashboardQuery, limit = 10) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const mid = q.marketplace_id ?? '';
    const profileId = q.profile_id || undefined;
    return dashboardCached('top-search-term', dbName, [mid, start_date, end_date, limit, profileId ?? null], () =>
      advertisingRepository.getTopSearchTerms(dbName, mid, start_date, end_date, limit, profileId));
  },

  async getActiveKeywords(userId: string, q: DashboardQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const mid = q.marketplace_id ?? '';
    return advertisingRepository.getActiveKeywords(dbName, mid, start_date, end_date, q.profile_id || undefined);
  },

  async getCampaignAnalytics(userId: string, q: CampaignsAnalyticsQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const mid = q.marketplace_id ?? '';

    const { sp, sb, sd } = await advertisingRepository.getCampaignAnalyticsRows(
      dbName, mid, start_date, end_date, q.profile_id,
    );

    // Enrich with all_campaign_list data
    // Normalize short codes (SP/SB/SD) to the full names stored in all_campaign_list
    const adTypeNorm: Record<string, string> = {
      SP: 'SPONSORED_PRODUCTS', SB: 'SPONSORED_BRANDS', SD: 'SPONSORED_DISPLAY',
      SPONSORED_PRODUCTS: 'SPONSORED_PRODUCTS', SPONSORED_BRANDS: 'SPONSORED_BRANDS',
      SPONSORED_DISPLAY: 'SPONSORED_DISPLAY',
    };
    const normalizedAdType = q.advertising_type
      ? (adTypeNorm[(q.advertising_type).toUpperCase()] ?? q.advertising_type)
      : undefined;
    const allMeta = await advertisingRepository.listAllCampaignsMeta(dbName, {
      marketplace_id: q.marketplace_id,
      ad_type: normalizedAdType,
    });
    const metaMap = new Map<string, Record<string,unknown>>();
    for (const r of allMeta as Record<string,unknown>[]) {
      metaMap.set(String(r['campaign_id']), r);
    }

    const enrich = (rows: Record<string,unknown>[]) =>
      rows.map(r => {
        const meta = metaMap.get(String(r['campaign_id'])) ?? {};
        return {
          ...r,
          campaign_name:     meta['campaign_name'] ?? r['campaign_name'],
          state:             meta['state']         ?? null,
          bid_strategy:      meta['bid_strategy']  ?? null,
          budget_type:       meta['budget_type']   ?? null,
          budget_amount:     meta['budget_amount'] ?? r['campaign_budget_amount'] ?? null,
          targeting_settings: meta['targeting_settings'] ?? null,
          portfolio_id:      meta['portfolio_id']  ?? null,
        };
      });

    let adType = (q.advertising_type ?? '').toUpperCase();
    let result: Record<string,unknown>[];
    if (adType === 'SP' || adType === 'SPONSORED_PRODUCTS') {
      result = enrich(sp as Record<string,unknown>[]);
    } else if (adType === 'SB' || adType === 'SPONSORED_BRANDS') {
      result = enrich(sb as Record<string,unknown>[]);
    } else if (adType === 'SD' || adType === 'SPONSORED_DISPLAY') {
      result = enrich(sd as Record<string,unknown>[]);
    } else {
      result = enrich([
        ...sp as Record<string,unknown>[],
        ...sb as Record<string,unknown>[],
        ...sd as Record<string,unknown>[],
      ]);
    }

    return result;
  },

  async getCampaignsList(userId: string, q: CampaignsListQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const mid = q.marketplace_id ?? '';
    const metricFilters = parseMetricFilters(q.metric_filter);
    const noPagination  = q.no_pagination === true || q.no_pagination === 'true' || q.no_pagination === '1';

    if (noPagination) {
      const metaFilter = {
        marketplace_id:     q.marketplace_id,
        profile_id:         q.profile_id,
        campaign_name:      q.campaign_name,
        ad_type:            q.ad_type ?? q.advertising_type,
        state:              q.state,
        targeting_settings: q.targeting_settings,
        budget_type:        q.budget_type,
        portfolio_id:       q.portfolio_id,
      };
      const metaRows = await advertisingRepository.listAllCampaignsMeta(dbName, metaFilter);

      // Merge performance metrics for the selected date range. Without this the
      // list returned raw metadata only, so every metric column (impressions,
      // clicks, spend, sales, ACoS, RoAS, …) rendered as 0. Mirrors the paginated
      // and export paths below.
      const campaignIds = (metaRows as Record<string,unknown>[]).map(r => String(r['campaign_id']));
      const { sp, sb, sd } = await advertisingRepository.getCampaignListMetrics(
        dbName, campaignIds, start_date, end_date, q.marketplace_id, q.profile_id,
      );

      const metricsMap = new Map<string, Record<string,unknown>>();
      const mergeMetrics = (rows: Record<string,unknown>[], type: string) => {
        for (const r of rows) {
          const id = String(r['campaign_id']);
          if (!metricsMap.has(id)) metricsMap.set(id, { ...r, ad_type: type });
        }
      };
      mergeMetrics(sp as Record<string,unknown>[], 'SPONSORED_PRODUCTS');
      mergeMetrics(sb as Record<string,unknown>[], 'SPONSORED_BRANDS');
      mergeMetrics(sd as Record<string,unknown>[], 'SPONSORED_DISPLAY');

      // ZERO_CAMPAIGN_METRICS first so campaigns with no report rows in this date range still
      // carry a complete numeric metric shape (see its docstring); real values override it.
      let records = (metaRows as Record<string,unknown>[]).map(meta => {
        const m = metricsMap.get(String(meta['campaign_id'])) ?? {};
        return { ...ZERO_CAMPAIGN_METRICS, ...meta, ...m };
      });
      records = applyMetricFiltersInMemory(records, metricFilters) as Record<string,unknown>[];

      const totalImpressions = sumColumn(records, 'impressions');
      const totalClicks      = sumColumn(records, 'clicks');
      const totalSpend       = sumColumn(records, 'spend');
      const totalSales       = sumColumn(records, 'sales');
      const totalOrders      = sumColumn(records, 'unit_ordered');
      const sum_of_column_data = {
        impressions:  totalImpressions,
        clicks:       totalClicks,
        spend:        totalSpend,
        sales:        totalSales,
        unit_ordered: totalOrders,
        ACoS:  calcAcos(totalSpend, totalSales),
        RoAS:  calcRoas(totalSales, totalSpend),
        CPC:   calcCpc(totalSpend, totalClicks),
        CTR:   calcCtr(totalClicks, totalImpressions),
        SPC:   calcSpc(totalSales, totalClicks),
        CVR:   calcCvr(totalOrders, totalClicks),
      };

      // The account's campaign count without the search / filters, so the page can say
      // "Showing 8 of 1,269 campaigns". One COUNT, only when something narrowed the list.
      const narrowed = metricFilters.length > 0 || Boolean(
        metaFilter.campaign_name || metaFilter.ad_type || metaFilter.state ||
        metaFilter.targeting_settings || metaFilter.budget_type || metaFilter.portfolio_id,
      );
      const total_unfiltered = narrowed
        ? await advertisingRepository.countCampaigns(dbName, {
            marketplace_id: q.marketplace_id, profile_id: q.profile_id,
          })
        : records.length;

      return {
        records,
        pagination: buildPaginationMeta(1, records.length || 1, records.length),
        sum_of_column_data: { ...sum_of_column_data, campaign_count: records.length },
        total_unfiltered,
      };
    }

    const { limit, offset, page } = buildPagination(q.page, q.pageSize ?? 20);
    const { rows: metaRows, total } = await advertisingRepository.listCampaignsMeta(
      dbName,
      {
        marketplace_id:     q.marketplace_id,
        profile_id:         q.profile_id,
        campaign_name:      q.campaign_name,
        ad_type:            q.ad_type ?? q.advertising_type,
        state:              q.state,
        targeting_settings: q.targeting_settings,
        budget_type:        q.budget_type,
        portfolio_id:       q.portfolio_id,
        order_column:       q.order_column,
        order_value:        q.order_value,
      },
      limit,
      offset,
    );

    if (!metaRows.length) {
      return { records: [], pagination: buildPaginationMeta(page, limit, 0) };
    }

    const campaignIds = (metaRows as Record<string,unknown>[]).map(r => String(r['campaign_id']));
    const { sp, sb, sd } = await advertisingRepository.getCampaignListMetrics(
      dbName, campaignIds, start_date, end_date, q.marketplace_id, q.profile_id,
    );

    const metricsMap = new Map<string, Record<string,unknown>>();
    const mergeMetrics = (rows: Record<string,unknown>[], type: string) => {
      for (const r of rows) {
        const id = String(r['campaign_id']);
        if (!metricsMap.has(id)) metricsMap.set(id, { ...r, ad_type: type });
      }
    };
    mergeMetrics(sp as Record<string,unknown>[], 'SPONSORED_PRODUCTS');
    mergeMetrics(sb as Record<string,unknown>[], 'SPONSORED_BRANDS');
    mergeMetrics(sd as Record<string,unknown>[], 'SPONSORED_DISPLAY');

    // ZERO_CAMPAIGN_METRICS first so campaigns with no report rows in this date range still
    // carry a complete numeric metric shape (see its docstring); real values override it.
    let records = (metaRows as Record<string,unknown>[]).map(meta => {
      const m = metricsMap.get(String(meta['campaign_id'])) ?? {};
      return { ...ZERO_CAMPAIGN_METRICS, ...meta, ...m };
    });

    // Metric filter (in-memory after merge)
    records = applyMetricFiltersInMemory(records, metricFilters) as Record<string,unknown>[];

    // Totals row
    const totalImpressions = sumColumn(records, 'impressions');
    const totalClicks      = sumColumn(records, 'clicks');
    const totalSpend       = sumColumn(records, 'spend');
    const totalSales       = sumColumn(records, 'sales');
    const totalOrders      = sumColumn(records, 'unit_ordered');
    const sum_of_column_data = {
      impressions:  totalImpressions,
      clicks:       totalClicks,
      spend:        totalSpend,
      sales:        totalSales,
      unit_ordered: totalOrders,
      ACoS:  calcAcos(totalSpend, totalSales),
      RoAS:  calcRoas(totalSales, totalSpend),
      CPC:   calcCpc(totalSpend, totalClicks),
      CTR:   calcCtr(totalClicks, totalImpressions),
      SPC:   calcSpc(totalSales, totalClicks),
      CVR:   calcCvr(totalOrders, totalClicks),
    };

    return {
      records,
      pagination: buildPaginationMeta(page, limit, total),
      sum_of_column_data,
    };
  },

  async exportCampaigns(userId: string, q: CampaignsListQuery): Promise<string> {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const mid = q.marketplace_id ?? '';

    const metaRows = await advertisingRepository.listAllCampaignsMeta(dbName, {
      marketplace_id:     q.marketplace_id,
      profile_id:         q.profile_id,
      campaign_name:      q.campaign_name,
      ad_type:            q.ad_type ?? q.advertising_type,
      state:              q.state,
      targeting_settings: q.targeting_settings,
      budget_type:        q.budget_type,
      portfolio_id:       q.portfolio_id,
    });

    if (!metaRows.length) return '';

    const campaignIds = (metaRows as Record<string,unknown>[]).map(r => String(r['campaign_id']));
    const { sp, sb, sd } = await advertisingRepository.getCampaignListMetrics(
      dbName, campaignIds, start_date, end_date, mid, q.profile_id,
    );

    const metricsMap = new Map<string, Record<string,unknown>>();
    for (const r of [...sp, ...sb, ...sd] as Record<string,unknown>[]) {
      const id = String(r['campaign_id']);
      if (!metricsMap.has(id)) metricsMap.set(id, r);
    }

    // ZERO_CAMPAIGN_METRICS first so campaigns with no report rows in this date range export
    // 0 rather than an empty cell (see its docstring); real values override it.
    const rows = (metaRows as Record<string,unknown>[]).map(meta => ({
      ...ZERO_CAMPAIGN_METRICS,
      ...meta,
      ...(metricsMap.get(String(meta['campaign_id'])) ?? {}),
    }));

    const columns = [
      'campaign_id','campaign_name','ad_type','state','budget_type','budget_amount',
      'impressions','clicks','spend','sales','unit_ordered','ACoS','RoAS','CPC','CTR','SPC','CVR',
    ];
    const headerLabels: Record<string,string> = {
      campaign_id:   'Campaign ID',
      campaign_name: 'Campaign Name',
      ad_type:       'Ad Type',
      state:         'State',
      budget_type:   'Budget Type',
      budget_amount: 'Budget',
      impressions:   'Impressions',
      clicks:        'Clicks',
      spend:         'Spend',
      sales:         'Sales',
      unit_ordered:  'Orders',
      ACoS:          'ACoS',
      RoAS:          'RoAS',
      CPC:           'CPC',
      CTR:           'CTR',
      SPC:           'SPC',
      CVR:           'CVR',
    };

    return rowsToCsv(rows, columns, headerLabels);
  },

  async triggerTargetingSync(userId: string): Promise<{ jobId: string }> {
    const { dbName } = await requireDb(userId);
    const jobId = `user_targeting_sync_${userId}_${Date.now()}`;
    await targetingSyncQueue.add('user-trigger', { userId: String(userId), dbName }, { jobId });
    return { jobId };
  },

  async triggerCampaignSync(userId: string, marketplaceId: string): Promise<{ jobId: string }> {
    const { dbName } = await requireDb(userId);
    const jobId = `user_campaign_sync_${userId}_${marketplaceId}_${Date.now()}`;
    await campaignSyncQueue.add('user-trigger', { userId: String(userId), dbName, marketplaceId }, { jobId });
    return { jobId };
  },

  async triggerOrderSync(userId: string, marketplaceId: string): Promise<{ jobId: string }> {
    const { dbName } = await requireDb(userId);
    const jobId = `user_order_sync_${userId}_${marketplaceId}_${Date.now()}`;
    await orderSyncQueue.add('user-trigger', { userId: String(userId), dbName, marketplaceId }, { jobId });
    return { jobId };
  },

  // ── Wave 5: Rule Management ───────────────────────────────────────────────

  getRuleDropDownData() {
    return {
      attributes: [
        { key: 'acos',                label: 'ACoS' },
        { key: 'roas',                label: 'ROAS' },
        { key: 'spends',              label: 'Spend' },
        { key: 'sales',               label: 'Sales' },
        { key: 'cpc',                 label: 'CPC' },
        { key: 'cvr',                 label: 'CVR' },
        { key: 'unit_ordered',        label: 'Units Ordered' },
        { key: 'clicks',              label: 'Clicks' },
        { key: 'impressions',         label: 'Impressions' },
        { key: 'ctr',                 label: 'CTR' },
        { key: 'ad_sales_percentage', label: 'Ad Sales %' },
        { key: 'total_sales',         label: 'Total Sales' },
        { key: 'total_orders',        label: 'Total Orders' },
        { key: 'total_acos',          label: 'Total ACoS' },
        // Inventory guard — only computed for a 'products'-scoped rule, so these
        // are gated by `scoped_attributes` below rather than offered everywhere.
        { key: 'days_of_stock',       label: 'Days of Stock Remaining' },
        { key: 'stock_qty',           label: 'Units in Stock' },
        { key: 'avg_daily_units',     label: 'Avg Units Sold / Day' },
      ],
      // Which attributes belong to one scope only. An attribute listed here is
      // offered ONLY for that scope; everything unlisted is offered for all of
      // them. Keeping the mapping here rather than in the form means the rule
      // builder can never drift into offering a metric no executor computes —
      // which would look like a rule that silently never fires.
      scoped_attributes: {
        products: ['days_of_stock', 'stock_qty', 'avg_daily_units'],
      } as Record<string, string[]>,
      operators:        ['>=', '<=', '>', '<', '='],
      rule_types:       ['bid', 'search_term', 'budget'],
      bid_change_types: ['INCREASE', 'DECREASE', 'SET_TO'],
      bid_value_types:  ['PERCENTAGE', 'FIXED'],
      budget_rule_types: ['SCHEDULE', 'PERFORMANCE'],
      schedule_types:   ['DAILY', 'WEEKLY', 'MONTHLY'],
      match_types:      ['EXACT', 'PHRASE', 'BROAD'],
    };
  },

  async listRules(userId: string, q: RuleListQuery) {
    const { dbName } = await requireDb(userId);
    const perPage = (q as any)['per-page'] ?? q.pageSize ?? 20;
    const { limit, offset, page } = buildPagination(q.page, perPage);
    const { rows, total } = await advertisingRepository.listMasterRules(
      dbName, { marketplace_id: q.marketplace_id, rule_type: q.rule_type, rule_type_not: q.rule_type_not, rule_status: q.rule_status, search: q.search, rule_mode: q.rule_mode, rule_mode_not: q.rule_mode_not },
      limit, offset,
    );

    // Last run (what it checked and changed) and next run, shown per rule on the Rule Book: a run
    // that changed nothing writes no log row, so the list was the only place to show it ran.
    const summaries = await advertisingRepository
      .ruleRunSummaries(dbName, (rows as Record<string, unknown>[]).map((r) => Number(r['id'])))
      .catch((err: Error) => {
        logger.warn(`listRules: run summaries not read: ${err.message}`);
        return new Map<number, unknown>();
      });
    const nowSec = Math.floor(Date.now() / 1000);
    const parsed = (rows as Record<string, unknown>[]).map(r => ({
      ...r,
      campaign_list:     safeJsonParse(r['campaign_list'], {}),
      asin_included:     safeJsonParse(r['asin_included'], []),
      schedule_week_days: safeJsonParse(r['schedule_week_days'], []),
      last_run_summary:  parseRunSummary(summaries.get(Number(r['id']))),
      next_run_at:       nextRuleRunAt(r, nowSec, campaignReportRuleMinute(userId, String(r['marketplace_id'] ?? ''))),
    }));

    // Stock rules: each row carries its levels as the guard reads them and the other rules
    // that watch the same products, so the list never shows a level the engine cannot use
    // and two rules pausing the same products twice are visible.
    if (q.rule_type === 'inventory' && q.marketplace_id) {
      const all = await advertisingRepository.listStockRulesWithSubs(dbName, q.marketplace_id).catch(() => []);
      const summaries = all.map((r) => ({ id: r.id, name: r.name, rule_status: r.rule_status, ...summarizeStockRule(r.subs as Record<string, unknown>[]) }));
      const same = sameScopeRules(summaries);
      const byId = new Map(summaries.map((s) => [s.id, s]));
      const dataWarning = await stockDataWarning(getTenantPoolFor(dbName), q.marketplace_id).catch(() => null);
      // The bid caps each rule's max bid bands hold right now (stock_bid_caps).
      const activeCaps = await stockBidCapRepository.activeByRule(dbName, q.marketplace_id).catch(() => new Map());
      for (const row of parsed as Record<string, unknown>[]) {
        const s = byId.get(Number(row['id']));
        if (!s) continue;
        row['stock'] = {
          pause_below_days: s.pause_below_days,
          resume_at_days: s.resume_at_days,
          same_products_as: (same.get(s.id) ?? []).map((o) => ({ id: o.id, name: o.name, rule_status: o.rule_status })),
          data_warning: dataWarning,
          max_bid_bands: s.max_bid_bands,
          active_caps: activeCaps.get(s.id) ?? [],
        };
      }
    }

    return { records: parsed, pagination: buildPaginationMeta(page, limit, total) };
  },

  async getRule(userId: string, ruleId: number) {
    const { dbName } = await requireDb(userId);
    const { master, subRules } = await advertisingRepository.getMasterRuleById(dbName, ruleId);
    if (!master) throw new Error('Rule not found');

    return {
      master_rule: {
        ...master,
        campaign_list:      safeJsonParse((master as Record<string, unknown>)['campaign_list'], {}),
        asin_included:      safeJsonParse((master as Record<string, unknown>)['asin_included'], []),
        schedule_week_days: safeJsonParse((master as Record<string, unknown>)['schedule_week_days'], []),
      },
      sub_rules: (subRules as Record<string, unknown>[]).map(parseSubRule),
    };
  },

  async createRule(userId: string, body: MasterRuleInput, opts: { take_over_campaign_ids?: string[] } = {}) {
    const { dbName } = await requireDb(userId);
    assertAdTypeSupported(body);
    await assertNoSameScopeStockRule(dbName, body, null);
    await settleRuleBookBidLever(dbName, {
      name: body.name, marketplace_id: body.marketplace_id, rule_type: body.rule_type,
      rule_status: body.rule_status ?? 'ACTIVE', rule_mode: body.rule_mode,
      subs: (body.sub_rules ?? []) as unknown as Array<Record<string, unknown>>,
    }, opts.take_over_campaign_ids);
    const masterId = await advertisingRepository.createMasterRule(dbName, {
      name:                  body.name,
      description:           buildRuleDescription(body),
      rule_type:             body.rule_type,
      rule_status:           body.rule_status ?? 'ACTIVE',
      rule_mode:             body.rule_mode,
      marketplace_id:        body.marketplace_id,
      marketplace_name:      body.marketplace_name,
      campaign_list:         assertCampaignListSize(body.campaign_list ?? {}),
      asin_included:         JSON.stringify(body.asin_included ?? []),
      schedule_type:         body.schedule_type,
      schedule_day:          body.schedule_day,
      schedule_day_name:     body.schedule_day_name,
      schedule_week_days:    JSON.stringify(body.schedule_week_days ?? []),
      schedule_week_day_index: body.schedule_week_day_index,
    });

    for (const sub of body.sub_rules ?? []) {
      await advertisingRepository.createSubRule(dbName, serializeSubRule(sub, masterId, body));
    }

    // Lifecycle emails: automation may have completed "card on file + automation on".
    void lifecycleActivationService.activationChanged(userId);
    return { id: masterId, message: 'Rule created successfully.' };
  },

  async updateRule(userId: string, ruleId: number, body: Partial<MasterRuleInput>, opts: { take_over_campaign_ids?: string[] } = {}) {
    const { dbName } = await requireDb(userId);
    const { master, subRules } = await advertisingRepository.getMasterRuleById(dbName, ruleId);
    if (!master) throw new Error('Rule not found');
    assertAdTypeSupported(body);
    const m = master as Record<string, unknown>;
    await assertNoSameScopeStockRule(dbName, {
      ...body,
      rule_type: body.rule_type ?? m['rule_type'] as MasterRuleInput['rule_type'],
      marketplace_id: body.marketplace_id ?? String(m['marketplace_id'] ?? ''),
    }, ruleId);
    // Checked as the rule will be after this save.
    await settleRuleBookBidLever(dbName, {
      id: ruleId,
      name: body.name ?? String(m['name'] ?? ''),
      marketplace_id: body.marketplace_id ?? String(m['marketplace_id'] ?? ''),
      rule_type: body.rule_type ?? m['rule_type'],
      rule_status: body.rule_status ?? m['rule_status'],
      rule_mode: body.rule_mode ?? m['rule_mode'],
      subs: (body.sub_rules?.length ? body.sub_rules : subRules) as unknown as Array<Record<string, unknown>>,
    }, opts.take_over_campaign_ids);

    await advertisingRepository.updateMasterRule(dbName, ruleId, {
      name:               body.name,
      // Only touch description when an ad type is explicitly provided (stamps the {ad_type}
      // marker). Otherwise pass undefined so updateMasterRule skips the column and never wipes
      // an existing SB/SD marker — which would silently misroute the rule to the SP executor.
      description:        body.advertising_type ? buildRuleDescription(body) : undefined,
      rule_type:          body.rule_type,
      rule_status:        body.rule_status,
      rule_mode:          body.rule_mode,
      marketplace_id:     body.marketplace_id,
      marketplace_name:   body.marketplace_name,
      campaign_list:      body.campaign_list ? assertCampaignListSize(body.campaign_list) : undefined,
      asin_included:      body.asin_included ? JSON.stringify(body.asin_included) : undefined,
      schedule_type:      body.schedule_type,
      schedule_day:       body.schedule_day,
      schedule_day_name:  body.schedule_day_name,
      schedule_week_days: body.schedule_week_days ? JSON.stringify(body.schedule_week_days) : undefined,
    });

    if (body.sub_rules?.length) {
      const masterRecord = master as Record<string, unknown>;
      const marketplaceId = String(body.marketplace_id ?? masterRecord['marketplace_id'] ?? '');
      const ruleType = String(body.rule_type ?? masterRecord['rule_type'] ?? 'bid');
      // New sub-rules first, the old ones removed only once all of them are written: deleting
      // first left a rule with nothing inside whenever a write failed.
      const keepUpTo = await advertisingRepository.maxSubRuleId(dbName, ruleId);
      try {
        for (const sub of body.sub_rules) {
          await advertisingRepository.createSubRule(dbName, serializeSubRule(sub, ruleId, {
            marketplace_id: marketplaceId,
            rule_type: ruleType as MasterRuleInput['rule_type'],
            rule_status: body.rule_status ?? (masterRecord['rule_status'] as MasterRuleInput['rule_status']),
            marketplace_name: body.marketplace_name ?? String(masterRecord['marketplace_name'] ?? ''),
          }));
        }
      } catch (err) {
        await advertisingRepository.deleteSubRulesAbove(dbName, ruleId, keepUpTo).catch(() => undefined);
        throw err;
      }
      await advertisingRepository.deleteSubRulesUpTo(dbName, ruleId, keepUpTo);
    }

    // Lifecycle emails: automation may have completed "card on file + automation on".
    void lifecycleActivationService.activationChanged(userId);
    return { message: 'Rule updated successfully.' };
  },

  async addCampaignsToRule(userId: string, ruleId: number, campaigns: Record<string, string>, opts: { take_over_campaign_ids?: string[] } = {}) {
    const { dbName } = await requireDb(userId);
    const { master, subRules } = await advertisingRepository.getMasterRuleById(dbName, ruleId);
    if (!master) throw new Error('Rule not found');
    // A switched-on AI strategy: a campaign another strategy runs is refused (409 with the
    // conflicts) unless the seller chose to move it here.
    const m = master as Record<string, unknown>;
    if (String(m['rule_mode'] ?? '') === 'AI_STRATEGY' && String(m['rule_status'] ?? '') === 'ACTIVE') {
      const { settleStrategyOverlaps } = await import('./rule-preset.service.js');
      await settleStrategyOverlaps(dbName, String(m['marketplace_id'] ?? ''), Object.keys(campaigns),
        opts.take_over_campaign_ids, String(m['name'] ?? ''), ruleId);
    } else {
      // A switched-on Rule Book bid rule: the added campaigns, as each sub-rule will read them
      // (the stored list written below), must not be in a switched-on AI strategy.
      const nextList = JSON.stringify({ ...safeJsonParse<Record<string, string>>(m['campaign_list'], {}), ...campaigns });
      await settleRuleBookBidLever(dbName, {
        id: ruleId, name: String(m['name'] ?? ''), marketplace_id: String(m['marketplace_id'] ?? ''),
        rule_type: m['rule_type'], rule_status: m['rule_status'], rule_mode: m['rule_mode'],
        subs: (subRules as Array<Record<string, unknown>>).map((sr) => ({ ...sr, campaign_list: nextList })),
      }, opts.take_over_campaign_ids, Object.keys(campaigns));
    }

    const existing: Record<string, string> = {};
    try {
      const parsed = JSON.parse((master as Record<string, unknown>)['campaign_list'] as string || '{}');
      if (typeof parsed === 'object' && parsed !== null) Object.assign(existing, parsed);
    } catch { /* ignore */ }

    const merged = { ...existing, ...campaigns };
    const mergedJson = assertCampaignListSize(merged); // reject before the merged list overflows the column

    // An AI strategy's "<preset> · N campaigns" name follows the new count.
    let rename: string | undefined;
    if (String(m['rule_mode'] ?? '') === 'AI_STRATEGY') {
      const { strategyRenameFor } = await import('./rule-preset.service.js');
      const meta = safeJsonParse<{ preset_name?: string }>(m['description'], {});
      rename = strategyRenameFor(m['name'], meta?.preset_name, Object.keys(merged).length);
    }
    await advertisingRepository.updateMasterRule(dbName, ruleId, { campaign_list: mergedJson, ...(rename ? { name: rename } : {}) });
    await advertisingRepository.updateSubRulesCampaignList(dbName, ruleId, mergedJson);

    return {
      message: `${Object.keys(campaigns).length} campaign(s) added to rule.`,
      campaign_count: Object.keys(merged).length,
    };
  },

  async deleteRule(userId: string, ruleId: number) {
    const { dbName } = await requireDb(userId);
    const { master } = await advertisingRepository.getMasterRuleById(dbName, ruleId);
    if (!master) throw new Error('Rule not found');
    await advertisingRepository.deleteMasterRule(dbName, ruleId);
    return { message: 'Rule deleted successfully.' };
  },

  async updateRuleStatus(userId: string, ruleId: number, status: string, opts: { take_over_campaign_ids?: string[] } = {}) {
    const { dbName } = await requireDb(userId);
    const { master, subRules } = await advertisingRepository.getMasterRuleById(dbName, ruleId);
    if (!master) throw new Error('Rule not found');
    if (status === 'ACTIVE') {
      const m = master as Record<string, unknown>;
      // Switching a stock rule on: its products may not be in another switched-on stock rule.
      if (m['rule_type'] === 'inventory' && m['rule_status'] !== 'ACTIVE') {
        await assertStockProductsFree(dbName, String(m['marketplace_id'] ?? ''), subRules as Array<Record<string, unknown>>, { selfId: ruleId, name: String(m['name'] ?? '') });
      }
      await settleRuleBookBidLever(dbName, {
        id: ruleId, name: String(m['name'] ?? ''), marketplace_id: String(m['marketplace_id'] ?? ''),
        rule_type: m['rule_type'], rule_status: 'ACTIVE', rule_mode: m['rule_mode'],
        subs: subRules as Array<Record<string, unknown>>,
      }, opts.take_over_campaign_ids);
    }
    await advertisingRepository.updateRuleStatus(dbName, ruleId, status);
    // Lifecycle emails: automation may have completed "card on file + automation on".
    void lifecycleActivationService.activationChanged(userId);
    return { message: `Rule status updated to ${status}.` };
  },

  // On-demand ("Run now") trigger for a single rule. Enqueues the same evaluation
  // worker the 7 AM scheduler uses, but scoped to one master rule via masterRuleId.
  // Defaults to 'dry_run' (evaluates + logs matches, changes nothing) for safety.
  async runRuleNow(userId: string, ruleId: number, mode: ExecutionMode = 'dry_run') {
    const { dbName } = await requireDb(userId);
    const { master } = await advertisingRepository.getMasterRuleById(dbName, ruleId);
    if (!master) throw new Error('Rule not found');

    const marketplaceId = String((master as Record<string, unknown>)['marketplace_id'] ?? '');
    if (!marketplaceId) throw new Error('Rule has no marketplace configured');

    const ruleType = String((master as Record<string, unknown>)['rule_type'] ?? '');
    const jobId = `user_run_rule_${userId}_${ruleId}_${mode}_${Date.now()}`;

    if (ruleType === 'search_term') {
      // Keyword harvesting is a separate worker/queue; the rule-evaluation worker does not
      // handle search_term rules, so route on-demand runs there instead.
      await keywordHarvestingQueue.add(
        'user-trigger',
        { userId: String(userId), dbName, marketplaceId, masterRuleId: ruleId, mode },
        { jobId },
      );
    } else {
      await ruleEvaluationQueue.add(
        'user-trigger',
        { userId: String(userId), dbName, marketplaceId, masterRuleId: ruleId, mode },
        { jobId },
      );
    }

    return {
      jobId,
      message: mode === 'live'
        ? 'Rule run started. Matching targets will be updated, check the Action Log shortly.'
        : 'Test run started. No changes will be applied, check the Action Log shortly.',
    };
  },

  async getAppliedRuleLogs(userId: string, q: RuleLogsQuery) {
    const { dbName } = await requireDb(userId);
    // The log modal sends the page size as `per-page` (10 by default). Honor it so
    // the server page size matches the UI's pagination; otherwise it fell back to
    // 20 and the UI (labelled 10/page) showed ~2× the real number of pages, the
    // extra ones empty.
    const { limit, offset, page } = buildPagination(q.page, q['per-page'] ?? q.pageSize ?? 10);
    const { rows, total } = await advertisingRepository.getAppliedRuleLogs(dbName, q, limit, offset);
    return { records: rows, pagination: buildPaginationMeta(page, limit, total) };
  },

  async getActionLogs(userId: string, q: ActionLogsQuery) {
    const { dbName } = await requireDb(userId);
    const rows = await advertisingRepository.getActionLogs(dbName, q);
    return rows;
  },

  async getTargetList(userId: string, marketplaceId: string) {
    const { dbName } = await requireDb(userId);
    const rows = await advertisingRepository.getTargetingList(dbName, marketplaceId);
    return rows;
  },

  /**
   * What other stock rules already watch, for the stock rule form: rules on every product,
   * each product (ASIN) and each campaign another rule is limited to. The form greys these
   * out; the save is checked again (assertNoSameScopeStockRule). `exceptId` = the rule being edited.
   */
  async stockRuleTaken(userId: string, marketplaceId: string, exceptId: number | null) {
    const { dbName } = await requireDb(userId);
    // Only rules that would refuse the save (switched on, not Autopilot's own: blocksStockRule).
    const rules = (await advertisingRepository.listStockRulesWithSubs(dbName, marketplaceId)).filter((r) => r.id !== exceptId && blocksStockRule(r));
    const all: Array<{ id: number; name: string; rule_status: string }> = [];
    const asins: Record<string, Array<{ id: number; name: string }>> = {};
    const campaigns: Record<string, Array<{ id: number; name: string }>> = {};
    const productsOf = await Promise.all(rules.map((r) => stockProductsOf(dbName, marketplaceId, r.subs as Record<string, unknown>[])));
    for (const [i, r] of rules.entries()) {
      const owner = { id: r.id, name: r.name };
      const products = productsOf[i]!;
      if (products === 'all') { all.push({ ...owner, rule_status: r.rule_status }); continue; }
      for (const a of products) (asins[a] ??= []).push(owner);
      const sub = stockRuleSub(r.subs as Record<string, unknown>[]);
      // An ASIN list wins over campaigns (the guard ignores them then), so only a campaign-scoped rule claims campaigns.
      const lists = sub ? stockScopeLists(sub) : { campaigns: [], asins: [] };
      if (!lists.asins.length) for (const c of lists.campaigns) (campaigns[c.id] ??= []).push(owner);
    }
    return { all_rules: all, asins, campaigns };
  },

  /** Advertised ASINs for the inventory-guard rule form's product picker. */
  async getAdvertisedAsinList(userId: string, marketplaceId: string) {
    const { dbName } = await requireDb(userId);
    return advertisingRepository.getAdvertisedAsinList(dbName, marketplaceId);
  },

  // ── Wave 5: Recommendation Alerts ─────────────────────────────────────────

  async getRecommendationAlerts(userId: string, q: RecommendationAlertQuery) {
    const { dbName } = await requireDb(userId);
    return advertisingRepository.getAlertCountsByType(dbName, q.marketplace_id ?? '');
  },

  async getRecommendationProductList(userId: string, q: RecommendationAlertQuery) {
    const { dbName } = await requireDb(userId);
    const page   = Number(q.page ?? 1);
    const perPage = Number((q as Record<string, unknown>)['per-page'] ?? 20);
    const limit  = perPage;
    const offset = (page - 1) * perPage;
    const alertType = q.type ?? q.alert_type ?? '';
    const { rows, total } = await advertisingRepository.listRecommendationAlerts(
      dbName,
      { marketplace_id: q.marketplace_id, alert_type: alertType, search: q.search },
      limit,
      offset,
    );
    const records = (rows as Record<string, unknown>[]).map(r => {
      const parsed = safeJsonParse(r['json_data'], null);
      return (parsed ?? r) as Record<string, unknown>;
    });
    return { records, pagination: buildPaginationMeta(page, limit, total) };
  },

  // Yields parsed alert records in fixed-size batches straight from the DB —
  // never materializes the full result set in memory, so a 1000+ row export
  // (or larger) stays bounded to one batch's worth of memory at a time.
  async *streamRecommendationAlertsForExport(
    userId: string,
    q: RecommendationAlertQuery,
  ): AsyncGenerator<Record<string, unknown>[]> {
    const { dbName } = await requireDb(userId);
    const alertType = q.type ?? q.alert_type ?? '';
    const BATCH_SIZE = 1000;
    let offset = 0;
    for (;;) {
      const { rows, total } = await advertisingRepository.listRecommendationAlerts(
        dbName,
        { marketplace_id: q.marketplace_id, alert_type: alertType, search: q.search },
        BATCH_SIZE,
        offset,
      );
      if (!rows.length) return;
      yield (rows as Record<string, unknown>[]).map(r => {
        const parsed = safeJsonParse(r['json_data'], null);
        return (parsed ?? r) as Record<string, unknown>;
      });
      offset += BATCH_SIZE;
      if (offset >= total) return;
    }
  },

  async getUnreadAlertCounts(userId: string, marketplaceId: string) {
    const { dbName } = await requireDb(userId);
    const rows = await advertisingRepository.getUnreadAlertCounts(dbName, marketplaceId);
    return (rows as Record<string, unknown>[]).map(r => ({
      alert_type: String(r['alert_type'] ?? ''),
      total:      Number(r['unread_count'] ?? 0),
      is_read:    '0',
    }));
  },

  async markAlertsRead(userId: string, q: { marketplace_id: string; alert_type?: string; alert_types?: string[] }) {
    const { dbName } = await requireDb(userId);
    const types = q.alert_types ?? (q.alert_type ? [q.alert_type] : undefined);
    await advertisingRepository.markAlertsAsRead(dbName, q.marketplace_id, types);
    return { message: 'Alerts marked as read.' };
  },

  // ── Wave 5: Campaign Health & KPI Evaluation ──────────────────────────────

  async evaluateCampaignHealth(userId: string, q: CampaignHealthQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);

    const { sp, sb, sd } = await advertisingRepository.getCampaignMetricsSnapshot(
      dbName, q.marketplace_id ?? '', start_date, end_date, q.campaign_id, q.advertising_type,
    );

    const allRows = [...sp, ...sb, ...sd] as Record<string, number>[];
    if (!allRows.length) {
      return { health: { status: 'critical', score: 0, flags: [{ metric: 'data', value: 0, status: 'critical', message: 'No data found for the given filters' }] }, recommendations: [] };
    }

    const aggregate = (key: string) => allRows.reduce((s, r) => s + Number(r[key] ?? 0), 0);
    const impressions = aggregate('impressions');
    const clicks      = aggregate('clicks');
    const orders      = aggregate('orders');
    const sales       = aggregate('sales');
    const spend       = aggregate('spend');

    const snapshot: KpiSnapshot = {
      impressions,
      clicks,
      orders,
      sales,
      spend,
      acos: spend > 0 && sales > 0 ? Math.round((spend / sales) * 10000) / 100 : 0,
      roas: spend > 0 && sales > 0 ? Math.round((sales / spend) * 100) / 100 : 0,
      cpc:  clicks > 0 ? Math.round((spend / clicks) * 100) / 100 : 0,
      ctr:  impressions > 0 ? Math.round((clicks / impressions) * 10000) / 100 : 0,
      cvr:  clicks > 0 ? Math.round((orders / clicks) * 10000) / 100 : 0,
    };

    const health = classifyCampaignHealth(snapshot);
    const recs   = prioritizeRecommendations(
      generateRecommendations(snapshot, q.campaign_id),
    );

    return { health, recommendations: recs, metrics: snapshot };
  },

  async evaluateKpis(userId: string, q: KpiEvaluationQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);

    const { sp, sb, sd } = await advertisingRepository.getCampaignMetricsSnapshot(
      dbName, q.marketplace_id ?? '', start_date, end_date, q.campaign_id, q.advertising_type,
    );

    const allRows = [...sp, ...sb, ...sd] as Record<string, number>[];
    const aggregate = (key: string) => allRows.reduce((s, r) => s + Number(r[key] ?? 0), 0);
    const impressions = aggregate('impressions');
    const clicks      = aggregate('clicks');
    const orders      = aggregate('orders');
    const sales       = aggregate('sales');
    const spend       = aggregate('spend');

    const metrics: Record<string, number> = {
      impressions,
      clicks,
      orders,
      sales,
      spend,
      acos: spend > 0 && sales > 0 ? Math.round((spend / sales) * 10000) / 100 : 0,
      roas: spend > 0 && sales > 0 ? Math.round((sales / spend) * 100) / 100 : 0,
      cpc:  clicks > 0 ? Math.round((spend / clicks) * 100) / 100 : 0,
      ctr:  impressions > 0 ? Math.round((clicks / impressions) * 10000) / 100 : 0,
      cvr:  clicks > 0 ? Math.round((orders / clicks) * 10000) / 100 : 0,
    };

    let evaluation = null;
    if (q.conditions) {
      try {
        const conditions = JSON.parse(q.conditions);
        evaluation = evaluateAllConditions(metrics, conditions);
      } catch {
        throw new Error('Invalid conditions JSON');
      }
    }

    return { metrics, evaluation };
  },

  // ── Wave 8: Campaign Mutations ─────────────────────────────────────────────

  async createCampaign(userId: string, body: CreateCampaignRequest): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);

    // Support both flat format {campaign_name, budget} and the nested format
    // the frontend actually sends: {campaign_data: {name, daily_budget, ...}, ad_groups_data: [...]}
    const raw         = body as unknown as Record<string, unknown>;
    const cd          = (raw['campaign_data'] as Record<string, unknown>) ?? raw;
    const marketplaceId = String(body.marketplace_id ?? '');

    const campaignName = String(cd['campaign_name'] ?? cd['name'] ?? body.campaign_name ?? '');
    const adType       = String(cd['campaign_ad_type'] ?? cd['ad_type'] ?? body.ad_type ?? 'SPONSORED_PRODUCTS').toUpperCase();
    const adTypeDb     = adType === 'SP'                   ? 'SPONSORED_PRODUCTS'
                       : adType === 'SB'                   ? 'SPONSORED_BRANDS'
                       : adType === 'SD'                   ? 'SPONSORED_DISPLAY'
                       : adType === 'ST'                   ? 'SPONSORED_TV'
                       : adType === 'SPONSORED_TELEVISION' ? 'SPONSORED_TV'
                       : adType;
    const budget       = Number(cd['daily_budget'] ?? cd['budget'] ?? body.budget ?? 0);
    // Was hardcoded to DAILY below, so a campaign created as "Lifetime" in the wizard was
    // silently submitted to Amazon as a daily budget. Defaults to DAILY, so callers that
    // never send it (SP/SD/TV) are unaffected.
    const budgetType   = String(cd['budget_type'] ?? body.budget_type ?? 'DAILY').toUpperCase();
    const state        = String(cd['state'] ?? body.state ?? 'ENABLED');
    const startDate    = String(cd['start_date'] ?? body.start_date ?? '');
    const endDate      = cd['end_date'] ? String(cd['end_date']) : undefined;
    const portfolioId  = String(cd['portfolio_id'] ?? body.portfolio_id ?? '') || undefined;
    const targetingType= String(cd['targeting_type'] ?? body.targeting_type ?? 'MANUAL');
    const bidStrategy  = String(cd['bidding_strategy'] ?? body.bid_strategy ?? '') || undefined;
    const isDryRun     = body.dry_run === true || body.dry_run === 'true' || body.dry_run === '1';
    const mode         = isDryRun ? 'dry_run' : 'live';
    const isSb         = adType === 'SPONSORED_BRANDS' || adType === 'SB';
    const isSd         = adType === 'SPONSORED_DISPLAY' || adType === 'SD';
    const isTv         = adType === 'SPONSORED_TV' || adType === 'SPONSORED_TELEVISION' || adType === 'ST';
    const sdStrat      = sdStrategy(cd['optimization_strategy']);
    // The seller's max bid for SD (account_max_bids), for CPC only: Reach bids are vCPM.
    // SP and SB bids are held by the Ads client itself (capBidsForAmazon).
    const sdMax        = isSd && sdCostType(sdStrat) === 'cpc'
      ? (await maxBidResolver(dbName, marketplaceId))('SD')
      : null;
    // Things the seller should know that are not failures (e.g. a TV campaign still needs its
    // video in the Amazon console). Returned with the result.
    const notes: string[] = [];

    // Sponsored Brands only. The creative (ad format, headline, brand logo, ASINs, landing
    // page) is not a campaign property in the SB v4 API — it belongs to the ad — so it is
    // read here and applied in the ad-group loop below, after the ad groups exist.
    const brandEntityId = String(cd['brand_entity_id'] ?? raw['brand_entity_id'] ?? '') || undefined;
    const campaignCreative = isSb ? extractSbCreative(cd) : undefined;

    if (!campaignName) throw new Error('campaign name is required');
    if (!marketplaceId) throw new Error('marketplace_id is required');
    if (!budget || budget <= 0) throw new Error('budget must be greater than 0');

    const history = initMutationHistory(userId, marketplaceId, mode);
    const client  = new AmazonAdvertisingClient(dbName, marketplaceId);

    // ── Campaign ──────────────────────────────────────────────────────────────
    const campPayload: Record<string, unknown> = {
      name:    campaignName,
      state,
      budget,
      budgetType,
      startDate:    startDate || new Date().toISOString().slice(0, 10).replace(/-/g, ''),
      ...(endDate   && { endDate }),
      ...(portfolioId && { portfolioId }),
    };

    // SP-specific fields (frontend sends 'SP', normalize to match)
    if (adType === 'SPONSORED_PRODUCTS' || adType === 'SP') {
      campPayload['campaignType']  = 'sponsoredProducts';
      campPayload['targetingType'] = targetingType;
      // Placement boosts at create (top / rest / product %), held at the account placement limit.
      const placements = cd['placement_adjustments'] as Record<string, unknown> | undefined;
      const adjustments: Array<{ predicate: string; percentage: number }> = [];
      if (placements && typeof placements === 'object') {
        const { placementToSend, PLACEMENT_PREDICATE } = await import('../utils/placement-cpc.util.js');
        const { maxBidRepository } = await import('../repositories/max-bid.repository.js');
        const limit = (await maxBidRepository.getLimits(dbName, marketplaceId).catch(() => null))?.max_placement_pct ?? null;
        for (const [key, predicate] of Object.entries(PLACEMENT_PREDICATE)) {
          if (placements[key] == null || placements[key] === '') continue;
          adjustments.push({ predicate, percentage: placementToSend(placements[key], limit).value });
        }
      }
      if (bidStrategy || adjustments.length) {
        campPayload['bidding'] = { ...(bidStrategy ? { strategy: bidStrategy } : {}), ...(adjustments.length ? { adjustments } : {}) };
      }
      // "Adjust reach on and off Amazon": Amazon's default is "Increase reach". Sent only once
      // the setting's shape is confirmed (utils/off-amazon.util.ts); refused otherwise rather
      // than creating the campaign with a choice the seller did not get.
      const reach = String(cd['off_amazon_reach'] ?? raw['off_amazon_reach'] ?? '');
      if (reach === 'limit' || reach === 'increase') {
        const { offAmazonSettingsFor } = await import('../utils/off-amazon.util.js');
        const settings = offAmazonSettingsFor(reach);
        if (!settings) throw new Error('Choosing off-Amazon reach is not available yet. Create the campaign, then change it in the Amazon console.');
        campPayload['offAmazonSettings'] = settings;
      }
    }

    // SD and ST have their own shapes (see utils/campaign-create.util.ts); the SP-style body
    // above was rejected by both.
    const adGroupsForShape = (raw['ad_groups_data'] as Record<string, unknown>[]) ?? [];
    if (isSd) {
      for (const k of Object.keys(campPayload)) delete campPayload[k];
      Object.assign(campPayload, toSdCampaign({
        name: campaignName, budget, state, startDate, endDate, portfolioId, strategy: sdStrat, tactic: cd['tactic'],
      }));
    } else if (isTv) {
      const hasTargets = adGroupsForShape.some((ag) => toStTargets('0', (ag['product_targeting'] as Record<string, unknown>[]) ?? []).length > 0);
      for (const k of Object.keys(campPayload)) delete campPayload[k];
      Object.assign(campPayload, toStCampaign({
        name: campaignName, budget, currency: getMarketplaceById(marketplaceId)?.currency_code ?? null,
        state, startDate, endDate, hasTargets,
      }));
    }

    // SB campaigns are scoped to a brand. Amazon rejects the create without it, so fail
    // here with a message that names the field rather than surfacing Amazon's generic 400.
    if (isSb) {
      if (!brandEntityId) {
        throw new Error('brand_entity_id is required for Sponsored Brands campaigns');
      }
      campPayload['brandEntityId'] = brandEntityId;
      // SB v4 dates are YYYY-MM-DD — confirmed against live campaigns, which report
      // startDate as "2026-02-27". The startDate fallback above emits the v2-era YYYYMMDD,
      // so normalize here rather than changing the shared fallback and altering what
      // SP/SD/TV send.
      campPayload['startDate'] = toSbDate(String(campPayload['startDate']));
      if (campPayload['endDate']) campPayload['endDate'] = toSbDate(String(campPayload['endDate']));

      // costType and goal are present on every live SB campaign on the account this was
      // built against, and absent from what we were sending — the likely source of the
      // bare INVALID_ARGUMENT the create returned. They are only defaulted, so an explicit
      // value from the caller still wins.
      campPayload['costType'] = String(cd['cost_type'] ?? 'CPC');
      campPayload['goal'] = SB_GOALS[String(cd['campaign_goal'] ?? '')] ?? 'PAGE_VISIT';
    }

    const campEvent = createAuditEvent('campaign', campaignName, 'CREATE', null, campPayload, mode);

    let campaignId: string | undefined;

    if (!isDryRun) {
      try {
        let rawResult: unknown;
        if (isSb) {
          rawResult = await client.createSBCampaign(campPayload);
        } else if (isSd) {
          rawResult = await client.createSDCampaign(campPayload);
        } else if (isTv) {
          rawResult = await client.createTVCampaign(campPayload);
        } else {
          rawResult = await client.createCampaign(campPayload);
        }
        // v3 response: { campaigns: { success: [{ campaignId }], error: [] } }
        // v2 response: [{ campaignId, code }]
        const r = rawResult as Record<string, unknown>;
        const v3obj = r['campaigns'] as Record<string, unknown> | undefined;
        const successList = (v3obj?.['success'] as Record<string, unknown>[] | undefined)
          ?? (Array.isArray(rawResult) ? (rawResult as Record<string, unknown>[]) : []);
        const errorList = (v3obj?.['error'] as Record<string, unknown>[] | undefined) ?? [];
        if (errorList.length && !successList.length) {
          const details = amazonReason(errorList[0]);
          throw new Error(`Amazon rejected campaign: ${details}`);
        }
        const first = successList[0] ?? {};
        // A flat array can be an already-normalized result (SB v4 goes through
        // normalizeCreateResponse) where a rejection is an entry with a non-SUCCESS code
        // rather than a separate error list. Read its reason instead of falling through to
        // the generic "no campaignId" message, which hides why Amazon refused.
        const firstCode = String(first['code'] ?? 'SUCCESS');
        if (firstCode !== 'SUCCESS' && !first['campaignId']) {
          throw new Error(`Amazon rejected campaign: ${amazonReason(first)}`);
        }
        campaignId = first['campaignId'] as string | undefined;
        if (!campaignId) throw new Error('Amazon did not return a campaignId, campaign may be missing required fields');
        campEvent.status    = 'applied';
        campEvent.new_value = { campaignId, ...campPayload };

        // Write the new campaign into the local DB immediately so it shows up
        // in the campaign list without waiting for the nightly sync job.
        await advertisingRepository.upsertCampaignLocal(dbName, {
          campaign_id:       campaignId,
          campaign_name:     campaignName,
          state,
          budget_amount:     budget,
          budget_type:       budgetType,
          portfolio_id:      portfolioId ?? null,
          start_date:        startDate || null,
          end_date:          endDate ?? null,
          targeting_settings: targetingType,
          marketplace_id:    marketplaceId,
          ad_type:           adTypeDb,
        }).catch((e) => logger.warn(`[createCampaign] local DB upsert failed (sync will reconcile): ${e.message}`));

        // SB campaigns get a second, SB-specific row so the creative has somewhere to
        // live. Written now (before the ads exist) so the campaign is recorded even if
        // ad-group or ad creation fails; the creative columns are filled in after the
        // ads are created below, and the upsert COALESCEs so neither write clobbers the
        // other.
        if (isSb) {
          await advertisingRepository.upsertSbCampaignsLocal(dbName, [{
            campaign_id:     campaignId,
            campaign_name:   campaignName,
            budget,
            budget_type:     budgetType,
            state,
            start_date:      startDate || null,
            portfolio_id:    portfolioId ?? null,
            brand_entity_id: brandEntityId ?? null,
            ad_format:       normalizeAdFormat(campaignCreative?.ad_format) ?? null,
            marketplace_id:  marketplaceId,
          }]).catch((e) => logger.warn(`[createCampaign] sb_campaigns_list upsert failed: ${e.message}`));
        }
      } catch (err) {
        campEvent.status = 'failed';
        campEvent.error  = err instanceof Error ? err.message : 'Amazon API error';
        throw err;
      }
    }

    history.actions.push(campEvent);

    // ── Ad groups (if provided) ────────────────────────────────────────────────
    const adGroupsData = (raw['ad_groups_data'] as Record<string, unknown>[]) ?? [];
    // Every SB ad we successfully create, so the campaign's creative can be persisted
    // once at the end rather than with a write per ad group.
    const createdSbAds: SbAdRecord[] = [];
    // Amazon's id of each ad group, in the order of ad_groups_data (null = refused), for callers
    // that add to them afterwards (Autopilot's harvest campaigns).
    const adGroupIds: Array<string | null> = [];
    if (!isDryRun && campaignId && adGroupsData.length) {
      for (const ag of adGroupsData) {
        const agName0 = String(ag['name'] ?? 'Ad Group 1');
        const agPayload: Record<string, unknown> = isSd
          ? toSdAdGroup({ campaignId, name: agName0, state: ag['state'], defaultBid: capBid(sdDefaultBid(sdStrat, ag['default_bid'], cd['cost_per_click']), sdMax), strategy: sdStrat })
          : isTv
            ? toStAdGroup({ campaignId, name: agName0, state: ag['state'], defaultBid: Number(ag['default_bid']) || undefined })
            : {
              campaignId,
              name:  agName0,
              state: String(ag['state'] ?? 'ENABLED'),
              // SB ad groups have no default bid — SB bids live on the keywords — and the v4
              // ad-group resource rejects the unknown property, so it is SP only.
              // An auto ad group with bids set per targeting group sends default_bid 0; it
              // used to become 0.02 (see autoDefaultBid).
              ...(isSb ? {} : { defaultBid: targetingType.toUpperCase() === 'AUTO'
                ? autoDefaultBid(ag['default_bid'], autoGroupChoices(ag['product_targeting']))
                : Number(ag['default_bid']) || 0.02 }),
            };

        const agEvent = createAuditEvent('ad_group', String(ag['name'] ?? ''), 'CREATE', null, agPayload, mode);
        let adGroupId: string | undefined;
        try {
          let agRaw: unknown;
          if (isSb) {
            agRaw = await client.createSBAdGroup(agPayload);
          } else if (isSd) {
            agRaw = await client.createSDAdGroup(agPayload);
          } else if (isTv) {
            agRaw = await client.createTVAdGroup(agPayload);
          } else {
            agRaw = await client.createSPAdGroup(agPayload);
          }
          // v3: { adGroups: { success: [{ adGroupId }] } } | v2: [{ adGroupId }]
          const agR = agRaw as Record<string, unknown>;
          const agSuccess = ((agR['adGroups'] as Record<string, unknown> | undefined)?.['success'] as Record<string, unknown>[] | undefined)
            ?? (Array.isArray(agRaw) ? (agRaw as Record<string, unknown>[]) : []);
          const agErrors = ((agR['adGroups'] as Record<string, unknown> | undefined)?.['error'] as Record<string, unknown>[] | undefined) ?? [];
          if (!agSuccess.length && agErrors.length) throw new Error(`Amazon rejected ad group: ${amazonReason(agErrors[0])}`);
          const agFirst = agSuccess[0] ?? {};
          // Same as the campaign create above: SB v4 returns a normalized array whose
          // rejection carries the reason in `details`, not in a separate error list.
          const agCode = String(agFirst['code'] ?? 'SUCCESS');
          if (agCode !== 'SUCCESS' && !agFirst['adGroupId']) {
            throw new Error(`Amazon rejected ad group: ${amazonReason(agFirst)}`);
          }
          adGroupId = agFirst['adGroupId'] as string | undefined;
          if (!adGroupId) throw new Error('Amazon did not return an adGroupId, ad group may be missing required fields');
          agEvent.status    = 'applied';
          agEvent.new_value = { adGroupId, ...agPayload };
        } catch (err) {
          agEvent.status = 'failed';
          agEvent.error  = err instanceof Error ? err.message : 'Amazon API error';
        }
        history.actions.push(agEvent);
        adGroupIds.push(adGroupId ?? null);

        // ── Sub-entities (only if ad group was created successfully) ──────────
        if (adGroupId) {
          const agName = String(agPayload['name'] ?? '');

          // ── Sponsored Brands ad (the creative) ──────────────────────────────
          // This is what makes the campaign show a headline, logo, products and landing
          // page. Without it Amazon accepts the campaign and ad group but the campaign
          // never serves, because an SB campaign with no ad has nothing to render.
          // A per-ad-group creative wins over the campaign-level one so a multi-ad-group
          // SB campaign can vary its ads.
          if (isSb) {
            const creative = extractSbCreative(ag) ?? campaignCreative;
            if (creative) {
              const adPayload = buildSbAdPayload({
                campaignId: campaignId!,
                adGroupId,
                creative,
                state,
                fallbackName: agName || campaignName,
              });
              const adEvent = createAuditEvent(
                'sb_ad', String(adPayload['name'] ?? agName), 'CREATE', null, adPayload, mode,
              );
              try {
                const adResp = await client.createSBAds([adPayload]);
                const first  = adResp[0];
                if (!first || first.code !== 'SUCCESS') {
                  throw new Error(first?.details ?? first?.code ?? 'Amazon rejected the Sponsored Brands ad');
                }
                adEvent.status    = 'applied';
                adEvent.new_value = { adId: first.adId, ...adPayload };
                createdSbAds.push({
                  ...mapAmazonSbAd(adPayload),
                  ad_id:       first.adId,
                  ad_group_id: adGroupId,
                });
              } catch (err) {
                adEvent.status = 'failed';
                adEvent.error  = err instanceof Error ? err.message : 'Amazon SB ads API error';
                logger.warn(`[createCampaign] SB ad creation failed: ${adEvent.error}`);
              }
              history.actions.push(adEvent);
            } else {
              logger.warn(
                `[createCampaign] SB ad group ${adGroupId} created without a creative, ` +
                'the campaign will not serve until an ad is added',
              );
            }
          }

          // Keywords
          const kwList = (isSd || isTv) ? [] : (ag['keyword_targeting'] as Record<string, unknown>[]) ?? [];
          if ((isSd || isTv) && ((ag['keyword_targeting'] as unknown[])?.length)) {
            notes.push(`${isSd ? 'Sponsored Display' : 'Sponsored TV'} has no keyword targeting; the keywords were not added.`);
          }
          if (kwList.length) {
            const kwItems = kwList
              .map(k => ({
                campaign_id:  campaignId!,
                ad_group_id:  adGroupId!,
                keyword_text: String(k['keyword'] ?? k['keyword_text'] ?? ''),
                match_type:   String(k['match_type'] ?? 'EXACT').toUpperCase() as 'EXACT' | 'PHRASE' | 'BROAD',
                bid:          Number(k['bid'] ?? k['suggested_bid'] ?? 0.02),
                state:        'ENABLED' as const,
              }))
              .filter(k => k.keyword_text);
            if (kwItems.length) {
              try {
                // SB keywords are a distinct Amazon resource — POST /sp/keywords rejects an
                // SB campaign id — so they must not go through the SP create.
                const kwResp = (isSb
                  ? await client.createSBKeywords(kwItems)
                  : await client.createKeywords(kwItems)) as unknown as Record<string, unknown>[];
                for (let i = 0; i < kwItems.length; i++) {
                  const r = kwResp[i] ?? {};
                  const kwId = String(r['keywordId'] ?? '');
                  if (kwId && String(r['code'] ?? '') === 'SUCCESS') {
                    await advertisingRepository.upsertKeywordLocal(dbName, {
                      keyword_id:        kwId,
                      keyword:           kwItems[i].keyword_text,
                      match_type:        kwItems[i].match_type,
                      keyword_bid:       kwItems[i].bid ?? 0.02,
                      ad_group_id:       adGroupId!,
                      ad_group_name:     agName,
                      campaign_id:       campaignId!,
                      campaign_name:     campaignName,
                      campaign_type:     adTypeDb,
                      ad_keyword_status: 'ENABLED',
                      marketplace_id:    marketplaceId,
                    }).catch(() => null);
                  }
                }
                const kwOk = kwItems.filter((_k, idx) => String((kwResp[idx] ?? {})['code'] ?? '') === 'SUCCESS').length;
                history.actions.push(countEvent('keyword', `${campaignId}/${adGroupId}`, 'CREATE', kwItems.length, kwOk,
                  kwResp.find((r) => String(r?.['code'] ?? '') !== 'SUCCESS'), mode));
              } catch (err) {
                logger.warn(`[createCampaign] keyword creation failed: ${err instanceof Error ? err.message : String(err)}`);
                history.actions.push(countEvent('keyword', `${campaignId}/${adGroupId}`, 'CREATE', kwItems.length, 0,
                  { details: err instanceof Error ? err.message : String(err) }, mode));
              }
            }
          }

          // Product targets (manual campaigns — items with expression_type + expression_value).
          // SP/SD only: /sp/targets rejects an SB ad group, and the SB targets endpoint is
          // the one this codebase has never been able to get a working media type for
          // (see the note on bulkUpdateSbTargetBids). Skipping with a warning beats issuing
          // a call that is guaranteed to fail.
          if (isSd) {
            const sdTargets = toSdTargets(adGroupId, (ag['product_targeting'] as Array<Record<string, unknown>>) ?? [])
              .map((t) => (t['bid'] != null ? { ...t, bid: capBid(Number(t['bid']), sdMax) } : t));
            const res = await client.createSDTargets(sdTargets).catch((e: Error) => [{ code: 'ERROR', details: e.message }] as AdApiUpdateResponse[]);
            history.actions.push(countEvent('target', `${campaignId}/${adGroupId}`, 'CREATE', sdTargets.length,
              res.filter((r) => r?.code === 'SUCCESS').length, res.find((r) => r?.code !== 'SUCCESS'), mode));
            if (!((ag['product_targeting'] as unknown[])?.length)) notes.push('No targets were chosen, so the ad group targets "similar products" (Amazon\'s contextual default).');
          }
          if (isTv) {
            const picked = (ag['product_targeting'] as Array<Record<string, unknown>>) ?? [];
            const stTargets = toStTargets(adGroupId, picked);
            if (picked.length > stTargets.length) notes.push('Sponsored TV targets content genres only; product and category targets were left out.');
            if (stTargets.length) {
              const res = await client.createSTTargets(stTargets).catch((e: Error) => [{ code: 'ERROR', details: e.message }] as AdApiUpdateResponse[]);
              history.actions.push(countEvent('target', `${campaignId}/${adGroupId}`, 'CREATE', stTargets.length,
                res.filter((r) => r?.code === 'SUCCESS').length, res.find((r) => r?.code !== 'SUCCESS'), mode));
            }
          }
          const ptList = (isSb || isSd || isTv) ? [] : (ag['product_targeting'] as Record<string, unknown>[]) ?? [];
          if (isSb && ((ag['product_targeting'] as unknown[])?.length)) {
            logger.warn(`[createCampaign] SB product targeting is not supported - ${(ag['product_targeting'] as unknown[]).length} target(s) skipped for ad group ${adGroupId}`);
          }
          const manualTargets = ptList.filter(t => t['expression_type'] && t['expression_value']);
          if (manualTargets.length) {
            const categoryTargets = manualTargets
              .filter(t => String(t['expression_type']).toUpperCase() === 'ASIN_CATEGORY_SAME_AS')
              .map(t => ({
                campaign_id: campaignId!,
                ad_group_id: adGroupId!,
                category_id: String(t['expression_value']),
                bid:         Number(t['bid'] ?? 0.02),
                state:       'ENABLED' as const,
              }));
            const asinTargets = manualTargets
              .filter(t => String(t['expression_type']).toUpperCase() !== 'ASIN_CATEGORY_SAME_AS')
              .map(t => ({
                campaign_id:     campaignId!,
                ad_group_id:     adGroupId!,
                expression_type: String(t['expression_type']),
                value:           String(t['expression_value']),
                bid:             Number(t['bid'] ?? 0.02),
                state:           'ENABLED' as const,
              }));
            if (categoryTargets.length) {
              const res = await client.createCategoryTargets(categoryTargets).catch((e: Error) => [{ code: 'ERROR', details: e.message }] as AdApiUpdateResponse[]);
              history.actions.push(countEvent('target', `${campaignId}/${adGroupId}`, 'CREATE', categoryTargets.length,
                res.filter((r) => r?.code === 'SUCCESS').length, res.find((r) => r?.code !== 'SUCCESS'), mode));
            }
            if (asinTargets.length) {
              const res = await client.createProductTargets(asinTargets).catch((e: Error) => [{ code: 'ERROR', details: e.message }] as AdApiUpdateResponse[]);
              history.actions.push(countEvent('target', `${campaignId}/${adGroupId}`, 'CREATE', asinTargets.length,
                res.filter((r) => r?.code === 'SUCCESS').length, res.find((r) => r?.code !== 'SUCCESS'), mode));
            }
          }

          // SP AUTO: the four targeting groups (close / loose match, substitutes, complements)
          // are created by Amazon with the ad group and cannot be created by us (SP v3 spec), so
          // the wizard's per-group bids and on/off are applied to them here. They used to be
          // dropped: every group bid the 2p default (Sleep Mate).
          const autoGroups = !isSb && !isSd && !isTv && targetingType.toUpperCase() === 'AUTO'
            ? autoGroupChoices(ag['product_targeting']) : [];
          if (autoGroups.length) {
            try {
              let listed = await client.listSpTargetsInAdGroup(adGroupId);
              if (!listed.length) { await new Promise((r) => setTimeout(r, 2000)); listed = await client.listSpTargetsInAdGroup(adGroupId); }
              const { bids, states, missing } = autoGroupUpdates(autoGroups, listed);
              const res = [
                ...(bids.length ? await client.bulkUpdateSpTargetBids(bids) : []),
                ...(states.length ? await client.bulkUpdateSpTargetStates(states) : []),
              ];
              const total = bids.length + states.length;
              if (total) {
                history.actions.push(countEvent('target', `${campaignId}/${adGroupId}`, 'UPDATE', total,
                  res.filter((r) => String(r?.code ?? '').toUpperCase() === 'SUCCESS').length, res.find((r) => String(r?.code ?? '').toUpperCase() !== 'SUCCESS'), mode));
              }
              if (missing.length) notes.push(`Amazon had not created these automatic targeting groups yet, so their bids were not set: ${missing.join(', ').toLowerCase().replace(/_/g, ' ')}. Set them on the ad group page.`);
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              logger.warn(`[createCampaign] auto targeting group bids failed ad group ${adGroupId}: ${msg}`);
              history.actions.push(countEvent('target', `${campaignId}/${adGroupId}`, 'UPDATE', autoGroups.length, 0, { details: msg }, mode));
            }
          }

          // Product ads. SB has no product-ad resource at all — an SB ad's products live in
          // its creative (`asins`), which is handled by the SB ad creation above.
          if (isTv) {
            const video = (ag['video_asset'] ?? cd['video_asset']) as { asset_id?: string; version_id?: string } | undefined;
            const landing = ((ag['product_ads'] as Array<Record<string, unknown>>) ?? []).find((p) => p['sku'] || p['asin']);
            if (video?.asset_id && video.version_id) {
              // Sellers land on a SKU (SKU_DP); ASIN_DP is refused for them ("Invalid landing
              // page type", verified live), and an ad with no landing page is refused too.
              if (landing) {
                const lp = landing['sku']
                  ? { landingPageType: 'SKU_DP', landingPageValue: String(landing['sku']) }
                  : { landingPageType: 'ASIN_DP', landingPageValue: String(landing['asin']) };
                const adRes = await client.createSTAds([{ adGroupId: String(adGroupId), adName: `${campaignName} ad`.slice(0, 128), state: 'ENABLED', ...lp }])
                  .catch((e: Error) => [{ code: 'ERROR', details: e.message }] as AdApiUpdateResponse[]);
                history.actions.push(countEvent('product_ad', `${campaignId}/${adGroupId}`, 'CREATE_TV_AD', 1, adRes.filter((r) => r?.code === 'SUCCESS').length, adRes.find((r) => r?.code !== 'SUCCESS'), mode));
              } else {
                notes.push('No product was chosen, so the TV ad has no product page to send shoppers to. Add one in the Amazon Ads console.');
              }
              // The video is attached to the ad group (verified live: it works with or without the ad).
              const crRes = await client.createSTCreatives([{ adGroupId: String(adGroupId), assetId: video.asset_id, assetVersion: video.version_id }])
                .catch((e: Error) => [{ code: 'ERROR', details: e.message }] as AdApiUpdateResponse[]);
              history.actions.push(countEvent('product_ad', `${campaignId}/${adGroupId}`, 'CREATE_TV_VIDEO', 1, crRes.filter((r) => r?.code === 'SUCCESS').length, crRes.find((r) => r?.code !== 'SUCCESS'), mode));
              if (crRes[0]?.code === 'SUCCESS') notes.push('Amazon reviews the video before the ad can run; that usually takes up to a few days.');
            } else {
              notes.push('Sponsored TV ads need a video. Add one in this wizard (or in the Amazon Ads console); until then the campaign does not serve.');
            }
          }
          if (isSd) {
            const sdAds = ((ag['product_ads'] as Array<Record<string, unknown>>) ?? [])
              .map((p) => toSdProductAd(campaignId!, adGroupId!, { sku: p['sku'], asin: p['asin'] }))
              .filter((x): x is Record<string, unknown> => x !== null);
            if (sdAds.length) {
              const res = await client.createSDProductAds(sdAds).catch((e: Error) => [{ code: 'ERROR', details: e.message }] as AdApiUpdateResponse[]);
              history.actions.push(countEvent('product_ad', `${campaignId}/${adGroupId}`, 'CREATE', sdAds.length,
                res.filter((r) => r?.code === 'SUCCESS').length, res.find((r) => r?.code !== 'SUCCESS'), mode));
            } else {
              notes.push('No products were chosen, so the Sponsored Display ad group has no ads and will not serve.');
            }
          }
          const productAds = (isSb || isSd || isTv) ? [] : (ag['product_ads'] as Record<string, unknown>[]) ?? [];
          const adItems = productAds
            .filter(p => p['asin'] || p['sku'])
            .map(p => ({
              campaign_id: campaignId!,
              ad_group_id: adGroupId!,
              asin:        String(p['asin'] ?? ''),
              sku:         String(p['sku']  ?? ''),
              state:       String(p['state'] ?? 'ENABLED'),
            }));
          if (adItems.length) {
            const paEvent = createAuditEvent(
              'product_ad',
              `${campaignId}/${adGroupId}`,
              'CREATE',
              null,
              { count: adItems.length },
              mode,
            );
            try {
              // Amazon answers per product: count what it accepted instead of assuming all.
              const res = await client.createProductAds(adItems);
              const created = res.filter((r) => r.code === 'SUCCESS').length;
              const rejected = res.filter((r) => r.code !== 'SUCCESS');
              paEvent.status    = created === 0 && rejected.length ? 'failed' : 'applied';
              paEvent.new_value = { count: adItems.length, created, failed: rejected.length };
              if (rejected.length) {
                paEvent.error = `${rejected.length} of ${adItems.length} products not added: ${rejected[0]?.details ?? rejected[0]?.code ?? 'Amazon refused them'}`;
                logger.warn(`[createCampaign] product ads: ${paEvent.error}`);
              }
            } catch (err) {
              paEvent.status = 'failed';
              paEvent.error  = err instanceof Error ? err.message : 'Amazon product ads API error';
              logger.warn(`[createCampaign] product ads failed: ${paEvent.error}`);
            }
            history.actions.push(paEvent);
          }

          // Negative keywords
          // SP/SD only — createNegativeKeywords posts to /sp/negativeKeywords.
          const negKwList = (isSb || isSd || isTv) ? [] : (ag['negative_keyword_targeting'] as Record<string, unknown>[]) ?? [];
          const negItems = negKwList
            .map(k => ({
              campaign_id:  campaignId!,
              // level 'campaign' blocks the term in every ad group of the campaign.
              ...(String(k['level'] ?? '').toLowerCase() === 'campaign' ? {} : { ad_group_id: adGroupId! }),
              keyword_text: String(k['keyword_text'] ?? k['keyword'] ?? ''),
              match_type:   String(k['match_type'] ?? 'NEGATIVE_EXACT') as 'NEGATIVE_EXACT' | 'NEGATIVE_PHRASE',
            }))
            .filter(k => k.keyword_text);
          if (negItems.length) {
            const res = await client.createNegativeKeywords(negItems).catch((e: Error) => [{ code: 'ERROR', details: e.message }] as AdApiUpdateResponse[]);
            history.actions.push(countEvent('keyword', `${campaignId}/${adGroupId}`, 'CREATE_NEGATIVE', negItems.length,
              res.filter((r) => r?.code === 'SUCCESS').length, res.find((r) => r?.code !== 'SUCCESS'), mode));
          }
        }
      }
    }

    // Persist the SB creative once, now that every ad is known. Best-effort: the campaign
    // and its ads already exist on Amazon at this point, and the daily sync re-reads them,
    // so a local write failure must not turn a successful launch into an error response.
    if (isSb && campaignId && createdSbAds.length) {
      const summary = summarizeSbAds(createdSbAds);
      await advertisingRepository.upsertSbCampaignsLocal(dbName, [{
        campaign_id:    campaignId,
        marketplace_id: marketplaceId,
        ...summary,
      }]).catch((e) => logger.warn(`[createCampaign] sb_campaigns_list creative upsert failed: ${e.message}`));
    }

    const summary = formatMutationSummary(finalizeMutationHistory(history));
    // A new campaign: the "products with no campaign" popup must not keep naming its products.
    if (campaignId && !isDryRun) unadvertisedProductsService.forget(dbName, marketplaceId);
    return { ...summary, campaign_id: campaignId ?? null, ad_group_ids: adGroupIds, ...(notes.length ? { notes: [...new Set(notes)] } : {}) } as unknown as MutationResult;
  },

  // ── Sponsored Brands creative ──────────────────────────────────────────────

  /**
   * Read one SB campaign's creative.
   *
   * Prefers the row the daily sync maintains, but falls back to a live Amazon read when
   * that row has no creative yet — a campaign created minutes ago, or a tenant whose first
   * SB ads sync has not run. The live result is persisted on the way out so the fallback
   * costs one API call, not one per page view.
   */
  async getSbCreative(userId: string, q: SbCreativeQuery): Promise<{
    campaign_id: string;
    campaign_name: string | null;
    ad_format: string | null;
    brand_entity_id: string | null;
    landing_page: unknown;
    ads: SbAdRecord[];
    source: 'local' | 'amazon';
  }> {
    const { dbName } = await requireDb(userId);
    if (!q.campaign_id) throw new Error('campaign_id is required');
    if (!q.marketplace_id) throw new Error('marketplace_id is required');

    const row = await advertisingRepository.getSbCampaignCreative(dbName, q.marketplace_id, q.campaign_id);
    let ads = parseJsonColumn<SbAdRecord[]>(row?.['creative']) ?? [];
    let source: 'local' | 'amazon' = 'local';

    if (!ads.length) {
      const client = new AmazonAdvertisingClient(dbName, q.marketplace_id);
      const live = await client.listSbAds([q.campaign_id])
        .catch((e: Error) => {
          logger.warn(`[getSbCreative] live SB ads fetch failed campaignId=${q.campaign_id}: ${e.message}`);
          return [] as Record<string, unknown>[];
        });
      if (live.length) {
        ads = live.map(mapAmazonSbAd);
        source = 'amazon';
        await advertisingRepository.upsertSbCampaignsLocal(dbName, [{
          campaign_id:    q.campaign_id,
          marketplace_id: q.marketplace_id,
          ...summarizeSbAds(ads),
        }]).catch((e) => logger.warn(`[getSbCreative] sb_campaigns_list upsert failed: ${e.message}`));
      }
    }

    return {
      campaign_id:     q.campaign_id,
      campaign_name:   (row?.['campaign_name'] as string | null) ?? null,
      ad_format:       (row?.['ad_format'] as string | null) ?? ads[0]?.ad_format ?? null,
      brand_entity_id: (row?.['brand_entity_id'] as string | null) ?? null,
      landing_page:    parseJsonColumn(row?.['landing_page']) ?? ads[0]?.landing_page ?? null,
      ads,
      source,
    };
  },

  /**
   * Push a creative edit to Amazon, then re-read the campaign's ads and store the result.
   *
   * The re-read (rather than trusting our own payload) is deliberate: Amazon normalizes and
   * occasionally rejects individual creative fields while still returning success for the
   * ad, so writing back what we sent would leave the UI showing a value the ad does not have.
   */
  async updateSbCreative(userId: string, body: UpdateSbCreativeRequest): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);
    if (!body.campaign_id) throw new Error('campaign_id is required');
    if (!body.ad_id) throw new Error('ad_id is required');
    if (!body.marketplace_id) throw new Error('marketplace_id is required');

    const isDryRun = body.dry_run === true || body.dry_run === 'true' || body.dry_run === '1';
    const mode: ExecutionMode = isDryRun ? 'dry_run' : 'live';
    const history = initMutationHistory(userId, body.marketplace_id, mode);

    const creative: Record<string, unknown> = {
      ...(body.brand_name          !== undefined && { brandName: body.brand_name }),
      ...(body.headline            !== undefined && { headline: body.headline }),
      ...(body.brand_logo_asset_id !== undefined && { brandLogoAssetID: body.brand_logo_asset_id }),
    };
    const asins = toStringList(body.asins);
    if (asins) creative['asins'] = asins;

    const landingPage: Record<string, unknown> = {};
    if (body.landing_page) {
      const pageType = normalizeLandingPageType(body.landing_page.page_type);
      const lpAsins  = toStringList(body.landing_page.asins);
      if (pageType) landingPage['pageType'] = pageType;
      if (body.landing_page.url) landingPage['url'] = body.landing_page.url;
      if (lpAsins) landingPage['asins'] = lpAsins;
    }

    const payload: Record<string, unknown> = {
      adId: String(body.ad_id),
      ...(body.ad_name !== undefined && { name: body.ad_name }),
      ...(body.state   !== undefined && { state: String(body.state).toUpperCase() }),
      ...(Object.keys(creative).length    > 0 && { creative }),
      ...(Object.keys(landingPage).length > 0 && { landingPage }),
    };

    // adId alone is not a change — reject rather than issuing a no-op write to Amazon.
    if (Object.keys(payload).length === 1) throw new Error('No creative fields to update');

    const event = createAuditEvent('sb_ad', String(body.ad_id), 'UPDATE', null, payload, mode);

    if (!isDryRun) {
      const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
      try {
        const resp  = await client.updateSBAds([payload]);
        const first = resp[0];
        if (!first || first.code !== 'SUCCESS') {
          throw new Error(first?.details ?? first?.code ?? 'Amazon rejected the creative update');
        }
        event.status    = 'applied';
        event.new_value = payload;

        const live = await client.listSbAds([body.campaign_id]).catch(() => [] as Record<string, unknown>[]);
        if (live.length) {
          await advertisingRepository.upsertSbCampaignsLocal(dbName, [{
            campaign_id:    body.campaign_id,
            marketplace_id: body.marketplace_id,
            ...summarizeSbAds(live.map(mapAmazonSbAd)),
          }]).catch((e) => logger.warn(`[updateSbCreative] sb_campaigns_list upsert failed: ${e.message}`));
        }
      } catch (err) {
        event.status = 'failed';
        event.error  = err instanceof Error ? err.message : 'Amazon SB ads API error';
        history.actions.push(event);
        throw err;
      }
    }

    history.actions.push(event);
    return formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult;
  },

  async updateCampaign(userId: string, body: UpdateCampaignRequest, opts: { source?: ChangeSource } = {}): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);
    const isDryRun = body.dry_run === true || body.dry_run === 'true' || body.dry_run === '1';
    const mode = isDryRun ? 'dry_run' : 'live';
    const history = initMutationHistory(userId, body.marketplace_id, mode);

    const validation = validateCampaignMutation({
      campaign_id: body.campaign_id,
      state:  body.state,
      budget: body.budget,
    });
    if (!validation.valid) throw new Error(validation.errors.join('; '));

    const payload: CampaignUpdatePayload = {
      campaignId: body.campaign_id,
      ...(body.campaign_name !== undefined && { name: body.campaign_name }),
      ...(body.state         !== undefined && { state: body.state }),
      ...(body.budget        !== undefined && { budget: { budgetType: body.budget_type ?? 'DAILY', budget: body.budget } }),
      ...(body.end_date      !== undefined && { endDate: body.end_date }),
      ...(body.portfolio_id  !== undefined && { portfolioId: body.portfolio_id }),
    };

    // Build bidding object when strategy or placement adjustments are provided
    if (body.bid_strategy || body.top_of_search_placement !== undefined || body.product_pages_placement !== undefined) {
      const adjustments: Array<{ predicate: string; percentage: number }> = [];
      if (body.top_of_search_placement !== undefined) {
        adjustments.push({ predicate: 'PLACEMENT_TOP', percentage: Number(body.top_of_search_placement) });
      }
      if (body.product_pages_placement !== undefined) {
        adjustments.push({ predicate: 'PLACEMENT_PRODUCT_PAGE', percentage: Number(body.product_pages_placement) });
      }
      payload.bidding = {
        ...(body.bid_strategy && { strategy: body.bid_strategy }),
        ...(adjustments.length && { adjustments }),
      };
    }

    const auditPayload: Record<string, unknown> = { ...payload };
    const event = createAuditEvent('campaign', body.campaign_id, 'UPDATE', null, auditPayload, mode);

    if (!isDryRun) {
      try {
        const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
        const before = (await changeEventRepository
          .campaigns(dbName, body.marketplace_id, [body.campaign_id]).catch(() => new Map()))
          .get(body.campaign_id);
        const result = await client.updateCampaign(payload);
        console.log('[updateCampaign] Amazon response:', JSON.stringify(result));
        const successItems = (result as AdApiUpdateResponse[]).filter((r: AdApiUpdateResponse) => r.code === 'SUCCESS');
        if (successItems.length > 0) {
          event.status = 'applied';
          event.new_value = { ...payload, api_result: result };
          changeEventService.recordInBackground(dbName, campaignChanges(
            body.marketplace_id, body.campaign_id, { state: body.state, budget: body.budget, name: body.campaign_name }, before, opts.source ?? 'you',
          ));
          const sentPlacements = ((payload.bidding as { adjustments?: Array<{ predicate: string; percentage: number }> } | undefined)?.adjustments) ?? [];
          if (sentPlacements.length) await recordPlacementChanges(dbName, body.marketplace_id, body.campaign_id, sentPlacements, opts.source ?? 'you');
          if (body.campaign_name) {
            // The list shows the new name straight away instead of after the nightly sync.
            await (await import('../lib/tenant-db.js')).getTenantPool(dbName).query(
              'UPDATE all_campaign_list SET campaign_name = ? WHERE campaign_id = ? AND marketplace_id = ?',
              [body.campaign_name, body.campaign_id, body.marketplace_id],
            ).catch(() => undefined);
          }
          // Write confirmed state change to DB
          if (body.state) {
            try {
              await advertisingRepository.bulkUpdateCampaignStates(dbName, [{
                campaign_id: body.campaign_id,
                state: body.state,
              }]);
            } catch { /* non-fatal, sync worker will reconcile */ }
          }
        } else {
          // Amazon returned a non-SUCCESS code (e.g. INVALID_ARGUMENT, NOT_FOUND)
          event.status = 'failed';
          event.error = (result as any)?.[0]?.details || (result as any)?.[0]?.code || 'Amazon did not confirm success';
          console.warn('[updateCampaign] Amazon non-success:', JSON.stringify(result));
        }
      } catch (err) {
        event.status = 'failed';
        event.error = err instanceof Error ? err.message : 'Amazon API error';
        console.error('[updateCampaign] Amazon call threw:', err);
      }
    }

    history.actions.push(event);
    return formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult;
  },

  async bulkUpdateCampaigns(userId: string, body: BulkCampaignUpdateRequest): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);
    const isDryRun = body.dry_run === true || body.dry_run === 'true' || body.dry_run === '1';
    const mode = isDryRun ? 'dry_run' : 'live';
    const history = initMutationHistory(userId, body.marketplace_id, mode);

    const validation = validateBulkCampaignMutation(
      body.campaigns as unknown as Record<string, unknown>[],
    );
    if (!validation.valid) throw new Error(validation.errors.join('; '));

    const payloads: CampaignUpdatePayload[] = body.campaigns.map(c => ({
      campaignId: c.campaign_id,
      ...(c.state  !== undefined && { state: c.state }),
      ...(c.budget !== undefined && { budget: { budgetType: c.budget_type ?? 'DAILY', budget: c.budget } }),
      ...(c.end_date !== undefined && c.end_date !== null && c.end_date !== '' && { endDate: c.end_date }),
      ...(c.portfolio_id !== undefined && { portfolioId: c.portfolio_id === '' ? null : c.portfolio_id }),
    }));

    if (!isDryRun) {
      // Look up ad_type for each campaign so we can route to the right Amazon endpoint
      const adTypeMap = new Map<string, string>();
      try {
        const adTypeRows = await advertisingRepository.getCampaignAdTypes(
          dbName, body.campaigns.map(c => c.campaign_id),
        );
        for (const row of adTypeRows) adTypeMap.set(row.campaign_id, row.ad_type);
      } catch { /* fall through, will default to SP */ }

      // Group payloads by ad_type
      const groups: Record<string, Array<{ idx: number; payload: typeof payloads[0] }>> = {};
      for (let i = 0; i < body.campaigns.length; i++) {
        const adType = adTypeMap.get(body.campaigns[i]!.campaign_id) ?? 'SPONSORED_PRODUCTS';
        (groups[adType] ??= []).push({ idx: i, payload: payloads[i]! });
      }

      // Results indexed by original array position
      const resultMap = new Map<number, AdApiUpdateResponse | null>();

      const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);

      for (const [adType, items] of Object.entries(groups)) {
        try {
          const groupPayloads = items.map(x => x.payload);
          let results: AdApiUpdateResponse[];
          if (adType === 'SPONSORED_BRANDS') {
            results = await client.bulkUpdateSBCampaigns(groupPayloads);
          } else if (adType === 'SPONSORED_DISPLAY') {
            results = await client.bulkUpdateSDCampaigns(groupPayloads);
          } else if (adType === 'SPONSORED_TV' || adType === 'MULTIMEDIA') {
            results = await client.bulkUpdateTVCampaigns(groupPayloads);
          } else {
            // SPONSORED_PRODUCTS and anything else → SP v3
            results = await client.bulkUpdateSPCampaigns(groupPayloads);
          }
          // Successes come first and errors after, so a position is not a campaign: match by
          // id, then by the index Amazon gives errors, and by position only for a bare array.
          const byId = new Map(results.filter(r => r?.campaignId != null).map(r => [String(r.campaignId), r]));
          const byIndex = new Map(results.filter(r => typeof r?.index === 'number').map(r => [r.index as number, r]));
          const used = new Set<AdApiUpdateResponse>();
          const unmatched: Array<typeof items[number]> = [];
          items.forEach((x, j) => {
            const id = String(x.payload.campaignId ?? '');
            const r = byId.get(id) ?? byIndex.get(j);
            if (r && !used.has(r)) { used.add(r); resultMap.set(x.idx, r); } else unmatched.push(x);
          });
          // Whatever is left (an error with neither id nor index) goes to the rest in order,
          // so a refusal is never read as a success.
          const rest = results.filter(r => r && !used.has(r));
          unmatched.forEach((x, k) => resultMap.set(x.idx, rest[k] ?? null));
        } catch (err) {
          items.forEach(x => resultMap.set(x.idx, { code: 'ERROR', details: err instanceof Error ? err.message : 'Amazon API error' }));
        }
      }

      const beforeCampaigns = await changeEventRepository
        .campaigns(dbName, body.marketplace_id, body.campaigns.map(c => c.campaign_id))
        .catch(() => new Map());
      const historyRows: ChangeEventInput[] = [];
      const successfulUpdates: Array<{ campaign_id: string; state: string }> = [];
      for (let i = 0; i < body.campaigns.length; i++) {
        const apiResult = resultMap.get(i) ?? null;
        const amazonOk = !apiResult || String(apiResult.code).toUpperCase() === 'SUCCESS';
        const event = createAuditEvent(
          'campaign', body.campaigns[i]!.campaign_id, 'BULK_UPDATE', null,
          { ...payloads[i]!, api_result: apiResult }, mode,
        );
        if (!amazonOk) {
          event.status = 'failed';
          event.error = apiResult?.details ?? apiResult?.code ?? 'Amazon rejected the update';
        }
        history.actions.push(event);
        // A missing result is read as success above (legacy shape); History is stricter and
        // records only what Amazon explicitly confirmed.
        if (apiResult && String(apiResult.code).toUpperCase() === 'SUCCESS') {
          const c = body.campaigns[i]!;
          historyRows.push(...campaignChanges(
            body.marketplace_id, c.campaign_id, { state: c.state, budget: c.budget },
            beforeCampaigns.get(c.campaign_id),
          ));
        }
        if (amazonOk && body.campaigns[i]!.state) {
          successfulUpdates.push({ campaign_id: body.campaigns[i]!.campaign_id, state: body.campaigns[i]!.state! });
        }
      }
      if (successfulUpdates.length) {
        await advertisingRepository.bulkUpdateCampaignStates(dbName, successfulUpdates);
      }
      changeEventService.recordInBackground(dbName, historyRows);
    } else {
      for (const c of body.campaigns) {
        history.actions.push(createAuditEvent('campaign', c.campaign_id, 'BULK_UPDATE', null, c as unknown as Record<string, unknown>, mode));
      }
    }

    return formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult;
  },

  // ── Wave 8: Placements ─────────────────────────────────────────────────────

  async getCampaignPlacements(userId: string, q: CampaignPlacementQuery) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, q.marketplace_id);
    const data = await client.getCampaignBidding(q.campaign_id);
    return data;
  },

  /**
   * Adds each SP campaign's "Adjust reach on and off Amazon" (as campaign-sync last read it;
   * null = not read yet) to campaign list rows, and whether it can be changed from Bid Bison.
   * A separate, failure-safe read: the list never breaks on a tenant without the column yet.
   */
  async withOffAmazonReach<T extends { records?: Array<Record<string, unknown>> }>(userId: string, marketplaceId: string, data: T): Promise<T & { off_amazon_writable: boolean }> {
    const { offAmazonReachOf, offAmazonWritable } = await import('../utils/off-amazon.util.js');
    const ids = (data.records ?? []).map((r) => String(r['campaign_id'] ?? '')).filter(Boolean);
    const byId = new Map<string, string | null>();
    if (ids.length && marketplaceId) {
      const { dbName } = await requireDb(userId);
      const [rows] = await (await import('../lib/tenant-db.js')).getTenantPool(dbName).query<RowDataPacket[]>(
        `SELECT campaign_id, off_amazon_settings FROM all_campaign_list WHERE marketplace_id = ? AND campaign_id IN (?) AND off_amazon_settings IS NOT NULL`,
        [marketplaceId, ids],
      ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
      for (const r of rows as RowDataPacket[]) byId.set(String(r['campaign_id']), offAmazonReachOf(r['off_amazon_settings']));
    }
    const records = (data.records ?? []).map((r) => ({ ...r, off_amazon_reach: byId.get(String(r['campaign_id'] ?? '')) ?? null }));
    return { ...data, records, off_amazon_writable: offAmazonWritable() };
  },

  /**
   * Sets "Adjust reach on and off Amazon" for SP campaigns (single or bulk), 100 per Amazon
   * call; only what Amazon took is stored and recorded. Refused while the setting's shape is
   * not confirmed (utils/off-amazon.util.ts).
   */
  async setOffAmazonReach(userId: string, body: { marketplace_id: string; campaign_ids: string[]; reach: string }): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);
    const { offAmazonSettingsFor } = await import('../utils/off-amazon.util.js');
    if (body.reach !== 'increase' && body.reach !== 'limit') throw new Error('Choose increase or limit.');
    const ids = [...new Set((body.campaign_ids ?? []).map(String).filter(Boolean))];
    if (!ids.length) throw new Error('Nothing to change.');
    if (ids.length > 1000) throw new Error('At most 1,000 campaigns at once.');
    const settings = offAmazonSettingsFor(body.reach);
    if (!settings) throw new Error('Changing off-Amazon reach is not available yet. Change it in the Amazon console for now.');

    const pool = (await import('../lib/tenant-db.js')).getTenantPool(dbName);
    const [beforeRows] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name, off_amazon_settings FROM all_campaign_list WHERE marketplace_id = ? AND campaign_id IN (?) AND ad_type = 'SPONSORED_PRODUCTS'`,
      [body.marketplace_id, ids],
    ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
    const before = new Map((beforeRows as RowDataPacket[]).map((r) => [String(r['campaign_id']), r]));
    const { offAmazonReachOf } = await import('../utils/off-amazon.util.js');

    const history = initMutationHistory(userId, body.marketplace_id, 'live');
    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      let accepted = new Set<string>();
      let reason: string | null = null;
      try {
        const res = await client.bulkUpdateSPCampaigns(chunk.map((campaignId) => ({ campaignId, offAmazonSettings: settings })));
        accepted = acceptedIds(res);
        reason = firstRefusal(res);
      } catch (err) {
        reason = err instanceof Error ? err.message : 'Amazon API error';
      }
      const events: ChangeEventInput[] = [];
      for (const campaignId of chunk) {
        const event = createAuditEvent('campaign', campaignId, 'UPDATE_OFF_AMAZON_REACH', null, { reach: body.reach }, 'live');
        if (accepted.has(campaignId)) {
          event.status = 'applied';
          const b = before.get(campaignId);
          await pool.query(`UPDATE all_campaign_list SET off_amazon_settings = ? WHERE campaign_id = ? AND marketplace_id = ?`, [JSON.stringify(settings), campaignId, body.marketplace_id]).catch(() => undefined);
          events.push({
            marketplace_id: body.marketplace_id, ad_type: 'SP', entity_type: 'campaign', entity_id: campaignId,
            entity_label: (b?.['campaign_name'] as string | undefined) ?? null, campaign_id: campaignId, campaign_name: (b?.['campaign_name'] as string | undefined) ?? null,
            field: 'reach', old_value: offAmazonReachOf(b?.['off_amazon_settings']), new_value: body.reach, source: 'you',
          });
        } else {
          event.status = 'failed';
          event.error = reason ?? 'Amazon did not confirm the change.';
        }
        history.actions.push(event);
      }
      if (events.length) changeEventService.recordInBackground(dbName, events);
    }
    return formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult;
  },

  async getPlacementReport(userId: string, q: Record<string, unknown>) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q['start_date'] as string, q['end_date'] as string);
    const perPage = (q['per-page'] ?? q['pageSize'] ?? 20) as number | string;
    const { limit, offset, page } = buildPagination(q['page'] as number | string, perPage);
    const { rows, total, sumData, byPlacement } = await advertisingRepository.listPlacementReport(
      dbName,
      {
        marketplace_id:   (q['marketplace_id'] ?? '') as string,
        profile_id:       q['profile_id'] as string | undefined,
        campaign_id:      q['campaign_id'] as string | undefined,
        campaign_state:   q['campaign_state'] as string | undefined,
        advertising_type: q['advertising_type'] as string | undefined,
        search:           q['search'] as string | undefined,
        start_date,
        end_date,
        order_column:     (q['order_key'] ?? q['order_column']) as string | undefined,
        order_value:      q['order_value'] as string | undefined,
      },
      limit, offset,
    );
    // Each row is one placement of one campaign: add that placement's adjustment as Amazon has
    // it (campaign-sync), and what one click can cost at most: the campaign's highest enabled
    // bid x (1 + its highest placement %), against the strategy and account max bids.
    const { placementRepository } = await import('../repositories/placement.repository.js');
    const { cpcWarning, highestPlacement, maxPossibleCpc, placementOfLabel, totalsByPlacement } = await import('../utils/placement-cpc.util.js');
    const { maxBidRepository } = await import('../repositories/max-bid.repository.js');
    const mkt = (q['marketplace_id'] ?? '') as string;
    const [ctx, limits] = await Promise.all([
      placementRepository.context(dbName, mkt, (rows as Array<Record<string, unknown>>).map((r) => String(r['campaign_id'] ?? ''))).catch(() => new Map()),
      maxBidRepository.getLimits(dbName, mkt).catch(() => null),
    ]);
    const records = (rows as Array<Record<string, unknown>>).map((r) => {
      const c = ctx.get(String(r['campaign_id'] ?? ''));
      const key = placementOfLabel(r['placement_classification']);
      const highest = highestPlacement(c?.placements);
      return {
        ...r,
        placement_key: key,
        // null = no adjustment applies (off Amazon) or Amazon's value has not been read yet.
        adjustment_pct: key && c?.placements ? c.placements[key] : null,
        placements: c?.placements ?? null,
        base_bid: c?.base_bid ?? null,
        max_possible_cpc: c?.base_bid != null && c?.placements ? maxPossibleCpc(c.base_bid, highest) : null,
        strategy_max_bid: c?.strategy_max ?? null,
        cpc_warning: c?.placements ? cpcWarning(c.base_bid ?? null, highest, c.strategy_max ?? null, limits?.max_bid.SP ?? null) : null,
      };
    });
    return {
      records,
      placement_limits: { account_max_bid: limits?.max_bid.SP ?? null, max_placement_pct: limits?.max_placement_pct ?? null },
      // Top / Rest / Product pages / Off Amazon for the same filters (off-Amazon spend shown apart).
      by_placement: totalsByPlacement((byPlacement ?? []) as Array<Record<string, unknown>>),
      pagination: buildPaginationMeta(page, limit, total),
      sum_of_column_data: sumData ?? {},
    };
  },

  /**
   * Placement adjustments for many campaigns at once (Placement page, bulk). Several placements
   * of one campaign go in one update; up to 100 campaigns per Amazon call, each merged with its
   * live adjustments (so one placement never wipes another). Held at the account placement
   * limit; only what Amazon took is recorded. `held_count` says how many were held.
   */
  async bulkUpdateCampaignPlacements(
    userId: string,
    body: { marketplace_id: string; updates: Array<{ campaign_id: string; placement: string; percentage: number }> },
    /** `sourceId` / `sourceName`: the rule behind an automated change (History), e.g. the AI's placement tuning. */
    opts: { source?: ChangeSource; sourceId?: number | null; sourceName?: string | null; recordHistory?: boolean } = {},
  ): Promise<MutationResult & { held_count?: number }> {
    const { dbName } = await requireDb(userId);
    const { placementToSend, PLACEMENT_PREDICATE } = await import('../utils/placement-cpc.util.js');
    const { maxBidRepository } = await import('../repositories/max-bid.repository.js');
    const allowed = new Set(Object.values(PLACEMENT_PREDICATE));
    if (!Array.isArray(body.updates) || !body.updates.length) throw new Error('Nothing to change.');
    if (body.updates.length > 1000) throw new Error('At most 1,000 placement changes at once.');
    const limit = (await maxBidRepository.getLimits(dbName, body.marketplace_id).catch(() => null))?.max_placement_pct ?? null;

    const byCampaign = new Map<string, Array<{ predicate: string; percentage: number }>>();
    let held = 0;
    for (const u of body.updates) {
      if (!u?.campaign_id || !allowed.has(String(u.placement))) throw new Error('Each change needs a campaign and a placement (top of search, rest of search or product pages).');
      const pct = placementToSend(u.percentage, limit);
      if (pct.held) held++;
      const list = byCampaign.get(String(u.campaign_id)) ?? [];
      // The last value for a placement wins when a campaign's placement is listed twice.
      byCampaign.set(String(u.campaign_id), [...list.filter((x) => x.predicate !== u.placement), { predicate: String(u.placement), percentage: pct.value }]);
    }

    const history = initMutationHistory(userId, body.marketplace_id, 'live');
    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
    const ids = [...byCampaign.keys()];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      let accepted = new Set<string>();
      let reason: string | null = null;
      try {
        const res = await client.bulkUpdateSPCampaigns(chunk.map((campaignId) => ({ campaignId, bidding: { adjustments: byCampaign.get(campaignId)! } }) as never));
        accepted = acceptedIds(res);
        reason = firstRefusal(res);
      } catch (err) {
        reason = err instanceof Error ? err.message : 'Amazon API error';
      }
      for (const campaignId of chunk) {
        const sent = byCampaign.get(campaignId)!;
        const event = createAuditEvent('placement', campaignId, 'UPDATE_PLACEMENT', null, { placements: sent }, 'live');
        if (accepted.has(campaignId)) {
          event.status = 'applied';
          await recordPlacementChanges(dbName, body.marketplace_id, campaignId, sent, opts.source ?? 'you', { sourceId: opts.sourceId, sourceName: opts.sourceName, record: opts.recordHistory });
        } else {
          event.status = 'failed';
          event.error = reason ?? 'Amazon did not confirm the change.';
        }
        history.actions.push(event);
      }
    }
    return { ...(formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult), held_count: held };
  },

  async updateCampaignPlacement(userId: string, body: UpdatePlacementRequest, opts: { source?: ChangeSource } = {}): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);
    const isDryRun = body.dry_run === true || body.dry_run === 'true' || body.dry_run === '1';
    const mode = isDryRun ? 'dry_run' : 'live';
    const history = initMutationHistory(userId, body.marketplace_id, mode);

    // The account placement limit (Keyword Report > Account limits) holds every adjustment sent.
    const { placementToSend } = await import('../utils/placement-cpc.util.js');
    const { maxBidRepository } = await import('../repositories/max-bid.repository.js');
    const limit = (await maxBidRepository.getLimits(dbName, body.marketplace_id).catch(() => null))?.max_placement_pct ?? null;
    const pct = placementToSend(body.percentage ?? 0, limit);

    const event = createAuditEvent(
      'placement', body.campaign_id, 'UPDATE_PLACEMENT',
      null,
      { placement: body.placement, percentage: pct.value, ...(pct.held ? { held_at_limit: true } : {}) },
      mode,
    );

    if (!isDryRun) {
      try {
        const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
        const res = await client.updateCampaignBidding(body.campaign_id, [
          { predicate: body.placement, percentage: pct.value },
        ]);
        // Amazon answers per campaign: only a change it took is applied and recorded.
        if (!acceptedIds(res).has(String(body.campaign_id))) {
          throw new Error(firstRefusal(res) ?? 'Amazon did not confirm the change.');
        }
        event.status = 'applied';
        await recordPlacementChanges(dbName, body.marketplace_id, body.campaign_id, [{ predicate: body.placement, percentage: pct.value }], opts.source ?? 'you');
      } catch (err) {
        event.status = 'failed';
        event.error = err instanceof Error ? err.message : 'Amazon API error';
      }
    }

    history.actions.push(event);
    return formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult;
  },

  // ── Wave 8: Ad Group Update ────────────────────────────────────────────────

  async updateAdGroup(userId: string, body: UpdateAdGroupRequest): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);
    const isDryRun = body.dry_run === true || body.dry_run === 'true' || body.dry_run === '1';
    const mode = isDryRun ? 'dry_run' : 'live';
    const history = initMutationHistory(userId, body.marketplace_id, mode);

    if (body.default_bid !== undefined) {
      const v = validateBidUpdate(body.ad_group_id, body.default_bid);
      if (!v.valid) throw new Error(v.errors.join('; '));
    }

    const payload: Record<string, unknown> = { adGroupId: body.ad_group_id, campaignId: body.campaign_id };
    if (body.ad_group_name !== undefined) payload['name']       = body.ad_group_name;
    if (body.state         !== undefined) payload['state']      = body.state;
    if (body.default_bid   !== undefined) payload['defaultBid'] = body.default_bid;

    const event = createAuditEvent('ad_group', body.ad_group_id, 'UPDATE', null, payload, mode);

    if (!isDryRun) {
      try {
        const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
        const before = await changeEventRepository.adGroup(dbName, body.marketplace_id, body.ad_group_id).catch(() => null);
        const res = await client.updateAdGroup(payload);
        event.status = 'applied';
        if (acceptedIds(res).has(String(body.ad_group_id))) {
          const common = {
            marketplace_id: body.marketplace_id, ad_type: changeAdTypeOf(before?.ad_type),
            entity_type: 'ad_group' as const, entity_id: String(body.ad_group_id),
            entity_label: body.ad_group_name ?? before?.name ?? null,
            campaign_id: String(body.campaign_id), ad_group_id: String(body.ad_group_id),
            ad_group_name: body.ad_group_name ?? before?.name ?? null, source: 'you' as const,
          };
          const rows: ChangeEventInput[] = [];
          if (body.state !== undefined) rows.push({ ...common, field: 'state', old_value: before?.state ?? null, new_value: body.state });
          if (body.default_bid !== undefined) rows.push({ ...common, field: 'bid', old_value: before?.default_bid ?? null, new_value: body.default_bid });
          changeEventService.recordInBackground(dbName, rows);
        }
      } catch (err) {
        event.status = 'failed';
        event.error = err instanceof Error ? err.message : 'Amazon API error';
      }
    }

    history.actions.push(event);
    return formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult;
  },

  // ── Wave 8: Keyword Targeting ──────────────────────────────────────────────

  async listKeywordTargeting(userId: string, q: KeywordTargetingQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { limit, offset, page } = buildPagination(q.page, q.pageSize ?? 20);
    const { rows, total } = await advertisingRepository.listKeywords(
      dbName,
      { ...q, start_date, end_date },
      limit, offset,
    );
    return { records: rows, pagination: buildPaginationMeta(page, limit, total) };
  },

  async getSearchTermData(userId: string, q: SearchTermQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const metric_filter = parseMetricFilters(q.metric_filter);
    // Server-side pagination + performance-threshold filtering so the UI can narrow tens of
    // thousands of terms to the qualifying set instead of eyeballing them.
    const { limit, offset, page } = buildPagination(q.page, q['per-page'] ?? q.pageSize);
    // Both tabs read SP and SB terms. Only the harvest tab hides terms that are already a
    // keyword — on the negative tab a term that is a keyword somewhere can still be wasting
    // money elsewhere, so it stays listed.
    const isNegative = String(q.is_negative ?? '0') === '1';
    const includeExisting =
      q.include_existing === true || String(q.include_existing) === 'true' || String(q.include_existing) === '1';
    const { rows, total } = await advertisingRepository.listSearchTerms(
      dbName, { ...q, start_date, end_date, metric_filter }, limit, offset,
      { includeSb: true, hideExisting: !isNegative && !includeExisting },
    );

    // Look up each source campaign's targeting type (AUTO/MANUAL) so the UI can require a
    // manual target for auto-sourced terms (auto ad groups can't hold keywords). Separate
    // query — never a JOIN — so the metric SUMs above are untouched.
    const distinctCampaignIds = [...new Set(rows.map((r) => String(r['campaign_id'] ?? '')).filter(Boolean))];
    const targetingMap = await advertisingRepository.getCampaignTargetingMap(
      dbName, q.marketplace_id, distinctCampaignIds,
    );

    // Which of these terms are already harvested (our log) or already exist as a keyword on
    // Amazon — so the table can mark them and avoid duplicate harvests.
    const distinctTerms = [...new Set(rows.map((r) => String(r['search_term'] ?? '')).filter(Boolean))];
    const { harvested, existing } = await advertisingRepository.getHarvestedTermsInfo(
      dbName, q.marketplace_id, distinctTerms,
    );

    // One flat row per search term (per source campaign/ad group) — the harvesting table
    // renders these directly and defaults a harvest to the term's own campaign/ad group.
    const records = rows.map((r) => ({
      search_term: r['search_term'],
      keyword: r['keyword'],
      match_type: r['match_type'],
      campaign_id: r['campaign_id'],
      campaign_name: r['campaign_name'],
      // From the row now that the source holds both ad types.
      campaign_type: r['campaign_type'] ?? 'SPONSORED_PRODUCTS',
      source_targeting_type: targetingMap[String(r['campaign_id'] ?? '')] || null, // 'AUTO' | 'MANUAL' | null
      // An ASIN search term: harvested as a product target, negated as a negative product
      // target (the create endpoints route it), so the UI labels it and hides match types.
      is_asin: asinFromSearchTerm(r['search_term']) !== null,
      already_harvested: harvested.has(String(r['search_term'] ?? '').toLowerCase()),
      // Which match types this term already exists as (so the UI only warns on a real collision
      // — an existing PHRASE keyword should not block harvesting it as EXACT).
      existing_match_types: existing.get(String(r['search_term'] ?? '').toLowerCase())?.matchTypes ?? [],
      existing_campaign_name: existing.get(String(r['search_term'] ?? '').toLowerCase())?.campaignName ?? null,
      // Campaign-scoped placements so the UI only calls it a duplicate when the SAME campaign +
      // match type is targeted (harvesting into a different campaign is legitimate).
      existing_placements: existing.get(String(r['search_term'] ?? '').toLowerCase())?.placements ?? [],
      ad_group_id: r['ad_group_id'],
      ad_group_name: r['ad_group_name'],
      impressions: r['impressions'],
      clicks: r['clicks'],
      spend: r['spend'],
      sales: r['sales'],
      orders: r['orders'],
      CPC: r['CPC'],
      CTR: r['CTR'],
      ACoS: r['ACoS'],
    }));
    return { records, pagination: buildPaginationMeta(page, limit, total) };
  },

  /**
   * The CSV behind "Download" on the Keyword Harvesting page: everything Bid Bison added (or
   * blocked) in this marketplace, automatic and manual, newest first.
   *
   * Returns null when there is nothing, so the controller can say so in words — an empty
   * file with only a header row reads like a broken download.
   */
  async exportHarvestedKeywords(
    userId: string,
    q: { marketplace_id: string; kind?: string },
  ): Promise<{ csv: string; filename: string } | null> {
    const { dbName } = await requireDb(userId);
    const kind: 'keyword' | 'negative' = q.kind === 'negative' ? 'negative' : 'keyword';

    // The log keeps sixty days, so that is everything there is; asking for more would only
    // suggest there could be.
    const end = new Date();
    const start = new Date(end.getTime() - 60 * 86_400_000);
    const ymd = (d: Date): string => d.toISOString().slice(0, 10);

    const rows = await advertisingRepository.listHarvestedForExport(
      dbName, q.marketplace_id, kind, ymd(start), ymd(end),
    );
    if (!rows.length) return null;

    const currency = currencySymbolFor(q.marketplace_id);
    const isManual = (r: RowDataPacket): boolean => String(r['remark'] ?? '') === 'manual';

    const out = rows.map((r) => {
      const manual = isManual(r);
      const base: Record<string, unknown> = {
        date: dayOf(r['date']),
        source: manual ? 'Manual' : 'Automatic',
        rule: manual ? '' : csvText(r['rule_name'] ?? ''),
        campaign: csvText(r['campaign_name'] ?? r['campaign_id'] ?? ''),
      };
      if (kind === 'negative') {
        return {
          ...base,
          // The two writers record different campaigns, and the file has to say which. The
          // automatic harvester logs the campaign where the term was wasting money; the
          // negative itself goes into the rule's exclusion campaigns. A manual negate logs
          // the campaign it was added to.
          campaign_role: manual ? 'Where it was blocked' : 'Where the term was found',
          term: csvText(r['keyword_text'] ?? ''),
          match_type: matchTypeLabel(r['match_type']),
          status: r['status'] === 'reverted' ? 'Removed later' : 'Blocked',
        };
      }
      return {
        ...base,
        ad_group: csvText(r['ad_group_name'] ?? r['ad_group_id'] ?? ''),
        keyword: csvText(r['keyword_text'] ?? ''),
        match_type: matchTypeLabel(r['match_type']),
        bid: r['new_bid'] == null ? '' : Number(r['new_bid']).toFixed(2),
        status: r['status'] === 'reverted' ? 'Removed later' : 'Added',
      };
    });

    const labels: Record<string, string> = kind === 'negative'
      ? {
          date: 'Date', source: 'Source', rule: 'Rule', campaign: 'Campaign',
          campaign_role: 'Campaign is', term: 'Search term', match_type: 'Match type', status: 'Status',
        }
      : {
          date: 'Date', source: 'Source', rule: 'Rule', campaign: 'Campaign', ad_group: 'Ad group',
          keyword: 'Keyword', match_type: 'Match type', bid: `Bid (${currency})`, status: 'Status',
        };

    const today = ymd(end);
    return {
      csv: rowsToCsv(out, Object.keys(labels), labels),
      filename: kind === 'negative'
        ? `bid-bison-blocked-search-terms-${today}.csv`
        : `bid-bison-harvested-keywords-${today}.csv`,
    };
  },

  async createKeywords(userId: string, body: CreateKeywordsRequest): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);
    const isDryRun = body.dry_run === true || body.dry_run === 'true' || body.dry_run === '1';
    const mode = isDryRun ? 'dry_run' : 'live';
    const history = initMutationHistory(userId, body.marketplace_id, mode);

    for (const kw of body.keywords) {
      const v = validateKeywordMutation(kw as unknown as Record<string, unknown>);
      if (!v.valid) throw new Error(v.errors.join('; '));
    }

    if (!isDryRun) {
      try {
        const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
        // An ASIN-shaped term ("b0…", from the Keyword Harvesting page) is a product, not a
        // keyword: it becomes a manual product target (ASIN_SAME_AS) in the chosen ad group.
        // Results are put back in the request's order so every per-item check below lines up.
        // Sponsored Brands keywords have their own Amazon resource (/sb/keywords); sending
        // them to the SP create was refused. Split by the campaign's ad type, results back in
        // the request's order.
        // Any failure here falls back to the old behaviour (everything as SP).
        const adTypes = new Map((await Promise.resolve()
          .then(() => advertisingRepository.getCampaignAdTypes(dbName, body.keywords.map((k) => String(k.campaign_id))))
          .catch(() => [] as Array<{ campaign_id: string; ad_type: string }>))
          .map((r) => [String(r.campaign_id), String(r.ad_type ?? '')]));
        const isSbKw = (k: { campaign_id: unknown }) => /BRAND/i.test(adTypes.get(String(k.campaign_id)) ?? '');
        const sbIdx = body.keywords.map((k, i) => (isSbKw(k) ? i : -1)).filter((i) => i >= 0);
        const otherIdx = body.keywords.map((k, i) => (isSbKw(k) ? -1 : i)).filter((i) => i >= 0);
        const results: Array<AdApiUpdateResponse | undefined> = new Array(body.keywords.length);
        if (otherIdx.length) {
          const r = await createKeywordsOrAsinTargets(client, otherIdx.map((i) => body.keywords[i]!));
          otherIdx.forEach((i, j) => { results[i] = r[j]; });
        }
        if (sbIdx.length) {
          const r = await client.createSBKeywords(sbIdx.map((i) => body.keywords[i]!));
          sbIdx.forEach((i, j) => { results[i] = r[j]; });
        }
        for (let i = 0; i < body.keywords.length; i++) {
          const event = createAuditEvent(
            'keyword',
            body.keywords[i]!.keyword_text,
            'CREATE',
            null,
            { ...body.keywords[i]!, api_result: results[i] ?? null },
            mode,
          );
          // Amazon returns HTTP 200 with per-item result codes — a rejected keyword is NOT an
          // exception, so we must inspect the code (mirrors keyword-harvesting.worker.ts).
          const r = results[i];
          if (r && r.code && String(r.code).toUpperCase() !== 'SUCCESS') {
            event.status = 'failed';
            event.error = `${r.code}${r.details ? ': ' + r.details : ''}`;
          }
          history.actions.push(event);
        }
        changeEventService.recordInBackground(dbName, body.keywords.flatMap((k, i): ChangeEventInput[] => {
          const r = results[i];
          const asin = asinFromSearchTerm(k.keyword_text);
          const id = asin ? r?.targetId : r?.keywordId;
          if (!id || String(r?.code ?? '').toUpperCase() !== 'SUCCESS') return [];
          return [{
            marketplace_id: body.marketplace_id, ad_type: 'SP',
            entity_type: asin ? 'target' : 'keyword', entity_id: String(id),
            entity_label: asin ?? k.keyword_text, match_type: asin ? ASIN_SAME_AS : String(k.match_type ?? 'EXACT'),
            campaign_id: String(k.campaign_id), ad_group_id: String(k.ad_group_id),
            field: 'created', new_value: k.bid ?? null, source: 'you',
          }];
        }));
        // Persist the ones Amazon accepted so the UI can still mark them "Harvested" after a refresh.
        const accepted = body.keywords.filter((_, i) => {
          const c = results[i]?.code;
          return !c || String(c).toUpperCase() === 'SUCCESS';
        });
        await Promise.resolve().then(() => advertisingRepository.logHarvestedKeywords(dbName, dedupeAsinLogRows(accepted.map(k => {
          const asin = asinFromSearchTerm(k.keyword_text);
          return {
            marketplace_id: body.marketplace_id,
            campaign_id: String(k.campaign_id), ad_group_id: String(k.ad_group_id),
            keyword_text: asin ?? k.keyword_text,
            match_type: asin ? ASIN_SAME_AS : String(k.match_type ?? 'EXACT'), bid: k.bid,
          };
        })))).catch((e: Error) => {
          // The keywords already exist on Amazon; a failed log line must not report them failed.
          logger.warn(`[createKeywords] harvest log not written: ${e.message}`);
        });
      } catch (err) {
        for (const kw of body.keywords) {
          const event = createAuditEvent('keyword', kw.keyword_text, 'CREATE', null, kw as unknown as Record<string, unknown>, mode);
          event.status = 'failed';
          event.error = err instanceof Error ? err.message : 'Amazon API error';
          history.actions.push(event);
        }
      }
    } else {
      for (const kw of body.keywords) {
        history.actions.push(createAuditEvent('keyword', kw.keyword_text, 'CREATE', null, kw as unknown as Record<string, unknown>, mode));
      }
    }

    return formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult;
  },

  async createNegativeKeywords(userId: string, body: CreateNegativeKeywordsRequest): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);
    const isDryRun = body.dry_run === true || body.dry_run === 'true' || body.dry_run === '1';
    const mode = isDryRun ? 'dry_run' : 'live';
    const history = initMutationHistory(userId, body.marketplace_id, mode);

    for (const kw of body.negative_keywords) {
      const v = validateNegativeKeywordMutation(kw as unknown as Record<string, unknown>);
      if (!v.valid) throw new Error(v.errors.join('; '));
    }

    if (!isDryRun) {
      try {
        const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
        // Sponsored Brands negatives are a different Amazon resource; each item goes to the
        // endpoint for its own ad type, and the results are put back in the request's order
        // so every per-item check below still lines up with the item it describes.
        const isSb = (k: { advertising_type?: string }): boolean => k.advertising_type === 'SPONSORED_BRANDS';
        // An ASIN term is blocked with a negative PRODUCT target — a negative keyword of the
        // ten characters would not stop the ad showing on that product's page.
        const isAsin = (k: { keyword_text: string }): boolean => asinFromSearchTerm(k.keyword_text) !== null;
        const spIdx: number[] = [], sbIdx: number[] = [], asinIdx: number[] = [], refusedIdx: number[] = [];
        body.negative_keywords.forEach((k, i) => {
          // An SP ASIN with no ad group is blocked at the campaign level (every ad group).
          if (isAsin(k)) (isSb(k) ? refusedIdx : asinIdx).push(i);
          else (isSb(k) ? sbIdx : spIdx).push(i);
        });
        const [spRes, sbRes, asinRes] = await Promise.all([
          spIdx.length ? client.createNegativeKeywords(spIdx.map(i => body.negative_keywords[i]!)) : Promise.resolve([]),
          sbIdx.length ? client.createSBNegativeKeywords(sbIdx.map(i => body.negative_keywords[i]!)) : Promise.resolve([]),
          asinIdx.length
            ? client.createSpNegativeAsinTargets(asinIdx.map(i => {
                const k = body.negative_keywords[i]!;
                return { campaign_id: String(k.campaign_id), ad_group_id: k.ad_group_id ? String(k.ad_group_id) : null, asin: asinFromSearchTerm(k.keyword_text)! };
              }))
            : Promise.resolve([]),
        ]);
        const results: Array<(typeof spRes)[number] | undefined> = new Array(body.negative_keywords.length);
        spIdx.forEach((orig, j) => { results[orig] = spRes[j]; });
        sbIdx.forEach((orig, j) => { results[orig] = sbRes[j]; });
        asinIdx.forEach((orig, j) => { results[orig] = asinRes[j]; });
        refusedIdx.forEach((orig) => {
          results[orig] = {
            code: 'UNSUPPORTED',
            details: 'An ASIN is blocked with a negative product target, which Bid Bison can only create in Sponsored Products.',
          };
        });
        for (let i = 0; i < body.negative_keywords.length; i++) {
          const event = createAuditEvent(
            'keyword',
            body.negative_keywords[i]!.keyword_text,
            'CREATE_NEGATIVE',
            null,
            { ...body.negative_keywords[i]!, api_result: results[i] ?? null },
            mode,
          );
          // Per-item result codes come back inside a 200 — inspect them explicitly.
          const r = results[i];
          if (r && r.code && String(r.code).toUpperCase() !== 'SUCCESS') {
            event.status = 'failed';
            event.error = `${r.code}${r.details ? ': ' + r.details : ''}`;
          }
          history.actions.push(event);
        }
        const accepted = body.negative_keywords.filter((_, i) => {
          const c = results[i]?.code;
          return !c || String(c).toUpperCase() === 'SUCCESS';
        });
        await advertisingRepository.logHarvestedKeywords(dbName, accepted.map(k => {
          const asin = asinFromSearchTerm(k.keyword_text);
          return {
            marketplace_id: body.marketplace_id,
            campaign_id: String(k.campaign_id), ad_group_id: k.ad_group_id ? String(k.ad_group_id) : '',
            keyword_text: asin ?? k.keyword_text,
            match_type: asin ? ASIN_SAME_AS : String(k.match_type ?? 'NEGATIVE_EXACT'),
            is_negative: true,
            advertising_type: k.advertising_type ?? 'SPONSORED_PRODUCTS',
          };
        }));

        // Record the new negatives where Manage negatives reads them, immediately.
        //
        // That list is filled by the negative-sync worker, which runs once a day. Until
        // this was added, a negative was live on Amazon the moment it was created but did
        // not appear in the app for up to 24 hours — so a user who added one by mistake
        // could see it blocking nothing they could reach, and had no way to take it back.
        // Adding something you cannot then remove is the wrong half of a feature.
        //
        // Only ids Amazon actually returned are written: the row is addressed by its
        // Amazon id everywhere afterwards, and a row without one could never be deleted.
        //
        // SB rows are tagged as such: Manage negatives removes them through the SB endpoint.
        const asinSet = new Set(asinIdx);
        const newRows = body.negative_keywords
          // A negative product target's id comes back as targetId (see normalizeCreateResponse).
          .map((k, i) => ({ k, i, id: asinSet.has(i) ? (results[i]?.targetId ?? results[i]?.keywordId) : results[i]?.keywordId }))
          .filter((x): x is { k: typeof body.negative_keywords[number]; i: number; id: string } =>
            Boolean(x.id) && String(results[x.i]?.code ?? 'SUCCESS').toUpperCase() === 'SUCCESS')
          .map(({ k, i, id }) => asinSet.has(i)
            ? {
                amazon_id: String(id),
                level: k.ad_group_id ? 'AD_GROUP' as const : 'CAMPAIGN' as const,
                entity: 'target' as const,
                campaign_id: String(k.campaign_id),
                ad_group_id: k.ad_group_id ? String(k.ad_group_id) : null,
                keyword_text: null,
                match_type: null,
                expression_type: ASIN_SAME_AS,
                expression_value: asinFromSearchTerm(k.keyword_text),
                state: 'ENABLED',
                advertising_type: 'SPONSORED_PRODUCTS' as const,
              }
            : {
                amazon_id: String(id),
                level: 'AD_GROUP' as const,
                entity: 'keyword' as const,
                campaign_id: String(k.campaign_id),
                ad_group_id: String(k.ad_group_id),
                keyword_text: k.keyword_text,
                match_type: String(k.match_type ?? 'NEGATIVE_EXACT'),
                expression_type: null,
                expression_value: null,
                state: 'ENABLED',
                advertising_type: isSb(k) ? 'SPONSORED_BRANDS' as const : 'SPONSORED_PRODUCTS' as const,
              });

        changeEventService.recordInBackground(dbName, newRows.map((r): ChangeEventInput => ({
          marketplace_id: body.marketplace_id,
          ad_type: r.advertising_type === 'SPONSORED_BRANDS' ? 'SB' : 'SP',
          entity_type: r.entity === 'target' ? 'negative_target' : 'negative_keyword',
          entity_id: r.amazon_id,
          entity_label: r.keyword_text ?? r.expression_value ?? null,
          match_type: r.match_type ?? r.expression_type ?? null,
          campaign_id: r.campaign_id, ad_group_id: r.ad_group_id,
          field: 'created', source: 'you',
        })));

        if (newRows.length) {
          // Best-effort: the negative exists on Amazon either way, and the next sync would
          // pick it up regardless. Failing the create over a local bookkeeping write would
          // tell the user nothing happened when it did.
          await advertisingRepository.upsertNegatives(
            dbName, body.marketplace_id, null, newRows, Math.floor(Date.now() / 1000),
          ).catch((e: unknown) => {
            logger.warn(`createNegativeKeywords: local write failed - ${(e as Error).message}`);
            return 0;
          });
        }
      } catch (err) {
        for (const kw of body.negative_keywords) {
          const event = createAuditEvent('keyword', kw.keyword_text, 'CREATE_NEGATIVE', null, kw as unknown as Record<string, unknown>, mode);
          event.status = 'failed';
          event.error = err instanceof Error ? err.message : 'Amazon API error';
          history.actions.push(event);
        }
      }
    } else {
      for (const kw of body.negative_keywords) {
        history.actions.push(createAuditEvent('keyword', kw.keyword_text, 'CREATE_NEGATIVE', null, kw as unknown as Record<string, unknown>, mode));
      }
    }

    return formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult;
  },

  async updateKeywordBids(userId: string, body: KeywordBidUpdateRequest, opts: { source?: ChangeSource; sourceName?: (keywordId: string) => string | null; sourceId?: (keywordId: string) => number | null } = {}): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);
    const isDryRun = body.dry_run === true || body.dry_run === 'true' || body.dry_run === '1';
    const mode = isDryRun ? 'dry_run' : 'live';
    const history = initMutationHistory(userId, body.marketplace_id, mode);
    const cappedIds = new Set<string>();

    for (const u of body.updates) {
      const v = validateBidUpdate(u.keyword_id, u.bid);
      if (!v.valid) throw new Error(v.errors.join('; '));
    }

    if (!isDryRun) {
      try {
        const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
        // What each one was before, for History — read before Amazon changes it.
        const before = await changeEventRepository.targets(dbName, body.marketplace_id, body.updates.map(u => u.keyword_id)).catch(() => new Map());
        const accepted = new Set<string>();
        const keep = (r: unknown): void => { for (const id of acceptedIds(r)) accepted.add(id); };

        // The seller's max bid (account_max_bids). Held here as well as in the Ads client so
        // History and the page show the bid that was actually sent.
        const maxOf = await maxBidResolver(dbName, body.marketplace_id);
        const bidDecimals = getBidLimits(body.marketplace_id).decimals;
        body = { ...body, updates: body.updates.map(u => {
          const b = before.get(String(u.keyword_id));
          const held = capBid(Number(u.bid), maxOf(u.campaign_type ?? b?.ad_type, b?.campaign_id, b?.ad_group_id, String(u.keyword_id)), bidDecimals);
          if (held === Number(u.bid)) return u;
          cappedIds.add(String(u.keyword_id));
          return { ...u, bid: held };
        }) };

        // SD targets in an ad group with an Amazon cost control rule on: Amazon sets their bid
        // and refuses any change, so they are never sent and are reported with that reason.
        const amazonSet = new Map<string, string>();
        if (body.updates.some(u => u.campaign_type === 'SPONSORED_DISPLAY')) {
          const groups = await sdBidControlRepository.controlledAdGroups(dbName, body.marketplace_id);
          if (groups.size) {
            const sym = currencySymbolFor(body.marketplace_id);
            for (const u of body.updates) {
              if (u.campaign_type !== 'SPONSORED_DISPLAY') continue;
              const ag = String((u as { ad_group_id?: string }).ad_group_id ?? before.get(String(u.keyword_id))?.ad_group_id ?? '');
              if (ag && groups.has(ag)) amazonSet.set(String(u.keyword_id), amazonSetsBidMessage(groups.get(ag), sym, bidDecimals));
            }
          }
        }

        // A target (product/category or auto group) goes to /sp/targets. The synced row's
        // match_type says so; targeting_type is never filled for SP rows, so testing only it
        // sent every SP target to /sp/keywords, where Amazon refused it.
        const isTargetRow = (u: { keyword_id: string; targeting_type?: string }) =>
          /TARGETING_EXPRESSION/i.test(String(u.targeting_type ?? '')) || before.get(String(u.keyword_id))?.is_target === true;
        const spKeywords = body.updates.filter(u => u.campaign_type === 'SPONSORED_PRODUCTS' && !isTargetRow(u));
        const spTargets  = body.updates.filter(u => u.campaign_type === 'SPONSORED_PRODUCTS' && isTargetRow(u));
        // SB product/category targets live under the same campaign type as SB keywords but
        // are a different Amazon resource (/sb/targets); sending them to /sb/keywords was
        // refused for every one, while the page still said "Updated Successfully".
        const isSbTarget = (u: { keyword_id: string; targeting_type?: string }) =>
          u.targeting_type === 'TARGETING_EXPRESSION' || before.get(String(u.keyword_id))?.is_target === true;
        const sbAll      = body.updates.filter(u => u.campaign_type === 'SPONSORED_BRANDS');
        const sbTargets  = sbAll.filter(isSbTarget);
        const sbKeywords = sbAll.filter(u => !isSbTarget(u));
        const sdTargets  = body.updates.filter(u => u.campaign_type === 'SPONSORED_DISPLAY' && !amazonSet.has(String(u.keyword_id)));
        const untyped    = body.updates.filter(u => !u.campaign_type);
        const why = new Map<string, string>(amazonSet);
        // Ids that got the batch's unnamed refusal reason: never used to flag an SD ad group
        // as "Set by Amazon", since that reason may belong to a different ad group.
        const reasonGuessed = new Set<string>();
        // Amazon's reason per refused id. v3 answers list successes before errors and an
        // error may carry no id, so an unmatched refusal's reason goes to the group's
        // unaccepted ids rather than being matched by position.
        const track = (ids: string[], resp: unknown): void => {
          keep(resp);
          let fallback: string | null = null;
          for (const r of (Array.isArray(resp) ? resp : []) as Array<Record<string, unknown>>) {
            if (String(r?.['code'] ?? '').toUpperCase() === 'SUCCESS') continue;
            const id = r['keywordId'] ?? r['targetId'] ?? r['campaignId'];
            if (id != null && id !== '') why.set(String(id), amazonReason(r));
            else fallback ??= amazonReason(r);
          }
          if (fallback) for (const id of ids) if (!accepted.has(id) && !why.has(id)) { why.set(id, fallback); reasonGuessed.add(id); }
        };

        if (spKeywords.length || untyped.length) {
          const g = [...spKeywords, ...untyped];
          track(g.map(u => String(u.keyword_id)), await client.bulkUpdateKeywordBids(g.map(u => ({ keywordId: u.keyword_id, bid: u.bid }))));
        }
        if (spTargets.length)
          track(spTargets.map(u => String(u.keyword_id)), await client.bulkUpdateSpTargetBids(spTargets.map(u => ({ targetId: u.keyword_id, bid: u.bid }))));
        if (sbTargets.length)
          track(sbTargets.map(u => String(u.keyword_id)), await client.bulkUpdateSbTargetBids(sbTargets.map(u => ({
            targetId: u.keyword_id, bid: u.bid,
            adGroupId: String((u as { ad_group_id?: string }).ad_group_id ?? before.get(String(u.keyword_id))?.ad_group_id ?? '') || undefined,
            campaignId: before.get(String(u.keyword_id))?.campaign_id ?? undefined,
          }))));
        if (sbKeywords.length)
          // Amazon refuses an SB keyword bid without its ad group ("Keyword was specified
          // without an ad group id"), so it comes from the request or the synced keyword.
          track(sbKeywords.map(u => String(u.keyword_id)), await client.bulkUpdateSbKeywordBids(sbKeywords.map(u => ({
            keywordId: u.keyword_id, bid: u.bid,
            adGroupId: String((u as { ad_group_id?: string }).ad_group_id ?? before.get(String(u.keyword_id))?.ad_group_id ?? '') || undefined,
          }))));
        if (sdTargets.length) {
          track(sdTargets.map(u => String(u.keyword_id)), await client.bulkUpdateSdTargetBids(sdTargets.map(u => ({ targetId: u.keyword_id, bid: u.bid }))));
          // Amazon's own refusal ("... enabled optimization rule") flags the ad group, so the
          // next edit, the pages and the rules know Amazon sets this bid.
          await flagFromRefusals(dbName, body.marketplace_id, sdTargets
            .filter(u => !accepted.has(String(u.keyword_id)) && !reasonGuessed.has(String(u.keyword_id)))
            .map(u => ({
              reason: why.get(String(u.keyword_id)),
              adGroupId: (u as { ad_group_id?: string }).ad_group_id ?? before.get(String(u.keyword_id))?.ad_group_id ?? null,
              campaignId: before.get(String(u.keyword_id))?.campaign_id ?? null,
            })));
        }

        changeEventService.recordInBackground(dbName, body.updates
          .filter(u => accepted.has(String(u.keyword_id)))
          .map((u): ChangeEventInput => {
            const b = before.get(String(u.keyword_id));
            const isTarget = u.targeting_type === 'TARGETING_EXPRESSION' || b?.is_target === true
              || u.campaign_type === 'SPONSORED_DISPLAY';
            return {
              marketplace_id: body.marketplace_id,
              ad_type: changeAdTypeOf(u.campaign_type ?? b?.ad_type),
              entity_type: isTarget ? 'target' : 'keyword', entity_id: String(u.keyword_id),
              entity_label: b?.label ?? null, match_type: b?.match_type ?? null,
              campaign_id: b?.campaign_id ?? null, campaign_name: b?.campaign_name ?? null,
              ad_group_id: b?.ad_group_id ?? null, ad_group_name: b?.ad_group_name ?? null,
              field: 'bid', old_value: b?.bid ?? null, new_value: u.bid, source: opts.source ?? 'you',
              source_name: opts.sourceName?.(String(u.keyword_id)) ?? null,
              source_id: opts.sourceId?.(String(u.keyword_id)) ?? null,
            };
          }));

        // Only what Amazon accepted is written locally and reported as done; a refusal is
        // reported with Amazon's reason (it used to be written and shown as applied anyway).
        const tenantPool = (await import('../lib/tenant-db.js')).getTenantPool(dbName);
        for (const u of body.updates) {
          const event = createAuditEvent('keyword', u.keyword_id, 'UPDATE_BID', null, { bid: u.bid }, mode);
          if (accepted.has(String(u.keyword_id))) {
            await tenantPool.query(
              `UPDATE all_targeting_list SET keyword_bid = ?, updated_at = UNIX_TIMESTAMP() WHERE keyword_id = ? AND marketplace_id = ?`,
              [u.bid, u.keyword_id, body.marketplace_id],
            ).catch(() => null);
          } else {
            event.status = 'failed';
            event.error = why.get(String(u.keyword_id)) ?? 'Amazon did not confirm this change.';
          }
          history.actions.push(event);
        }
      } catch (err) {
        for (const u of body.updates) {
          const event = createAuditEvent('keyword', u.keyword_id, 'UPDATE_BID', null, { bid: u.bid }, mode);
          event.status = 'failed';
          event.error = err instanceof Error ? err.message : 'Amazon API error';
          history.actions.push(event);
        }
      }
    } else {
      for (const u of body.updates) {
        history.actions.push(createAuditEvent('keyword', u.keyword_id, 'UPDATE_BID', null, { bid: u.bid }, mode));
      }
    }

    return { ...formatMutationSummary(finalizeMutationHistory(history)), capped_count: cappedIds.size } as unknown as MutationResult;
  },

  async updateKeywordStates(userId: string, body: KeywordStateUpdateRequest): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);
    const isDryRun = body.dry_run === true || body.dry_run === 'true' || body.dry_run === '1';
    const mode = isDryRun ? 'dry_run' : 'live';
    const history = initMutationHistory(userId, body.marketplace_id, mode);

    if (!isDryRun) {
      try {
        const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
        // What each one was before, for History — read before Amazon changes it.
        const before = await changeEventRepository.targets(dbName, body.marketplace_id, body.updates.map(u => u.keyword_id)).catch(() => new Map());
        const accepted = new Set<string>();
        const keep = (r: unknown): void => { for (const id of acceptedIds(r)) accepted.add(id); };

        // A target (product/category or auto group) goes to /sp/targets. The synced row's
        // match_type says so; targeting_type is never filled for SP rows, so testing only it
        // sent every SP target to /sp/keywords, where Amazon refused it.
        const isTargetRow = (u: { keyword_id: string; targeting_type?: string }) =>
          /TARGETING_EXPRESSION/i.test(String(u.targeting_type ?? '')) || before.get(String(u.keyword_id))?.is_target === true;
        const spKeywords = body.updates.filter(u => u.campaign_type === 'SPONSORED_PRODUCTS' && !isTargetRow(u));
        const spTargets  = body.updates.filter(u => u.campaign_type === 'SPONSORED_PRODUCTS' && isTargetRow(u));
        const isSbTarget = (u: { keyword_id: string; targeting_type?: string }) =>
          u.targeting_type === 'TARGETING_EXPRESSION' || before.get(String(u.keyword_id))?.is_target === true;
        const sbAll      = body.updates.filter(u => u.campaign_type === 'SPONSORED_BRANDS');
        const sbTargets  = sbAll.filter(isSbTarget);
        const sbKeywords = sbAll.filter(u => !isSbTarget(u));
        const sdTargets  = body.updates.filter(u => u.campaign_type === 'SPONSORED_DISPLAY');
        const untyped    = body.updates.filter(u => !u.campaign_type);
        const why = new Map<string, string>();
        // Amazon's reason per refused id. v3 answers list successes before errors and an
        // error may carry no id, so an unmatched refusal's reason goes to the group's
        // unaccepted ids rather than being matched by position.
        const track = (ids: string[], resp: unknown): void => {
          keep(resp);
          let fallback: string | null = null;
          for (const r of (Array.isArray(resp) ? resp : []) as Array<Record<string, unknown>>) {
            if (String(r?.['code'] ?? '').toUpperCase() === 'SUCCESS') continue;
            const id = r['keywordId'] ?? r['targetId'] ?? r['campaignId'];
            if (id != null && id !== '') why.set(String(id), amazonReason(r));
            else fallback ??= amazonReason(r);
          }
          if (fallback) for (const id of ids) if (!accepted.has(id) && !why.has(id)) why.set(id, fallback);
        };

        if (spKeywords.length || untyped.length) {
          const g = [...spKeywords, ...untyped];
          track(g.map(u => String(u.keyword_id)), await client.bulkUpdateKeywordStates(g.map(u => ({ keywordId: u.keyword_id, state: u.state }))));
        }
        if (spTargets.length)
          track(spTargets.map(u => String(u.keyword_id)), await client.bulkUpdateSpTargetStates(spTargets.map(u => ({ targetId: u.keyword_id, state: u.state }))));
        if (sbTargets.length)
          track(sbTargets.map(u => String(u.keyword_id)), await client.bulkUpdateSbTargetStates(sbTargets.map(u => ({
            targetId: u.keyword_id, state: u.state,
            adGroupId: before.get(String(u.keyword_id))?.ad_group_id ?? undefined,
            campaignId: before.get(String(u.keyword_id))?.campaign_id ?? undefined,
          }))));
        if (sbKeywords.length)
          track(sbKeywords.map(u => String(u.keyword_id)), await client.bulkUpdateSbKeywordStates(sbKeywords.map(u => ({
            keywordId: u.keyword_id, state: u.state,
            adGroupId: String((u as { ad_group_id?: string }).ad_group_id ?? before.get(String(u.keyword_id))?.ad_group_id ?? '') || undefined,
          }))));
        if (sdTargets.length)
          track(sdTargets.map(u => String(u.keyword_id)), await client.bulkUpdateSdTargetStates(sdTargets.map(u => ({ targetId: u.keyword_id, state: u.state }))));

        changeEventService.recordInBackground(dbName, body.updates
          .filter(u => accepted.has(String(u.keyword_id)))
          .map((u): ChangeEventInput => {
            const b = before.get(String(u.keyword_id));
            const isTarget = u.targeting_type === 'TARGETING_EXPRESSION' || b?.is_target === true
              || u.campaign_type === 'SPONSORED_DISPLAY';
            return {
              marketplace_id: body.marketplace_id,
              ad_type: changeAdTypeOf(u.campaign_type ?? b?.ad_type),
              entity_type: isTarget ? 'target' : 'keyword', entity_id: String(u.keyword_id),
              entity_label: b?.label ?? null, match_type: b?.match_type ?? null,
              campaign_id: b?.campaign_id ?? null, campaign_name: b?.campaign_name ?? null,
              ad_group_id: b?.ad_group_id ?? null, ad_group_name: b?.ad_group_name ?? null,
              field: 'state', old_value: b?.state ?? null, new_value: u.state, source: 'you',
            };
          }));

        const tenantPool = (await import('../lib/tenant-db.js')).getTenantPool(dbName);
        for (const u of body.updates) {
          const event = createAuditEvent('keyword', u.keyword_id, 'UPDATE_STATE', null, { state: u.state }, mode);
          if (accepted.has(String(u.keyword_id))) {
            await tenantPool.query(
              `UPDATE all_targeting_list SET ad_keyword_status = ?, updated_at = UNIX_TIMESTAMP() WHERE keyword_id = ? AND marketplace_id = ?`,
              [u.state, u.keyword_id, body.marketplace_id],
            ).catch(() => null);
          } else {
            event.status = 'failed';
            event.error = why.get(String(u.keyword_id)) ?? 'Amazon did not confirm this change.';
          }
          history.actions.push(event);
        }
      } catch (err) {
        for (const u of body.updates) {
          const event = createAuditEvent('keyword', u.keyword_id, 'UPDATE_STATE', null, { state: u.state }, mode);
          event.status = 'failed';
          event.error = err instanceof Error ? err.message : 'Amazon API error';
          history.actions.push(event);
        }
      }
    } else {
      for (const u of body.updates) {
        history.actions.push(createAuditEvent('keyword', u.keyword_id, 'UPDATE_STATE', null, { state: u.state }, mode));
      }
    }

    return formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult;
  },

  async backfillKeywordBids(userId: string, body: { marketplace_id: string }): Promise<{ jobId: string }> {
    const { dbName } = await requireDb(userId);
    if (!body.marketplace_id) throw new Error('marketplace_id is required');
    const jobId = `bid_sync_${userId}_${Date.now()}`;
    await bidSyncQueue.add('user-trigger', { userId: String(userId), dbName, marketplaceId: body.marketplace_id }, { jobId });
    return { jobId };
  },

  // ── Negative keyword / target management ───────────────────────────────────

  async listNegativeTargeting(userId: string, q: NegativeTargetingQuery) {
    const { dbName } = await requireDb(userId);
    if (!q.marketplace_id) throw new Error('marketplace_id is required');
    const { limit, offset, page } = buildPagination(q.page, q.pageSize ?? q['per-page'] ?? 20);
    // Autopilot works through ordinary rules: its negatives are told apart by rule ownership.
    const owned = await autopilotRepository.listOwnMasterIds(dbName, q.marketplace_id).catch(() => new Set<number>());
    const [{ rows, total }, totals] = await Promise.all([
      advertisingRepository.listNegativeTargeting(dbName, q, limit, offset, [...owned]),
      advertisingRepository.countNegativesByEntity(dbName, q, [...owned]),
    ]);
    const records = await withNegativeOrigins(dbName, q.marketplace_id, rows, owned);
    // `totals` deliberately ignores the type filter — see countNegativesByEntity. It is what
    // tells a user staring at a page of ASINs that they also have 572 negative keywords.
    return { records, totals, pagination: buildPaginationMeta(page, limit, total) };
  },

  /**
   * Delete negatives on Amazon, then locally.
   *
   * Order matters and is not negotiable: a negative removed only from our database would
   * still be blocking impressions on Amazon, so the DB row is soft-deleted ONLY for ids
   * Amazon confirmed. Anything else stays listed, with the failure reported back, so the
   * user can retry rather than silently losing the ability to manage it.
   *
   * Ids are grouped by (entity, level) because Amazon exposes each of those four
   * combinations as its own endpoint. Ids that no longer resolve (already deleted, another
   * marketplace, a stale browser tab) are reported per-id rather than aborting the batch —
   * one dead id must not block the other forty-nine.
   */
  async deleteNegativeTargeting(
    userId: string,
    body: DeleteNegativeTargetingRequest,
    // History's own undo removes a negative through here and records the change itself.
    opts: { recordHistory?: boolean } = {},
  ): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);
    if (!body.marketplace_id) throw new Error('marketplace_id is required');

    const ids = [...new Set((body.ids ?? []).map(String).filter(Boolean))];
    if (!ids.length) throw new Error('ids[] is required');
    if (ids.length > NEGATIVE_DELETE_MAX) {
      throw new Error(`Too many items, delete at most ${NEGATIVE_DELETE_MAX} at a time.`);
    }

    const isDryRun = body.dry_run === true || body.dry_run === 'true' || body.dry_run === '1';
    const mode: ExecutionMode = isDryRun ? 'dry_run' : 'live';
    const history = initMutationHistory(userId, body.marketplace_id, mode);

    const found = await advertisingRepository.getNegativesByIds(dbName, body.marketplace_id, ids);
    const foundIds = new Set(found.map(f => f.id));
    for (const missing of ids.filter(i => !foundIds.has(i))) {
      const event = createAuditEvent('keyword', missing, 'DELETE_NEGATIVE', null, { id: missing }, mode);
      event.status = 'failed';
      event.error = 'Not found, it may already have been deleted. Refresh the list.';
      history.actions.push(event);
    }

    if (isDryRun) {
      for (const f of found) {
        history.actions.push(createAuditEvent(
          f.entity === 'keyword' ? 'keyword' : 'target',
          f.value ?? f.amazon_id, 'DELETE_NEGATIVE',
          { amazon_id: f.amazon_id, level: f.level }, {}, mode,
        ));
      }
      return formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult;
    }

    // (entity, level) → the Amazon resource that owns it.
    const RESOURCE_OF: Record<string, NegativeResourceKey> = {
      'keyword|AD_GROUP': 'SP_AD_GROUP_KEYWORD',
      'keyword|CAMPAIGN': 'SP_CAMPAIGN_KEYWORD',
      'target|AD_GROUP':  'SP_AD_GROUP_TARGET',
      'target|CAMPAIGN':  'SP_CAMPAIGN_TARGET',
    };

    // Grouped by profile as well as resource. A marketplace can hold several Advertising
    // profiles, and a delete sent under the wrong profile's scope returns NOT_FOUND — which
    // the client reads as "already gone", so the row would be soft-deleted here while the
    // negative stayed live on Amazon. Rows synced before profile_id was recorded fall back
    // to the marketplace's default credential, which is the old behaviour.
    //
    // Sponsored Brands keywords have their own endpoint, so they get their own group ('SB').
    const groups = new Map<string, { resource: NegativeResourceKey | 'SB'; profileId?: string; items: NegativeDeleteTarget[] }>();
    for (const f of found) {
      const resource = f.advertising_type === 'SPONSORED_BRANDS'
        ? (f.entity === 'keyword' ? 'SB' as const : undefined)
        : RESOURCE_OF[`${f.entity}|${f.level}`];
      if (!resource) continue;
      const key = `${f.profile_id ?? ''}|${resource}`;
      const group = groups.get(key)
        ?? { resource, profileId: f.profile_id ?? undefined, items: [] as NegativeDeleteTarget[] };
      group.items.push(f);
      groups.set(key, group);
    }

    const confirmed: NegativeDeleteTarget[] = [];

    for (const { resource, profileId, items } of groups.values()) {
      const client = new AmazonAdvertisingClient(dbName, body.marketplace_id, profileId);
      let outcomes: Map<string, NegativeDeleteOutcome>;
      try {
        outcomes = resource === 'SB'
          ? await client.deleteSbNegativeKeywords(items.map(i => i.amazon_id))
          : await client.deleteNegatives(resource, items.map(i => i.amazon_id));
      } catch (err) {
        // deleteNegatives isolates per batch, so reaching here means the call could not be
        // made at all (no credential, token refresh failed). Fail every id in the group.
        const reason = err instanceof Error ? err.message : 'Amazon API error';
        outcomes = new Map(items.map(i => [i.amazon_id, { ok: false, details: reason }]));
      }

      for (const item of items) {
        const outcome = outcomes.get(item.amazon_id);
        const event = createAuditEvent(
          item.entity === 'keyword' ? 'keyword' : 'target',
          item.value ?? item.amazon_id,
          'DELETE_NEGATIVE',
          { amazon_id: item.amazon_id, level: item.level, campaign_id: item.campaign_id },
          {},
          mode,
        );
        if (outcome?.ok) {
          confirmed.push(item);
        } else {
          event.status = 'failed';
          event.error = outcome
            ? `${outcome.code ?? 'ERROR'}${outcome.details ? ': ' + outcome.details : ''}`
            : 'Amazon did not confirm the deletion';
        }
        history.actions.push(event);
      }
    }

    if (confirmed.length && opts.recordHistory !== false) {
      changeEventService.recordInBackground(dbName, confirmed.map((c): ChangeEventInput => ({
        marketplace_id: body.marketplace_id,
        ad_type: c.advertising_type === 'SPONSORED_BRANDS' ? 'SB' : 'SP',
        entity_type: c.entity === 'target' ? 'negative_target' : 'negative_keyword',
        entity_id: c.amazon_id, entity_label: c.value, match_type: c.match_type,
        campaign_id: c.campaign_id, ad_group_id: c.ad_group_id,
        field: 'removed', source: 'you',
      })));
    }

    if (confirmed.length) {
      await advertisingRepository.softDeleteNegativesByIds(
        dbName, 'keyword', confirmed.filter(c => c.entity === 'keyword').map(c => c.row_id),
      );
      await advertisingRepository.softDeleteNegativesByIds(
        dbName, 'target', confirmed.filter(c => c.entity === 'target').map(c => c.row_id),
      );
      // Let the harvest table offer these terms again — see revertNegativeHarvestLogs.
      await advertisingRepository.revertNegativeHarvestLogs(
        dbName, body.marketplace_id,
        confirmed
          .filter(c => c.entity === 'keyword' && c.value)
          .map(c => ({ keyword_text: c.value as string, campaign_id: c.campaign_id })),
      );
    }

    return formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult;
  },

  /**
   * Trigger an out-of-band negative sync, at most once a minute per user+marketplace.
   *
   * A full sync pages every negative on the account out of Amazon — over a thousand rows on
   * a real one — so a job per click is a real cost against a rate-limited API. Bucketing the
   * job id by the minute makes BullMQ collapse repeat triggers into the one already queued,
   * which is the correct answer anyway: a second sync started seconds after the first would
   * return the same data.
   *
   * The daily scheduled sync is what keeps the list current; this exists for support, when
   * someone needs to see a change on Amazon reflected immediately.
   */
  async syncNegativeTargeting(userId: string, body: { marketplace_id: string }): Promise<{ jobId: string }> {
    const { dbName } = await requireDb(userId);
    if (!body.marketplace_id) throw new Error('marketplace_id is required');
    const minuteBucket = Math.floor(Date.now() / 60_000);
    const jobId = `negative_sync_${userId}_${body.marketplace_id}_${minuteBucket}`;
    await negativeSyncQueue.add(
      'user-trigger',
      { userId: String(userId), dbName, marketplaceId: body.marketplace_id },
      { jobId },
    );
    return { jobId };
  },

  // ── Wave 8: Product & Category Targeting ───────────────────────────────────

  async listProductTargetingData(userId: string, q: ProductTargetingQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { limit, offset, page } = buildPagination(q.page, q.pageSize ?? 20);
    const { rows, total } = await advertisingRepository.listProductTargeting(
      dbName, { ...q, start_date, end_date }, limit, offset,
    );
    return { records: rows, pagination: buildPaginationMeta(page, limit, total) };
  },

  async createProductTargets(userId: string, body: CreateProductTargetsRequest): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);
    const isDryRun = body.dry_run === true || body.dry_run === 'true' || body.dry_run === '1';
    const mode = isDryRun ? 'dry_run' : 'live';
    const history = initMutationHistory(userId, body.marketplace_id, mode);

    for (const t of body.targets) {
      const v = validateProductTargeting(t as unknown as Record<string, unknown>);
      if (!v.valid) throw new Error(v.errors.join('; '));
    }

    if (!isDryRun) {
      try {
        const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
        const results = await client.createProductTargets(body.targets);
        for (let i = 0; i < body.targets.length; i++) {
          const event = createAuditEvent(
            'target', body.targets[i]!.value, 'CREATE_PRODUCT_TARGET',
            null, { ...body.targets[i]!, api_result: results[i] ?? null }, mode,
          );
          // A per-item refusal is a failure, not "applied".
          if (results[i]?.code !== 'SUCCESS') {
            event.status = 'failed';
            event.error = String(results[i]?.details ?? results[i]?.code ?? 'Amazon did not confirm it');
          }
          history.actions.push(event);
        }
      } catch (err) {
        for (const t of body.targets) {
          const event = createAuditEvent('target', t.value, 'CREATE_PRODUCT_TARGET', null, t as unknown as Record<string, unknown>, mode);
          event.status = 'failed';
          event.error = err instanceof Error ? err.message : 'Amazon API error';
          history.actions.push(event);
        }
      }
    } else {
      for (const t of body.targets) {
        history.actions.push(createAuditEvent('target', t.value, 'CREATE_PRODUCT_TARGET', null, t as unknown as Record<string, unknown>, mode));
      }
    }

    return formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult;
  },

  async createCategoryTargets(userId: string, body: CreateCategoryTargetsRequest): Promise<MutationResult> {
    const { dbName } = await requireDb(userId);
    const isDryRun = body.dry_run === true || body.dry_run === 'true' || body.dry_run === '1';
    const mode = isDryRun ? 'dry_run' : 'live';
    const history = initMutationHistory(userId, body.marketplace_id, mode);

    if (!isDryRun) {
      try {
        const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
        const results = await client.createCategoryTargets(body.targets);
        for (let i = 0; i < body.targets.length; i++) {
          const event = createAuditEvent(
            'target', body.targets[i]!.category_id, 'CREATE_CATEGORY_TARGET',
            null, { ...body.targets[i]!, api_result: results[i] ?? null }, mode,
          );
          // A per-item refusal is a failure, not "applied".
          if (results[i]?.code !== 'SUCCESS') {
            event.status = 'failed';
            event.error = String(results[i]?.details ?? results[i]?.code ?? 'Amazon did not confirm it');
          }
          history.actions.push(event);
        }
      } catch (err) {
        for (const t of body.targets) {
          const event = createAuditEvent('target', t.category_id, 'CREATE_CATEGORY_TARGET', null, t as unknown as Record<string, unknown>, mode);
          event.status = 'failed';
          event.error = err instanceof Error ? err.message : 'Amazon API error';
          history.actions.push(event);
        }
      }
    } else {
      for (const t of body.targets) {
        history.actions.push(createAuditEvent('target', t.category_id, 'CREATE_CATEGORY_TARGET', null, t as unknown as Record<string, unknown>, mode));
      }
    }

    return formatMutationSummary(finalizeMutationHistory(history)) as unknown as MutationResult;
  },

  // ── Wave 8: Portfolio Campaigns ────────────────────────────────────────────

  async getPortfolioCampaigns(userId: string, q: PortfolioCampaignsQuery) {
    const { dbName } = await requireDb(userId);
    return advertisingRepository.listPortfolioCampaigns(dbName, q);
  },

  // ── Wave 8: Bid Suggestions ────────────────────────────────────────────────

  async getBidSuggestions(userId: string, q: BidSuggestionsQuery) {
    const DEFAULT_BID = 0.75;
    const AUTO_TARGETING_TYPES = ['CLOSE_MATCH', 'LOOSE_MATCH', 'SUBSTITUTES', 'COMPLEMENTS'];

    const defaultTargetingGroups = AUTO_TARGETING_TYPES.map(type => ({
      targeting_expression_type: type,
      suggested_bid: DEFAULT_BID,
      min_bid: 0.02,
      max_bid: 100,
      range_start: 0.02,
      range_end: 100,
    }));

    const defaultResponse = {
      bids_by_targeting_group: defaultTargetingGroups,
      default_bid: { suggested_bid: DEFAULT_BID, range_start: 0.02, range_end: 100 },
    };

    if (!q.ad_group_id) return defaultResponse;

    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, q.marketplace_id);

    let targets: Array<{ type: string; value?: string }> = [];
    if (q.targets) {
      try {
        targets = JSON.parse(q.targets) as Array<{ type: string; value?: string }>;
      } catch {
        targets = [];
      }
    }

    if (!targets.length && q.targeting_expression_type) {
      targets = [{ type: q.targeting_expression_type }];
    }

    const raw = await client.getBidSuggestions(q.ad_group_id, targets);
    const suggestions = (Array.isArray(raw) ? raw : ((raw as Record<string, unknown>)['bidRecommendations'] ?? [])) as Record<string, unknown>[];
    const normalized = suggestions.map(s => {
      const base = normalizeSuggestedBid(s);
      return {
        ...base,
        targeting_expression_type: (s['targetingExpressionType'] ?? s['targeting_expression_type'] ?? '') as string,
        min_bid: base.range_start,
        max_bid: base.range_end,
      };
    });

    return {
      bids_by_targeting_group: normalized.length ? normalized : defaultTargetingGroups,
      default_bid: normalized[0] ?? defaultResponse.default_bid,
    };
  },

  // ── Wave 8: Product Analytics ──────────────────────────────────────────────

  async getProductList(userId: string, q: ProductAnalyticsQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { limit, offset, page } = buildPagination(q.page, (q as any)['per-page'] ?? q.pageSize ?? 20);
    const { rows, total } = await advertisingRepository.listProductList(
      dbName, { ...q, start_date, end_date, order_column: (q as any).order_key ?? q.order_column }, limit, offset,
    );
    const marketplaceName = getMarketplaceById(q.marketplace_id)?.name ?? q.marketplace_id;
    // Stock is what the stock rule and B Mate read (Manage Inventory first, then the AFN report,
    // then the newest listing row), not the highest figure any past listings row held. Best-effort:
    // without a reading the row keeps its stored figure.
    const stock = await loadStockByAsin(getTenantPoolFor(dbName), q.marketplace_id, [...new Set(rows.map((r: any) => String(r.asin1 ?? '').toUpperCase()).filter(Boolean))])
      .then((r) => r.stock)
      .catch((err: Error) => { logger.warn(`getProductList: stock read failed: ${err.message}`); return new Map<string, { qty: number }>(); });
    const records = rows.map((row: any) => ({
      ...row,
      ...(stock.has(String(row.asin1 ?? '').toUpperCase()) ? { stock_quantity: stock.get(String(row.asin1).toUpperCase())!.qty } : {}),
      marketplace: marketplaceName,
      campaign_name: row.campaign_names_raw
        ? String(row.campaign_names_raw).split('|||').map((name: string) => ({ campaign_name: name.trim() }))
        : [],
      campaign_names_raw: undefined,
    }));
    return { records: await withLaunch(dbName, q.marketplace_id, records, 'asin1'), pagination: buildPaginationMeta(page, limit, total) };
  },

  async getProductAds(userId: string, q: ProductAnalyticsQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { limit, offset, page } = buildPagination(q.page, (q as any)['per-page'] ?? q.pageSize ?? 20);
    // metric_filter arrives as a JSON string; tolerate a missing/invalid value.
    let metricFilter: Array<{ attribute?: string; operator?: string; value?: string | number }> = [];
    if (q.metric_filter && q.metric_filter !== '[]') {
      try {
        const parsed = JSON.parse(q.metric_filter);
        if (Array.isArray(parsed)) metricFilter = parsed;
      } catch { /* ignore malformed metric_filter */ }
    }
    const { rows, total } = await advertisingRepository.listProductAds(
      dbName,
      {
        marketplace_id: q.marketplace_id, profile_id: q.profile_id, campaign_id: q.campaign_id,
        asin: q.asin, search: q.search, ad_group_name: q.ad_group_name, campaign_name: q.campaign_name,
        campaign_status: q.campaign_status, campaign_type: q.campaign_type, is_advertised: q.is_advertised,
        metric_filter: metricFilter,
        start_date, end_date,
        order_column: (q as any).order_key ?? q.order_column, order_value: q.order_value,
      },
      limit, offset,
    );
    const records = await attachProductAdStates(dbName, q.marketplace_id, q.profile_id, rows);
    return { records, pagination: buildPaginationMeta(page, limit, total) };
  },

  /**
   * Pause or enable ONE advertised product — a single SKU inside a single ad group.
   *
   * The narrowest lever there is: pausing the ad group or the campaign would silence
   * every other ASIN sharing it. The same SKU advertised in three ad groups has three
   * ad ids, and this touches exactly the one passed in.
   *
   * Amazon first, our database second, and only on a confirmed success. Amazon returns
   * 207 for a partial failure, so the per-item code has to be read — treating the HTTP
   * status as the answer would let us record a pause that never happened, which is the
   * one outcome worse than an error: the user sees "Paused" while spend continues.
   */
  async updateProductAdState(
    userId: string,
    adId: string,
    body: ProductAdStateUpdateRequest,
  ): Promise<{ product_ad_id: string; state: string }> {
    const { dbName } = await requireDb(userId);
    const productAdId = String(adId ?? '').trim();
    if (!productAdId) throw new Error('product ad id is required');
    if (!body.marketplace_id) throw new Error('marketplace_id is required');

    const state = String(body.state ?? '').trim().toUpperCase();
    // ARCHIVED is intentionally not offered: it cannot be undone on Amazon, and this
    // control is a toggle the user is expected to flip back.
    if (state !== 'ENABLED' && state !== 'PAUSED') {
      throw new Error("state must be 'ENABLED' or 'PAUSED'");
    }

    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id, body.profile_id);
    const results = await client.bulkUpdateProductAdStates([{ adId: productAdId, state }]);

    // normalizeUpdateResponse reads product-ad responses by adId; fall back to the single
    // entry when Amazon echoes no id at all, so a nameless failure still surfaces.
    const result = results.find(r => String(r.adId ?? r.campaignId ?? '') === productAdId) ?? results[0];
    if (!result || result.code !== 'SUCCESS') {
      throw new Error(result?.details || result?.code || 'Amazon rejected the state change');
    }

    changeEventService.recordInBackground(dbName, [{
      marketplace_id: body.marketplace_id, ad_type: 'SP',
      entity_type: 'product_ad', entity_id: productAdId,
      entity_label: body.asin ?? body.sku ?? null,
      campaign_id: body.campaign_id ?? null, ad_group_id: body.ad_group_id ?? null,
      // A two-way switch: whatever it is now, it was the other thing before.
      field: 'state', old_value: state === 'PAUSED' ? 'ENABLED' : 'PAUSED', new_value: state, source: 'you',
    }]);

    const entry = {
      marketplace_id: body.marketplace_id,
      product_ad_id:  productAdId,
      state,
      campaign_id:    body.campaign_id ?? null,
      ad_group_id:    body.ad_group_id ?? null,
      asin:           body.asin ?? null,
      sku:            body.sku ?? null,
      // Stamped so a later whole-SKU enable leaves this ad alone — a per-ad decision
      // outranks a bulk one.
      state_source:   'manual',
    };
    // Amazon has already accepted the change, so a failure to cache it locally is not a
    // failure of the request — reporting one would have the user retry something that
    // already happened. The state is re-read from Amazon on the next list load anyway,
    // so the local copy heals itself.
    try {
      const updated = await advertisingRepository.updateProductAdState(dbName, entry);
      if (updated === 0) await advertisingRepository.insertProductAdStates(dbName, [entry]);
    } catch (err) {
      logger.warn(`productAdState: local write failed for ${productAdId} - ${(err as Error).message}`);
    }

    return { product_ad_id: productAdId, state };
  },

  /**
   * How far a whole-SKU pause would reach, for the confirmation the user sees.
   *
   * Read-only, and fetched when the choice is opened rather than carried on every list
   * row: counting each row's sibling ads inside the list query would mean a correlated
   * count over the whole report for all twenty rows on the page.
   */
  async getSkuAdScope(userId: string, marketplaceId: string, asin: string) {
    const { dbName } = await requireDb(userId);
    if (!marketplaceId) throw new Error('marketplace_id is required');
    const cleanAsin = String(asin ?? '').trim().toUpperCase();
    if (!cleanAsin) throw new Error('asin is required');

    const ads = await advertisingRepository.listProductAdsByAsin(dbName, marketplaceId, cleanAsin);
    const adGroups = new Set(ads.map(a => a.ad_group_id).filter(Boolean));
    const campaigns = new Set(ads.map(a => a.campaign_id).filter(Boolean));

    const known = await advertisingRepository
      .getProductAdStateSources(dbName, marketplaceId, ads.map(a => a.ad_id))
      .catch(() => new Map<string, { state: string | null; source: string | null }>());

    let enabled = 0, paused = 0, unknown = 0, pausedManually = 0;
    for (const a of ads) {
      const k = known.get(a.ad_id);
      if (!k?.state) { unknown++; continue; }
      if (k.state === 'ENABLED') enabled++;
      else {
        paused++;
        if (k.source === 'manual') pausedManually++;
      }
    }

    return {
      asin: cleanAsin,
      total_ads: ads.length,
      ad_groups: adGroups.size,
      campaigns: campaigns.size,
      enabled, paused, unknown,
      // Surfaced so the confirmation can say these will be left alone on an enable.
      paused_individually: pausedManually,
    };
  },

  /**
   * Pause or enable EVERY product ad carrying one ASIN, in one marketplace.
   *
   * Amazon has no SKU-level switch — a SKU is N independent product ads — so this
   * resolves the set and sends it as one bulk update (chunked at 100 by the client).
   *
   * The rule that makes this safe to reverse:
   *   - Pausing skips ads a user already paused on their own, leaving their
   *     'manual' marker intact, and stamps only the ads it actually pauses.
   *   - Enabling touches only the ads this action paused. An ad switched off
   *     individually stays off.
   * Without that, one "enable this SKU" would silently undo every per-ad decision the
   * user had made, and nothing in the UI would show what had been reversed.
   */
  async updateSkuAdStates(
    userId: string,
    body: ProductAdSkuStateUpdateRequest,
  ): Promise<{ asin: string; state: string; requested: number; applied: number; skipped: number; failed: number }> {
    const { dbName } = await requireDb(userId);
    if (!body.marketplace_id) throw new Error('marketplace_id is required');

    const asin = String(body.asin ?? '').trim().toUpperCase();
    if (!asin) throw new Error('asin is required');

    const state = String(body.state ?? '').trim().toUpperCase();
    if (state !== 'ENABLED' && state !== 'PAUSED') {
      throw new Error("state must be 'ENABLED' or 'PAUSED'");
    }

    const ads = await advertisingRepository.listProductAdsByAsin(dbName, body.marketplace_id, asin);
    if (!ads.length) throw new Error('No product ads found for this ASIN in this marketplace');

    const known = await advertisingRepository
      .getProductAdStateSources(dbName, body.marketplace_id, ads.map(a => a.ad_id))
      .catch(() => new Map<string, { state: string | null; source: string | null }>());

    const targets = ads.filter(a => {
      const k = known.get(a.ad_id);
      if (state === 'PAUSED') {
        // Already paused by hand: leave it, and leave its 'manual' marker, so enabling
        // the SKU later does not turn it back on.
        return !(k?.state === 'PAUSED' && k.source === 'manual');
      }
      // Enabling: only what this action paused. A null source means nobody here changed
      // it, so it is already in whatever state Amazon has and needs no call.
      return k?.source === 'sku_bulk';
    });

    const skipped = ads.length - targets.length;
    if (!targets.length) {
      return { asin, state, requested: ads.length, applied: 0, skipped, failed: 0 };
    }

    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id, body.profile_id);
    const results = await client.bulkUpdateProductAdStates(
      targets.map(a => ({ adId: a.ad_id, state })),
    );

    // Per-item codes, not the HTTP status: Amazon answers each ad independently inside
    // one 207, so only the ads it confirmed may be written locally.
    const ok = new Set<string>();
    for (const r of results) {
      const id = String(r.adId ?? r.campaignId ?? '');
      if (id && r.code === 'SUCCESS') ok.add(id);
    }

    const confirmed = targets.filter(a => ok.has(a.ad_id));
    changeEventService.recordInBackground(dbName, confirmed.map((a): ChangeEventInput => ({
      marketplace_id: body.marketplace_id, ad_type: 'SP',
      entity_type: 'product_ad', entity_id: a.ad_id, entity_label: a.asin ?? a.sku ?? null,
      campaign_id: a.campaign_id ?? null, ad_group_id: a.ad_group_id ?? null,
      field: 'state', old_value: state === 'PAUSED' ? 'ENABLED' : 'PAUSED', new_value: state, source: 'you',
    })));
    for (const a of confirmed) {
      const entry = {
        marketplace_id: body.marketplace_id,
        product_ad_id:  a.ad_id,
        state,
        campaign_id:    a.campaign_id,
        ad_group_id:    a.ad_group_id,
        asin:           a.asin,
        sku:            a.sku,
        state_source:   'sku_bulk',
      };
      try {
        const updated = await advertisingRepository.updateProductAdState(dbName, entry);
        if (updated === 0) await advertisingRepository.insertProductAdStates(dbName, [entry]);
      } catch (err) {
        logger.warn(`skuAdState: local write failed for ${a.ad_id} - ${(err as Error).message}`);
      }
    }

    const failed = targets.length - confirmed.length;
    if (failed > 0) {
      logger.warn(`skuAdState: ${failed}/${targets.length} ads rejected by Amazon for ${asin} (${dbName})`);
    }
    return { asin, state, requested: ads.length, applied: confirmed.length, skipped, failed };
  },

  // ── Wave 8: Day-Parting ────────────────────────────────────────────────────

  async listDayparting(userId: string, q: DaypartingQuery) {
    const { dbName } = await requireDb(userId);
    return advertisingRepository.listDayparting(dbName, q);
  },

  async createDayparting(userId: string, body: Record<string, unknown>) {
    const { dbName } = await requireDb(userId);
    if (!body['marketplace_id']) throw new Error('marketplace_id is required');
    if (!body['profile_name'] && !body['name']) throw new Error('profile_name is required');

    const id = await advertisingRepository.createDayparting(dbName, {
      name:                    String(body['profile_name'] ?? body['name'] ?? ''),
      campaign_type:           String(body['campaign_type'] ?? ''),
      marketplace_id:          String(body['marketplace_id']),
      days_data:               JSON.stringify(body['days_data'] ?? {}),
      timing_data:             JSON.stringify(body['timing_data'] ?? {}),
      campaign_list:           (body['campaign_list'] as Array<{ campaign_id: string; campaign_name?: string; marketplace_id?: string; ad_group?: unknown[]; keyword_type?: unknown[]; keyword?: unknown[] }>) ?? [],
      dayparting_configuration: (body['dayparting_configuration'] as Array<{ day_name: string; time_value: string; cell_value: number }>) ?? [],
    });

    changeEventService.recordInBackground(dbName, scheduleChange(body['marketplace_id'], Number(id), body['profile_name'] ?? body['name'], 'created'));
    return { id, message: 'Day-parting schedule created.' };
  },

  async updateDayparting(userId: string, id: number, body: Record<string, unknown>) {
    const { dbName } = await requireDb(userId);
    const existing = await advertisingRepository.getDaypartingById(dbName, id);
    if (!existing) throw new Error('Day-parting schedule not found');
    // Autopilot owns its grids and replaces them weekly; a hand edit would be silently undone.
    // Switching one off or deleting it stays allowed.
    if (existing['source'] === 'autopilot'
      && (body['dayparting_configuration'] !== undefined || body['campaign_list'] !== undefined)) {
      throw new Error('This schedule is managed by Autopilot. Turn off day-parting in Autopilot settings to edit it by hand.');
    }

    const updates: Parameters<typeof advertisingRepository.updateDayparting>[2] = {};
    if (body['profile_name'] !== undefined || body['name'] !== undefined)
      updates.name = String(body['profile_name'] ?? body['name']);
    if (body['campaign_type'] !== undefined)
      updates.campaign_type = String(body['campaign_type']);
    if (body['marketplace_id'] !== undefined)
      updates.marketplace_id = String(body['marketplace_id']);
    if (body['days_data'] !== undefined)
      updates.days_data = JSON.stringify(body['days_data']);
    if (body['timing_data'] !== undefined)
      updates.timing_data = JSON.stringify(body['timing_data']);
    if (body['status'] !== undefined)
      updates.status = body['status'] as number | string;
    if (body['campaign_list'] !== undefined)
      updates.campaign_list = body['campaign_list'] as typeof updates.campaign_list;
    if (body['dayparting_configuration'] !== undefined)
      updates.dayparting_configuration = body['dayparting_configuration'] as typeof updates.dayparting_configuration;

    await advertisingRepository.updateDayparting(dbName, id, updates);
    if (updates.status !== undefined) {
      const on = ['1', 'ACTIVE'].includes(String(updates.status).trim().toUpperCase());
      changeEventService.recordInBackground(dbName, scheduleChange(existing['marketplace_id'], id, existing['name'], on ? 'on' : 'off'));
    }
    return { message: 'Day-parting schedule updated.' };
  },

  async toggleDaypartingStatus(userId: string, id: number, status: string | number) {
    const { dbName } = await requireDb(userId);
    const existing = await advertisingRepository.getDaypartingById(dbName, id);
    if (!existing) throw new Error('Day-parting schedule not found');
    await advertisingRepository.toggleDaypartingStatus(dbName, id, String(status));
    const s = String(status).trim().toUpperCase();
    changeEventService.recordInBackground(dbName, scheduleChange(
      existing['marketplace_id'], id, existing['name'], s === '1' || s === 'ACTIVE' ? 'on' : 'off',
    ));
    return { message: `Day-parting schedule ${s === '1' || s === 'ACTIVE' ? 'activated' : 'deactivated'}.` };
  },

  async deleteDayparting(userId: string, id: number) {
    const { dbName } = await requireDb(userId);
    const existing = await advertisingRepository.getDaypartingById(dbName, id);
    if (!existing) throw new Error('Day-parting schedule not found');
    await advertisingRepository.deleteDayparting(dbName, id);
    changeEventService.recordInBackground(dbName, scheduleChange(existing['marketplace_id'], id, existing['name'], 'deleted'));
    return { message: 'Day-parting schedule deleted.' };
  },

  // ── Wave 9: Campaign Creation Helpers ──────────────────────────────────────

  async getKeywordTargetingSuggestions(userId: string, body: KeywordTargetingSuggestionsRequest) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
    const [raw, avgCpc] = await Promise.all([
      client.getKeywordTargetingSuggestions({
        asins: body.asins,
        adGroupId: body.ad_group_id,
        campaignId: (body as unknown as Record<string, string | undefined>)['campaign_id'],
      }),
      accountAvgCpc(dbName, body.marketplace_id),
    ]);
    // One row per keyword with a bid per match type, the shape the wizard's table reads.
    // A match type Amazon gave no bid for falls back to the account's 30-day CPC, not a flat 0.75.
    return groupKeywordRecommendations(raw, avgCpc || null, 10 ** getBidLimits(body.marketplace_id).decimals);
  },

  async getProductTargetingSuggestions(userId: string, body: ProductTargetingSuggestionsRequest) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
    const page = Math.max(1, Number(body.page ?? 1) || 1);
    const per = Math.min(50, Math.max(1, Number(body['per-page'] ?? body.limit ?? 10) || 10));
    const [raw, bid] = await Promise.all([
      client.getProductTargetingSuggestions({ asins: body.asins, maxResults: Math.min(page * per, 100) }),
      accountAvgCpc(dbName, body.marketplace_id),
    ]);
    const r = (raw ?? {}) as { recommendations?: Array<{ recommendedAsin?: string; themes?: string[] }>; nextCursor?: string | null };
    const all = (r.recommendations ?? []).filter((x) => x.recommendedAsin);
    return {
      // Amazon gives the ASIN and why (themes), not the product's title or picture.
      records: all.slice((page - 1) * per, page * per).map((x) => ({
        asin: x.recommendedAsin, recommendedAsin: x.recommendedAsin, product_name: (x.themes ?? []).join(', ') || x.recommendedAsin,
        image_url: null, item_price: null, suggested_bid: bid,
      })),
      pagination: { totalCount: all.length + (r.nextCursor && all.length >= page * per ? per : 0), page, page_size: per },
    };
  },

  async getCategoryTargetingSuggestions(userId: string, body: CategoryTargetingSuggestionsRequest) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
    return categorySuggestions(dbName, body.marketplace_id, client, body.asins);
  },

  /**
   * Brands this profile can run Sponsored Brands under, for the campaign-creation picker.
   *
   * Returns a normalized `[{ brand_entity_id, brand_name, brand_id }]` rather than Amazon's
   * raw shape, because Amazon has used several spellings across SB revisions and the picker
   * should not have to guess which one it got.
   *
   * If the live lookup fails or comes back empty, the brands already recorded on this
   * tenant's synced SB campaigns are used instead. That is the difference between a picker
   * that is merely stale and one that is empty — an account with existing SB campaigns can
   * always create another one, even while the brands endpoint is misbehaving.
   */
  async getBrandsListForCampaign(userId: string, q: BrandListRequest) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, q.marketplace_id);
    const params: Record<string, string> = {};
    if (q.keyword) params['keyword'] = q.keyword;
    if (q.pageSize) params['count'] = String(q.pageSize);

    let raw: unknown;
    try {
      raw = await client.getBrandsList(params);
    } catch (err) {
      logger.warn(`[getBrandsListForCampaign] live lookup failed: ${err instanceof Error ? err.message : String(err)}`);
      raw = null;
    }

    const rows = (Array.isArray(raw) ? raw : (raw as { brands?: unknown[] } | null)?.brands ?? []) as Record<string, unknown>[];
    const brands = rows
      .map(b => ({
        brand_entity_id: String(b['brandEntityId'] ?? b['brand_entity_id'] ?? ''),
        brand_name: String(b['brandRegistryName'] ?? b['brandName'] ?? b['name'] ?? ''),
        brand_id: b['brandId'] !== undefined ? String(b['brandId']) : undefined,
      }))
      .filter(b => b.brand_entity_id);

    if (brands.length) return brands;

    const known = await advertisingRepository
      .listKnownSbBrands(dbName, q.marketplace_id)
      .catch(() => [] as Array<{ brand_entity_id: string; brand_name: string }>);
    if (known.length) {
      logger.info(`[getBrandsListForCampaign] falling back to ${known.length} brand(s) from synced SB campaigns`);
    }
    return known;
  },

  /**
   * What the SD / TV wizards can target. SD: Amazon's recommendations for the chosen products
   * (categories and similar products), headed by the "similar products" dynamic segment. TV:
   * the content genres (the only TV targets Amazon accepts), a fixed list, no API call.
   */
  async getNewCampaignTargetingList(userId: string, q: { marketplace_id: string; ad_type?: string; asins?: string | string[]; tactic?: string }) {
    const adType = String(q.ad_type ?? '').toUpperCase();
    if (adType === 'TV' || adType === 'ST' || adType === 'SPONSORED_TV') return { records: STV_GENRES.map((g) => ({ ...g })) };
    const asins = (Array.isArray(q.asins) ? q.asins : String(q.asins ?? '').split(','))
      .map((a) => String(a).trim().toUpperCase()).filter((a) => /^[A-Z0-9]{10}$/.test(a));
    const similar = {
      id: 'similarProduct', item_name: 'Similar to the advertised products',
      description: "Amazon's dynamic segment: products like the ones you advertise.", expression_type: 'similarProduct', expression_value: 'similarProduct', kind: 'segment',
    };
    const tactic = String(q.tactic ?? '').toUpperCase() === 'T00030' ? 'T00030' : 'T00020';
    if (!asins.length) return { records: tactic === 'T00030' ? [...sdAudienceItems({}), similar] : [similar] };
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, q.marketplace_id);
    const raw = await client.getSdTargetRecommendations(asins, tactic).catch((e: Error) => {
      logger.warn(`[getNewCampaignTargetingList] SD recommendations failed: ${e.message}`);
      return null;
    }) as { recommendations?: { products?: Array<{ asin?: string; rank?: number }>; categories?: Array<{ category?: number; name?: string; path?: string[]; rank?: number }>; audiences?: Array<{ category?: string; audiences?: Array<{ audience?: string; name?: string }> }> } } | null;
    const recs = raw?.recommendations ?? {};
    return {
      records: [
        // Audience campaigns lead with the audiences; they can also take contextual targets.
        ...(tactic === 'T00030' ? sdAudienceItems(recs) : []),
        similar,
        ...(recs.categories ?? []).filter((c) => c.category).map((c) => ({
          id: `cat-${c.category}`, item_name: c.name ?? String(c.category), description: (c.path ?? []).join(' > '),
          expression_type: 'asinCategorySameAs', expression_value: String(c.category), kind: 'category',
        })),
        ...(recs.products ?? []).filter((p) => p.asin).slice(0, 50).map((p) => ({
          id: `asin-${p.asin}`, item_name: p.asin, description: `Recommended product to show your ad on (rank ${p.rank ?? '-'})`,
          expression_type: 'asinSameAs', expression_value: p.asin, kind: 'product',
        })),
      ],
    };
  },

  /**
   * Sponsored TV video: checked in the app against Amazon's rules first (no API call for a
   * video Amazon would refuse), then uploaded to the Creative Asset Library and registered.
   * The file is deleted afterwards whatever happens.
   */
  async uploadStVideo(userId: string, i: { marketplace_id: string; filePath: string; size: number; originalName: string; asins?: string[] }) {
    try {
      const probe = await probeMp4File(i.filePath);
      const check = checkStvVideo(probe, i.size, getMarketplaceById(i.marketplace_id)?.country_code ?? 'US');
      if (!check.ok) return { accepted: false, errors: check.errors, warnings: check.warnings, facts: check.facts };

      const { dbName } = await requireDb(userId);
      const client = new AmazonAdvertisingClient(dbName, i.marketplace_id);
      const name = amazonFileName(i.originalName);
      const url = await client.createAssetUploadLocation(name);
      await client.putFileToUploadLocation(url, i.filePath, i.size);
      const reg = await client.registerAsset({ url, name, asins: i.asins });
      if (!reg?.assetId) throw new Error('Amazon did not return an asset id for the video.');
      const failed = (Array.isArray(reg.failedSpecChecks) ? reg.failedSpecChecks : []) as Array<{ specProgramName?: string; specifications?: unknown }>;
      const tvFailed = failed.filter((f) => f.specProgramName === 'SPONSORED_TV');
      return {
        accepted: tvFailed.length === 0, asset_id: reg.assetId, version_id: reg.versionId ?? null, name,
        errors: tvFailed.length ? [`Amazon's own check refused the video for Sponsored TV: ${JSON.stringify(tvFailed[0]?.specifications ?? '').slice(0, 300)}`] : [],
        warnings: check.warnings, facts: check.facts,
      };
    } finally {
      await import('node:fs').then((fs) => fs.promises.unlink(i.filePath)).catch(() => undefined);
    }
  },

  async getNewCampaignProductList(userId: string, q: { marketplace_id: string; page?: string | number; 'per-page'?: string | number; search_key?: string }) {
    const { dbName } = await requireDb(userId);
    const { limit, offset, page } = buildPagination(q.page, q['per-page'] ?? 10);
    const { rows, total } = await advertisingRepository.listCampaignCreationProducts(
      dbName, { marketplace_id: q.marketplace_id, search_key: q.search_key }, limit, offset,
    );
    return { records: rows, pagination: buildPaginationMeta(page, limit, total) };
  },

  async getAdGroupListForCreation(userId: string, body: AdGroupListRequest) {
    const { dbName } = await requireDb(userId);
    const campaignIds = (body.campaign_list ?? [])
      .map(c => c.campaign_id)
      .filter(Boolean);
    const rows = await advertisingRepository.listAdGroupsByCampaigns(dbName, {
      marketplace_id: body.marketplace_id,
      campaign_ids: campaignIds.length ? campaignIds : undefined,
    });

    // The DB list is built from report tables, which are empty for most campaigns (no traffic
    // yet / report lag) — that leaves the ad-group picker blank. When specific campaigns were
    // requested and we found nothing for some of them, ask Amazon directly for the real ones.
    if (campaignIds.length) {
      const covered = new Set(rows.map(r => String(r['campaign_id'] ?? '')));
      const missing = campaignIds.map(String).filter(id => !covered.has(id));
      if (missing.length) {
        try {
          const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
          const live = await client.listSpAdGroupsByCampaigns(missing);
          for (const ag of live) {
            rows.push({
              campaign_id: ag.campaignId,
              ad_group_id: ag.adGroupId,
              ad_group_name: ag.name,
              campaign_name: null,
              campaign_type: 'SPONSORED_PRODUCTS',
            } as unknown as (typeof rows)[number]);
          }
        } catch (err) {
          logger.warn(
            `getAdGroupListForCreation: live ad-group lookup failed for ${missing.length} campaign(s): ` +
            `${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
    return rows;
  },

  /**
   * The wizard's Enter List / Upload boxes (and the "products with no campaign" popup):
   * the account's own products for these ASINs in this marketplace, plus the ASINs not found.
   */
  async checkProductByAsin(userId: string, body: CheckProductByAsinRequest) {
    const { dbName } = await requireDb(userId);
    const asins = (body.asins ?? body.product_asins ?? []).map((a) => String(a).trim().toUpperCase()).filter(Boolean);
    return productListOf(await advertisingRepository.findProductsByAsins(dbName, asins, body.marketplace_id), asins);
  },

  async getNegativeTargetingBrandSuggestionsForCampaign(userId: string, body: NegativeTargetingBrandRequest) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
    return client.getNegativeTargetingBrandSuggestions({ keyword: body.keyword ?? '' });
  },

  async getNegativeTargetingBrandSearchForCampaign(userId: string, q: NegativeTargetingBrandRequest) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, q.marketplace_id);
    const params: Record<string, string> = {};
    if (q.keyword) params['keyword'] = q.keyword;
    if (q.pageSize) params['count'] = String(q.pageSize);
    return client.getNegativeTargetingBrandSearch(params);
  },

  /**
   * ASINs typed or pasted into the campaign wizard (product targets, negative products), as
   * rows the wizard can add. Every well-formed ASIN is returned, ours or not: product targeting
   * mostly targets OTHER sellers' products, and this used to return only catalogue matches, in
   * a bare array the wizard did not read, so "Add" did nothing at all (Sleep Mate).
   */
  async checkProductTargetingByAsin(userId: string, body: ProductTargetingByAsinRequest) {
    const { dbName } = await requireDb(userId);
    const { valid, invalid } = parseAsinList(body.asins ?? []);
    if (!valid.length) return { records: [], invalid };
    // Amazon gives no bid for a typed ASIN: suggest the account's 30-day CPC, as the suggestion
    // list does. Without one the wizard's "suggested bid" was 0 and Amazon refused every target.
    const [known, suggestedBid] = await Promise.all([
      advertisingRepository.findProductsByAsins(dbName, valid, body.marketplace_id),
      body.marketplace_id ? accountAvgCpc(dbName, body.marketplace_id) : Promise.resolve(null),
    ]);
    const byAsin = new Map((known as Record<string, unknown>[]).map((r) => [String(r['asin1'] ?? '').toUpperCase(), r]));
    const records = valid.map((asin) => {
      const r = byAsin.get(asin);
      return {
        id: r?.['id'] ?? asin,
        asin,
        product_name: r?.['item_name'] ?? null,
        image_url: r?.['image_url'] ?? null,
        item_price: r?.['price'] ?? null,
        sku: r?.['seller_sku'] ?? null,
        suggested_bid: suggestedBid,
        in_catalog: !!r,
      };
    });
    return { records, invalid };
  },

  async getTargetingCategoriesListForCampaign(userId: string, body: TargetingCategoriesRequest) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
    return categorySuggestions(dbName, body.marketplace_id, client, body.asins);
  },

  async updateUserCampaignFilter(userId: string, body: UpdateCampaignFilterRequest) {
    const { dbName } = await requireDb(userId);
    await advertisingRepository.updateCampaignFilter(dbName, userId, JSON.stringify(body.campaign_filter));
    return { message: 'Campaign filter updated.' };
  },

  // ── Wave 9: Portfolio Management ────────────────────────────────────────────

  async createPortfolio(userId: string, body: CreatePortfolioRequest) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
    const payload: Record<string, unknown> = { name: body.name };
    if (body.state) payload['state'] = body.state;
    if (body.amount !== undefined || body.policy) {
      const built = portfolioBudgetBody({
        amount: body.amount, currencyCode: body.currency_code, policy: body.policy,
        startDate: body.start_date, endDate: body.end_date,
      });
      if (!built.ok) throw new Error(built.reason);
      payload['budget'] = built.budget;
    }
    const raw = await client.createPortfolio(payload);
    // Amazon response: { portfolios: { success: [{ portfolioId }], error: [] } }
    const raw2 = raw as Record<string, unknown>;
    const portfoliosObj = raw2['portfolios'] as Record<string, unknown> | undefined;
    const successList = (portfoliosObj?.['success'] as Record<string, unknown>[] | undefined) ?? [];
    const pid = successList[0]?.['portfolioId'];
    if (pid) {
      await advertisingRepository.upsertPortfolio(dbName, {
        portfolio_id: String(pid),
        name: body.name,
        state: body.state ?? 'ENABLED',
        ...storedBudget(payload['budget'] as Record<string, unknown> | undefined, body.currency_code),
        marketplace_id: body.marketplace_id,
      });
    }
    return raw;
  },

  async updatePortfolio(userId: string, body: UpdatePortfolioRequest) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
    const payload: Record<string, unknown> = { portfolioId: body.portfolio_id, name: body.name };
    if (body.state) payload['state'] = body.state;
    if (body.amount !== undefined || body.policy) {
      // What is left out (policy, dates, currency) stays as Amazon holds it: a new amount alone
      // changes only the amount, "No cap" (policy NO_CAP) removes the cap.
      let input = {
        amount: body.amount, currencyCode: body.currency_code, policy: body.policy,
        startDate: body.start_date, endDate: body.end_date,
      } as Parameters<typeof portfolioBudgetBody>[0];
      const given = normalizePortfolioPolicy(body.policy);
      if (given !== 'NO_CAP' && (!given || !body.currency_code || (given === 'DATE_RANGE' && !body.start_date))) {
        const live = await client.getPortfolioBudget(body.portfolio_id).catch(() => undefined);
        if (live) {
          input = {
            ...input,
            policy: body.policy ?? live['policy'],
            currencyCode: body.currency_code ?? (live['currencyCode'] as string | undefined),
            startDate: body.start_date ?? live['startDate'],
            endDate: body.end_date ?? live['endDate'],
          };
        }
      }
      const built = portfolioBudgetBody(input);
      if (!built.ok) throw new Error(built.reason);
      payload['budget'] = built.budget;
    }
    const before = payload['budget']
      ? await changeEventRepository.portfolio(dbName, body.marketplace_id, body.portfolio_id).catch(() => null)
      : null;
    const result = await client.updatePortfolio(payload);
    if (payload['budget']) {
      changeEventService.recordInBackground(dbName, [{
        marketplace_id: body.marketplace_id, entity_type: 'portfolio', entity_id: String(body.portfolio_id),
        entity_label: body.name ?? before?.name ?? null,
        field: 'budget', old_value: before?.budget ?? null,
        new_value: (payload['budget'] as Record<string, unknown>)['policy'] === 'NO_CAP' ? 0 : Number((payload['budget'] as Record<string, unknown>)['amount']),
        source: 'you',
      }]);
    }
    // Only a rename leaves the stored cap alone; a budget change writes what Amazon was sent.
    await advertisingRepository.upsertPortfolio(dbName, {
      portfolio_id: body.portfolio_id,
      name: body.name,
      state: body.state ?? 'ENABLED',
      ...(payload['budget']
        ? storedBudget(payload['budget'] as Record<string, unknown>, body.currency_code)
        : await advertisingRepository.portfolioBudgetOf(dbName, body.portfolio_id)),
      marketplace_id: body.marketplace_id,
    });
    return result;
  },

  // ── Wave 9: Budget Recommended Events ──────────────────────────────────────

  async getBudgetRecommendedEvents(userId: string, body: BudgetRecommendedEventsRequest) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
    return client.getBudgetRecommendedEvents(body.campaign_id);
  },

  // ── Wave 9: Report ──────────────────────────────────────────────────────────

  async getProductReportList(userId: string, q: ProductReportQuery) {
    const { dbName } = await requireDb(userId);
    const noPagination = q.no_pagination === true || q.no_pagination === 'true' || q.no_pagination === '1';
    const perPage = (q as any)['per-page'] ?? q.pageSize ?? 20;
    const { limit, offset, page } = buildPagination(q.page, perPage);

    let credentialId: number | undefined;
    if (q.profile_id) {
      try {
        const pool = (await import('../lib/tenant-db.js')).getTenantPool(dbName);
        const [adsCreds] = await pool.query<import('mysql2/promise').RowDataPacket[]>(
          `SELECT credential_details FROM user_credentials
           WHERE credential_type = 'Advertising-API' AND profile_id = ? AND deleted_at IS NULL LIMIT 1`,
          [q.profile_id],
        );
        const adsRow = (adsCreds as import('mysql2/promise').RowDataPacket[])[0];
        if (adsRow) {
          const details = JSON.parse(adsRow['credential_details'] as string ?? '{}') as Record<string, unknown>;
          const sellerAccountId = details['seller_id'] as string | undefined;
          if (sellerAccountId) {
            const [spCreds] = await pool.query<import('mysql2/promise').RowDataPacket[]>(
              `SELECT id FROM user_credentials
               WHERE credential_type = 'SP-API' AND profile_id = ? AND deleted_at IS NULL LIMIT 1`,
              [sellerAccountId],
            );
            const spRow = (spCreds as import('mysql2/promise').RowDataPacket[])[0];
            if (spRow) credentialId = spRow['id'] as number;
          }
        }
      } catch { /* fall back to marketplace_id filter */ }
    }

    const { rows, total } = await advertisingRepository.listProductReportData(
      dbName,
      { ...q, credential_id: credentialId },
      noPagination ? 10000 : limit,
      noPagination ? 0 : offset,
    );
    return { records: await withLaunch(dbName, q.marketplace_id ?? '', rows as Array<Record<string, unknown>>, 'asin1'), pagination: buildPaginationMeta(page, limit, total) };
  },

  getAdvertisementReportTypes(marketplaceId: string) {
    const types = [
      // Sponsored Products
      { event_type: 'Sponsored Products', event_name: 'spCampaigns' },
      { event_type: 'Sponsored Products', event_name: 'spAdvertisedProduct' },
      { event_type: 'Sponsored Products', event_name: 'adGroups' },
      { event_type: 'Sponsored Products', event_name: 'keywords' },
      { event_type: 'Sponsored Products', event_name: 'spSearchTerm' },
      { event_type: 'Sponsored Products', event_name: 'spTargeting' },
      { event_type: 'Sponsored Products', event_name: 'campaignPlacement' },
      { event_type: 'Sponsored Products', event_name: 'spPurchasedProduct' },
      // Sponsored Brands
      { event_type: 'Sponsored Brands', event_name: 'sbCampaigns' },
      { event_type: 'Sponsored Brands', event_name: 'sbAdGroup' },
      { event_type: 'Sponsored Brands', event_name: 'sbKeywords' },
      { event_type: 'Sponsored Brands', event_name: 'sbPurchasedProduct' },
      // Sponsored Display
      { event_type: 'Sponsored Display', event_name: 'sdCampaigns' },
      { event_type: 'Sponsored Display', event_name: 'sdAdGroup' },
      { event_type: 'Sponsored Display', event_name: 'sdTargeting' },
      { event_type: 'Sponsored Display', event_name: 'sdAdvertisedProduct' },
      // Sponsored TV
      { event_type: 'Sponsored TV', event_name: 'stCampaigns' },
      { event_type: 'Sponsored TV', event_name: 'stTargeting' },
      // Inventory
      { event_type: 'Inventory Reports', event_name: 'GET_MERCHANT_LISTINGS_ALL_DATA' },
    ];
    return types.map(t => ({ ...t, marketplace_id: marketplaceId }));
  },

  // ── Wave 9: Targeting module ──────────────────────────────────────────────

  async getTargetingKeywordList(userId: string, q: TargetingKeywordListQuery) {
    const { dbName } = await requireDb(userId);
    const perPage = (q as any)['per-page'] ?? q.pageSize ?? 20;
    const { limit, offset, page } = buildPagination(q.page, perPage);
    const { rows, total, sumData } = await advertisingRepository.listAllTargetingKeywords(dbName, q, limit, offset);
    return { records: rows, pagination: buildPaginationMeta(page, limit, total), sum_of_column_data: buildTargetingTotals(sumData) };
  },

  async getTargetingSearchTermList(userId: string, q: TargetingSearchTermQuery) {
    const { dbName } = await requireDb(userId);
    const perPage = (q as any)['per-page'] ?? q.pageSize ?? 20;
    const { limit, offset, page } = buildPagination(q.page, perPage);
    const { rows, total, sumData } = await advertisingRepository.listAllSearchTerms(dbName, q, limit, offset);
    // The Search Terms page reads clicks/cost/CPC/…/sales; the repository only returned
    // total_* keys, so every Total cell rendered empty ("$ $ $ % %").
    return { records: rows, pagination: buildPaginationMeta(page, limit, total), sum_of_column_data: buildTargetingTotals(sumData) };
  },

  async getTargetingProductSearchTermList(userId: string, q: TargetingProductSearchTermQuery) {
    const { dbName } = await requireDb(userId);
    const perPage = (q as any)['per-page'] ?? q.pageSize ?? 20;
    const { limit, offset, page } = buildPagination(q.page, perPage);
    const { rows, total, sumData } = await advertisingRepository.listProductSearchTermsFromAllSearchTerms(dbName, q, limit, offset);
    return { records: rows, pagination: buildPaginationMeta(page, limit, total), search_term_sum_data: sumData };
  },

  // Product & Audience Targeting page: non-keyword targets (SP product/category/auto, SD
  // product/audience) with performance over the selected date range.
  async getTargetingProductAudienceList(userId: string, q: TargetingProductAudienceQuery) {
    const { dbName } = await requireDb(userId);
    const perPage = (q as any)['per-page'] ?? q.pageSize ?? 20;
    const { limit, offset, page } = buildPagination(q.page, perPage);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { rows, total, sumData } = await targetingReportRepository.listProductAudienceTargets(
      dbName,
      {
        marketplace_id: q.marketplace_id || undefined,
        profile_id: q.profile_id || undefined,
        start_date,
        end_date,
        campaign_type: q.campaign_type || undefined,
        campaign_name: q.campaign_name || undefined,
        target_type: q.target_type || undefined,
        state: q.state || undefined,
        search: q.search || undefined,
        order_column: q.order_column || undefined,
        order_value: q.order_value || undefined,
      },
      limit,
      offset,
    );
    return { records: rows, pagination: buildPaginationMeta(page, limit, total), sum_of_column_data: sumData };
  },

  // ── Wave 9: Day-Parting Legacy ────────────────────────────────────────────

  async getDaypartingConfigurationById(userId: string, id: number) {
    const { dbName } = await requireDb(userId);
    return advertisingRepository.getDaypartingConfiguration(dbName, id);
  },

  async getDaypartingKeywordListLegacy(userId: string, q: DaypartingKeywordQuery) {
    const { dbName } = await requireDb(userId);

    // campaign_ids / ad_group_ids arrive as JSON-stringified arrays from the frontend
    const parseIds = (raw?: string): string[] | undefined => {
      if (!raw || raw === 'null' || raw === '[]' || raw === '') return undefined;
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return (parsed as unknown[]).map(String).filter(Boolean);
      } catch { /* fall through to comma-split */ }
      return raw.split(',').map(s => s.trim()).filter(Boolean);
    };

    const campaignIds = parseIds(q.campaign_ids);
    const adGroupIds = parseIds(q.ad_group_ids);

    if (q.type === 'ad_group') {
      return advertisingRepository.listAdGroupsByCampaigns(dbName, {
        marketplace_id: q.marketplace_id ?? '',
        campaign_ids: campaignIds,
      });
    }

    const parseKeywordTypes = (raw?: string): string[] | undefined => {
      if (!raw || raw === 'null' || raw === '[]' || raw === '') return undefined;
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return (parsed as unknown[]).map(String).filter(Boolean);
      } catch { /* fall through */ }
      return [raw];
    };

    return advertisingRepository.getDaypartingKeywords(dbName, {
      campaign_type: q.campaign_type,
      campaign_ids: campaignIds,
      ad_group_ids: adGroupIds,
      keyword_types: parseKeywordTypes(q.keyword_type),
      keywords: q.keyword ? [q.keyword] : undefined,
      search: q.search,
      type: q.type,
    });
  },

  async getDaypartingActionLogsList(userId: string, q: DaypartingActionLogsQuery) {
    const { dbName } = await requireDb(userId);
    // `per-page` is what ConvertParams serializes the page size as; pageSize is the
    // programmatic alias. Reading only pageSize pinned every request to the 20-row default.
    const { limit, offset, page } = buildPagination(q.page, q['per-page'] ?? q.pageSize);

    // The modal scopes the log to one schedule by its `day_parting_data.id`. History rows are
    // keyed by `adv_day_parting.id` + campaign_id, so translate before filtering. An id that
    // resolves to no campaigns yields an empty page rather than silently listing every
    // schedule's rows.
    const filters: Parameters<typeof advertisingRepository.getDaypartingActionLogs>[1] = {
      campaign_name: q.campaign_name ?? q.search,
      start_date: q.start_date,
      end_date: q.end_date,
      date: q.date,
      timing: q.timing,
    };

    const dayPartingDataId = Number(q.day_parting_id);
    if (Number.isFinite(dayPartingDataId) && dayPartingDataId > 0) {
      const scope = await advertisingRepository.resolveDaypartingScope(dbName, dayPartingDataId);
      if (!scope.campaignIds.length) {
        return { records: [], pagination: buildPaginationMeta(page, limit, 0) };
      }
      filters.campaign_ids = scope.campaignIds;
      filters.adv_day_parting_ids = scope.advDaypartingIds;
    }

    const { rows, total } = await advertisingRepository.getDaypartingActionLogs(dbName, filters, limit, offset);
    return { records: rows, pagination: buildPaginationMeta(page, limit, total) };
  },

  // ── Wave 10: File upload endpoints ────────────────────────────────────────

  async checkProductByFile(userId: string, marketplaceId: string, fileBuffer: Buffer) {
    const { dbName } = await requireDb(userId);
    const text = fileBuffer.toString('utf-8');
    const asins: string[] = text
      .split(/\r?\n/)
      .flatMap(line => line.split(',').map(v => v.trim().replace(/^"(.*)"$/, '$1')))
      .filter(v => /^[A-Z0-9]{10}$/i.test(v))
      .map(v => v.toUpperCase());
    return productListOf(await advertisingRepository.findProductsByAsins(dbName, asins, marketplaceId), asins);
  },

  async createStoresAssets(
    userId: string,
    marketplaceId: string,
    brandEntityId: string,
    mediaType: string | null,
    fileBuffer: Buffer,
    fileName: string,
  ) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, marketplaceId);
    return client.createStoresAssets(brandEntityId, mediaType, fileBuffer, fileName);
  },

  async syncProductImages(userId: string, marketplaceId: string) {
    const { dbName } = await requireDb(userId);
    const pool = (await import('../lib/tenant-db.js')).getTenantPool(dbName);

    // Get SP-API credential
    const [credRows] = await pool.query<import('mysql2/promise').RowDataPacket[]>(
      `SELECT credential_details FROM user_credentials
       WHERE credential_type = 'SP-API' AND marketplace_id = ? AND deleted_at IS NULL LIMIT 1`,
      [marketplaceId],
    );
    if (!(credRows as import('mysql2/promise').RowDataPacket[]).length) {
      throw new Error('No SP-API credential found for this marketplace');
    }
    let credDetails: { client_id: string; client_secret: string; refresh_token: string; region?: string };
    try {
      credDetails = JSON.parse(
        (credRows as import('mysql2/promise').RowDataPacket[])[0]['credential_details'] as string,
      ) as typeof credDetails;
    } catch {
      throw new Error('The SP-API credential could not be read. Please reconnect Seller Central.');
    }

    // Refresh LWA access token (shared helper: 15 s timeout, no stale pooled socket)
    const tokenData = await lwaRefresh(
      { refresh_token: credDetails.refresh_token, client_id: credDetails.client_id, client_secret: credDetails.client_secret },
      {
        httpError: (_status, body) => {
          let code = 'unknown';
          try { code = String((JSON.parse(body) as Record<string, unknown>)['error'] ?? 'unknown'); } catch { /* not JSON */ }
          return new Error(`LWA token refresh failed: ${code}`);
        },
      },
    );
    if (!tokenData.access_token) throw new Error('LWA token refresh failed: unknown');
    const accessToken = tokenData.access_token;

    // Determine SP-API host from region
    const spHost = spApiHostFor(credDetails.region ?? 'us-east-1');

    // Get ASINs that need image sync
    const asins = await advertisingRepository.getAsinsForImageSync(dbName, marketplaceId);
    if (!asins.length) return { updated: 0, total: 0 };

    // Call Catalog API in batches of 20
    const BATCH = 20;
    let updated = 0;

    for (let i = 0; i < asins.length; i += BATCH) {
      const batch = asins.slice(i, i + BATCH);
      try {
        const url = `https://${spHost}/catalog/2022-04-01/items?identifiers=${encodeURIComponent(batch.join(','))}&identifiersType=ASIN&includedData=images,summaries&marketplaceIds=${encodeURIComponent(marketplaceId)}`;
        const resp = await fetch(url, {
          headers: {
            'x-amz-access-token': accessToken,
            'Content-Type':       'application/json',
          },
          signal: AbortSignal.timeout(30_000),
        });
        if (!resp.ok) continue;

        const data = await resp.json() as {
          items?: Array<{
            asin: string;
            images?: Array<{
              marketplaceId: string;
              images: Array<{ variant: string; link: string }>;
            }>;
            summaries?: Array<{
              marketplaceId: string;
              itemName?: string;
              brand?: string;
              brandName?: string;
            }>;
          }>;
        };

        for (const item of data.items ?? []) {
          const mktImages = item.images?.find(x => x.marketplaceId === marketplaceId)
            ?? item.images?.[0];
          const link = mktImages?.images?.find(x => x.variant === 'MAIN')?.link
            ?? mktImages?.images?.[0]?.link;
          const summary = item.summaries?.find(x => x.marketplaceId === marketplaceId)
            ?? item.summaries?.[0];
          const itemName  = summary?.itemName;
          const brandName = summary?.brand ?? summary?.brandName;
          if (link || itemName || brandName) {
            await advertisingRepository.upsertProductCatalogData(dbName, item.asin, marketplaceId, {
              imageUrl:  link,
              itemName,
              brandName,
            });
            if (link) updated++;
          }
        }
      } catch { /* skip failed batch */ }
    }

    return { updated, total: asins.length };
  },
};
