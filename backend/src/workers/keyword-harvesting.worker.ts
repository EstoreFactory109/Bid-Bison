/**
 * keyword-harvesting.worker.ts
 *
 * Implements the "search_term" rule type automation.
 *
 * For each active rule of type 'search_term':
 *   1. Fetch 30-day aggregate metrics for every search term in the
 *      configured campaigns (from sp_search_term_report).
 *   2. Evaluate the rule's criteria (ACoS, ROAS, sales, clicks, etc.).
 *   3. Skip search terms that already exist as keywords in the campaign (any match
 *      type, not archived — from the synced reports AND the full keyword list bid-sync
 *      mirrors), are negative keywords there, were harvested into it by Bid Bison
 *      recently, OR were already processed today (dedup guard). Text is compared
 *      case- and whitespace-insensitively.
 *   4. Create the qualifying search terms as ENABLED keywords via Amazon
 *      Advertising API (default EXACT match; rule can override via filtered_by).
 *      An ASIN search term ("b0…") is a product, never a keyword: it becomes a manual SP
 *      PRODUCT target (ASIN_SAME_AS) in the same ad group, deduped against the campaign's
 *      existing / negated product targets; when negated it becomes a negative product
 *      target in each ad group of the exclusion campaigns. Each ASIN action is logged with
 *      Amazon's own per-item outcome.
 *   5. Independently, if the rule has a separate negative_criteria AND
 *      move_to_negative_targeting_ids: evaluate each term against that criteria
 *      and add wasteful terms as NEGATIVE_EXACT/PHRASE keywords in those campaigns
 *      (stops wasted spend). A term promoted as a keyword is never also negated.
 *   6. Log every action in adv_applied_rule_logs.
 *
 * Runs daily at 06:00 AM — after fresh report data lands.
 */

import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { Worker }                          from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import type { Pool, RowDataPacket }         from 'mysql2/promise';
import { redisConnection }                  from '../queues/redis.js';
import { getTenantPool }                    from '../lib/tenant-db.js';
import { ensureAppliedRuleLogSchema }   from '../lib/applied-rule-log-schema.js';
import { isRuleDueToday, nextDueDate } from '../utils/rule-schedule.util.js';
import { AmazonAdvertisingClient }          from '../lib/amazon-advertising.client.js';
import { QUEUE_NAMES }                      from '../lib/queue.js';
import { evaluateRule }                     from '../utils/rule-engine.util.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { capBid } from '../utils/max-bid.util.js';
import { maxBidResolver } from '../repositories/max-bid.repository.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { logger }                           from '../utils/logger.js';
import { dataFetchGate }                    from '../services/data-fetch-gate.service.js';
import { subscriptionPauseGate }            from '../services/subscription-pause-gate.service.js';
import type { RuleEvaluationJobData }        from '../types/advertising.types.js';
import { HARVEST_RULE_NAMES, NEGATE_IN_SOURCE_CAMPAIGN } from '../constants/automation-rule-names.js';
import { autopilotRepository }              from '../repositories/autopilot.repository.js';
import {
  keywordEntityRepository,
  normalizeKeywordText,
} from '../repositories/keyword-entity.repository.js';
import {
  productTargetEntityRepository,
  asinFromSearchTerm,
  ASIN_SAME_AS,
} from '../repositories/product-target-entity.repository.js';
import type { SpAsinTargetItem, SpNegativeAsinTargetItem } from '../lib/amazon-advertising.client.js';
import { changeEventService, type ChangeEventInput } from '../services/change-event.service.js';
import { safeJson } from '../utils/json.util.js';
import { todayYmd as today, ymd } from '../utils/time.util.js';
import { negateLogSql, HARVEST_NO_DESTINATION_KIND, noDestinationMessage } from '../utils/harvest-log.util.js';

// ─── helpers ─────────────────────────────────────────────────────────────────

/** Normalizes a value that may be a legacy raw scalar string (rules saved before multi-select
 * match-type support existed) or a JSON-stringified array (rules saved after) into a plain
 * string array. Unlike safeJson, a JSON.parse failure means "this is an old single value" —
 * it gets wrapped into a 1-element array, never silently dropped. */
export function toStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (v === null || v === undefined || v === '') return [];
  if (typeof v === 'string') {
    try {
      const parsed = JSON.parse(v);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // not JSON — a legacy scalar value, fall through to wrap it below
    }
    return [v];
  }
  return [String(v)];
}

export function lookback(days = 30): { start: string; end: string } {
  const end   = new Date();
  end.setDate(end.getDate() - 1);
  const start = new Date(end);
  start.setDate(start.getDate() - (days - 1));
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return { start: fmt(start), end: fmt(end) };
}


// The Rule Book form stores criteria thresholds as strings and nests campaigns + the
// harvested-keyword match type inside a `filtered_by` OBJECT. The rule engine wants numeric
// thresholds, a campaign_list map, and a match_type. Normalize the form shape here (mirrors
// normalizeFormSubRule in rule-evaluation.worker.ts). Canonical shapes pass through unchanged.

/** Coerce each criteria condition's `value` to a number (form stores it as a string). */
export function coerceCriteria(raw: unknown): unknown[] {
  const arr = safeJson<unknown[]>(raw, []);
  if (!Array.isArray(arr)) return [];
  return arr.map((c) => {
    const cond = (c ?? {}) as Record<string, unknown>;
    return { ...cond, value: Number(cond['value']) };
  });
}

/** Extract { campaignIds map, match types } from a form-shaped OR canonical filtered_by.
 * `matchTypes` is always an array — one element for a legacy single-select rule, one-or-more
 * for a rule saved after multi-select match-type support shipped. */
export function normalizeScope(sub: Record<string, unknown>): {
  campaignList: Record<string, string>;
  matchTypes: string[];
} {
  const rawFb = safeJson<unknown>(sub['filtered_by'], null);
  let campaignList = safeJson<Record<string, string>>(sub['campaign_list'], {});
  let matchTypes: string[] = [];

  if (rawFb && !Array.isArray(rawFb) && typeof rawFb === 'object') {
    // Form shape: filtered_by is an object with a campaign_list array + keyword_match_type.
    const obj = rawFb as Record<string, unknown>;
    const camps = Array.isArray(obj['campaign_list']) ? obj['campaign_list'] : [];
    if (camps.length) {
      const m: Record<string, string> = {};
      for (const c of camps as Record<string, unknown>[]) {
        const id = c?.['campaign_id'];
        if (id != null && id !== '') m[String(id)] = String(c?.['campaign_name'] ?? '');
      }
      campaignList = m;
    }
    matchTypes = toStringArray(obj['keyword_match_type']);
  } else if (Array.isArray(rawFb)) {
    // Canonical shape: filtered_by is an array of { field, value } — collect every
    // match_type entry rather than just the first, in case more than one is ever stored this way.
    // `f?.` and the value guard are load-bearing: a null element (a corrupt
    // column, or JSON.stringify turning an undefined entry into null) used to
    // throw a TypeError here and abort the whole harvesting run for the rule,
    // rather than degrading to "no match-type filter" the way the form branch
    // above already does.
    matchTypes = (rawFb as Array<{ field?: unknown; value?: unknown } | null | undefined>)
      .filter(f => f?.field === 'match_type')
      .map(f => String(f?.value ?? ''))
      .filter(Boolean);
  }

  return { campaignList, matchTypes };
}

/** Normalize a list of campaign ids that may arrive as strings or as { campaign_id } objects. */
export function normalizeCampaignIds(raw: unknown): string[] {
  const arr = safeJson<unknown[]>(raw, []);
  if (!Array.isArray(arr)) return [];
  return arr
    .map((v) => (v && typeof v === 'object' ? (v as Record<string, unknown>)['campaign_id'] : v))
    .map((v) => String(v ?? '').trim())
    .filter(Boolean);
}

// ─── dedup guard ──────────────────────────────────────────────────────────────

async function alreadyHarvestedToday(
  pool: Pool,
  ruleId: number,
  marketplaceId: string,
): Promise<Set<string>> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_text FROM adv_applied_rule_logs
     WHERE rule_id = ? AND marketplace_id = ? AND DATE(created_at) = ?
       AND rule_type = 'search_term'`,
    [ruleId, marketplaceId, today()],
  ).catch(() => [[] as RowDataPacket[], null]);
  return new Set((rows as RowDataPacket[]).map(r => normalizeKeywordText(r['keyword_text'])));
}

// ─── existing keyword check ───────────────────────────────────────────────────

async function getExistingKeywords(
  pool: Pool,
  campaignId: string,
  marketplaceId: string,
): Promise<Set<string>> {
  // The keyword text is stored in `targeting` on synced rows; the legacy `keyword` column is
  // NULL on real tenants. Without COALESCE this guard matched nothing and the worker would
  // re-attempt keywords that already exist (Amazon then rejects them as duplicates).
  //
  // Archived keywords do not count (Amazon allows a fresh keyword where one was archived);
  // paused ones do — the keyword is still there, and a second copy would be rejected.
  //
  // all_targeting_list only knows keywords that served in the last 30 days, so three more
  // sources are added: the full keyword list bid-sync mirrors from Amazon, the campaign's
  // negative keywords (a positive keyword next to a negative of the same text never serves),
  // and what Bid Bison itself harvested into the campaign that no sync has picked up yet.
  const [[rows], blocked, [logRows]] = await Promise.all([
    pool.query<RowDataPacket[]>(
      `SELECT COALESCE(NULLIF(keyword, ''), targeting) AS kw FROM all_targeting_list
       WHERE campaign_id = ? AND marketplace_id = ?
         AND COALESCE(NULLIF(keyword, ''), targeting) IS NOT NULL
         AND match_type IN ('EXACT', 'PHRASE', 'BROAD')
         AND COALESCE(UPPER(ad_keyword_status), '') <> 'ARCHIVED'`,
      [campaignId, marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null] as const),
    keywordEntityRepository.listBlockedTermsForCampaign(pool, marketplaceId, campaignId),
    pool.query<RowDataPacket[]>(
      `SELECT keyword_text AS kw FROM adv_applied_rule_logs
       WHERE campaign_id = ? AND marketplace_id = ? AND rule_type = 'search_term'
         AND status = 'success'
         AND NOT ${negateLogSql()}
         AND created_at >= NOW() - INTERVAL 30 DAY`,
      [campaignId, marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null] as const),
  ]);
  const out = new Set<string>(blocked);
  for (const r of [...(rows as RowDataPacket[]), ...(logRows as RowDataPacket[])]) {
    const k = normalizeKeywordText(r['kw']);
    if (k) out.add(k);
  }
  return out;
}

// ─── log helper ───────────────────────────────────────────────────────────────

async function writeLog(
  pool: Pool,
  p: {
    ruleId: number; masterId: number; marketplaceId: string;
    campaignId: string; campaignName: string;
    adGroupId: string; adGroupName: string;
    keywordText: string; matchType: string;
    bid: number;
    displayText: string; remark?: string;
    status: string;
  },
): Promise<void> {
  // Widen status int → VARCHAR on legacy tenants before writing, so 'success' /
  // 'dry_run' / 'failed' are stored verbatim instead of coercing to 0. Memoized.
  await ensureAppliedRuleLogSchema(pool);
  await pool.query(
    `INSERT INTO adv_applied_rule_logs
       (date, rule_type, rule_id, master_rule_id, advertising_type,
        campaign_id, campaign_name, ad_group_id, ad_group_name,
        keyword_text, match_type, new_bid,
        display_change_text, remark, marketplace_id, status, created_at, updated_at)
     VALUES (?,?,?,?,?, ?,?,?,?, ?,?,?, ?,?,?,?, NOW(),NOW())`,
    [
      today(), 'search_term', p.ruleId, p.masterId, 'SPONSORED_PRODUCTS',
      p.campaignId, p.campaignName, p.adGroupId, p.adGroupName,
      p.keywordText, p.matchType, p.bid,
      p.displayText, p.remark ?? null,
      p.marketplaceId, p.status,
    ],
  ).catch(e => logger.warn(`keyword-harvest: log insert failed: ${e.message}`));
}

// ─── harvest execution per sub-rule ──────────────────────────────────────────

/** One ASIN action waiting for Amazon's per-item answer before it is logged. */
interface PendingAsinLog {
  campaignId: string; campaignName: string; adGroupId: string; adGroupName: string;
  asin: string; bid: number; displayText: string;
  /** Indices into the create array this term produced (one per destination ad group). */
  itemIdx: number[];
  /** Set when the term was not sent at all (e.g. no destination ad group known). */
  failReason?: string;
}

/** The campaign_id → AUTO/MANUAL map for a set of campaigns, from the campaign sync. */
async function getTargetingTypes(pool: Pool, marketplaceId: string, campaignIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!campaignIds.length) return out;
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT campaign_id, MAX(targeting_settings) AS targeting_settings FROM all_campaign_list
      WHERE marketplace_id = ? AND campaign_id IN (${campaignIds.map(() => '?').join(',')})
      GROUP BY campaign_id`,
    [marketplaceId, ...campaignIds],
  ).catch(() => [[] as RowDataPacket[], null] as const);
  for (const r of (rows ?? []) as RowDataPacket[]) {
    out.set(String(r['campaign_id']), String(r['targeting_settings'] ?? '').toUpperCase());
  }
  return out;
}

/** Collapse Amazon's per-item results for one term into a log status + remark. */
function asinOutcome(
  results: Array<{ code?: string; details?: string } | undefined>,
  idx: number[],
): { status: 'success' | 'failed'; remark?: string } {
  const failures = idx
    .map((i) => results[i])
    .filter((r) => !r || String(r.code ?? '').toUpperCase() !== 'SUCCESS')
    .map((r) => (r ? `${r.code}${r.details ? `: ${r.details}` : ''}` : 'NO_RESPONSE'));
  if (!failures.length) return { status: 'success' };
  const remark = `${failures.length}/${idx.length} rejected by Amazon - ${failures[0]}`.slice(0, 250);
  return failures.length === idx.length ? { status: 'failed', remark } : { status: 'success', remark };
}

/** What one sub-rule run did, for the Autopilot diary. Never what Amazon was sent. */
export interface HarvestRunResult {
  /** Terms put forward to be added as keywords or product targets. */
  harvested: number;
  /** Winning terms left out because they sold in an automatic campaign (no place to add them). */
  skippedAutoTerms: Set<string>;
}

export async function executeHarvestRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
): Promise<HarvestRunResult> {
  const result: HarvestRunResult = { harvested: 0, skippedAutoTerms: new Set() };
  const ruleId       = Number(sub['id']);
  // Harvested keywords are created with a bid, so they need the marketplace's floor and
  // precision exactly as the rule engine's own bid paths do. In JPY that means a whole yen.
  const { minBid, decimals: bidDecimals } = getBidLimits(data.marketplaceId);
  const bidFloor     = minBid ?? 0.02;
  const maxSp        = (await maxBidResolver(data.dbName, data.marketplaceId))('SP');
  const cur          = currencySymbolFor(data.marketplaceId);
  const criteria     = coerceCriteria(sub['criteria']);
  const negCriteria  = coerceCriteria(sub['negative_criteria']);
  const { campaignList, matchTypes } = normalizeScope(sub);
  const negTargetIds = normalizeCampaignIds(sub['move_to_negative_targeting_ids']);
  const negTypes      = toStringArray(sub['move_to_negative_targeting_type']);
  const campaignIds  = Object.keys(campaignList).filter(Boolean);

  // Negatives run only when the rule has a separate wasteful-term criteria AND target
  // campaigns to add them to. This is independent of the harvest (positive) criteria, so a
  // rule may block wasteful terms without harvesting (Autopilot with harvesting switched off).
  const negativesEnabled = negCriteria.length > 0 && negTargetIds.length > 0;
  // "The campaign where it wasted": each term is blocked only where it spent without selling.
  const negateInSource = negTargetIds.includes(NEGATE_IN_SOURCE_CAMPAIGN);
  const fixedNegTargets = negTargetIds.filter((id) => id !== NEGATE_IN_SOURCE_CAMPAIGN);
  const negTargetsFor = (sourceCampaignId: string): string[] =>
    [...new Set([...(negateInSource ? [sourceCampaignId] : []), ...fixedNegTargets])];
  const harvestEnabled = criteria.length > 0;
  if ((!harvestEnabled && !negativesEnabled) || !campaignIds.length) return result;
  // One or more negative match types now, not just one — a legacy rule's single scalar value
  // normalizes to a 1-element array above, so this whitelist-filter behaves identically for it.
  const NEG_MATCH_TYPES = ['NEGATIVE_EXACT', 'NEGATIVE_PHRASE'] as const;
  const safeNegTypes = negTypes
    .map(t => t.toUpperCase())
    .filter((t): t is typeof NEG_MATCH_TYPES[number] => (NEG_MATCH_TYPES as readonly string[]).includes(t));
  const resolvedNegTypes = safeNegTypes.length ? safeNegTypes : (['NEGATIVE_EXACT'] as const);

  // Determine target match type(s) — EXACT default, overridable via the rule's match type(s).
  const TARGET_MATCH_TYPES = ['EXACT', 'PHRASE', 'BROAD'] as const;
  const safeMatchTypes = matchTypes
    .map(t => t.toUpperCase())
    .filter((t): t is typeof TARGET_MATCH_TYPES[number] => (TARGET_MATCH_TYPES as readonly string[]).includes(t));
  const resolvedMatchTypes = safeMatchTypes.length ? safeMatchTypes : (['EXACT'] as const);

  const harvestedToday = await alreadyHarvestedToday(pool, ruleId, data.marketplaceId);

  // ── Fetch search term metrics per campaign ──
  const campaignPh = campaignIds.map(() => '?').join(',');
  const [stRows] = await pool.query<RowDataPacket[]>(
    `SELECT
       search_term, MAX(keyword) AS keyword, MAX(keyword_id) AS keyword_id,
       campaign_id, MAX(campaign_name) AS campaign_name,
       MAX(ad_group_id) AS ad_group_id, MAX(ad_group_name) AS ad_group_name,
       IFNULL(SUM(impressions),0) AS impressions,
       IFNULL(SUM(clicks),0)      AS clicks,
       ROUND(IFNULL(SUM(cost),0),2)    AS spend,
       ROUND(IFNULL(SUM(sales14d),0),2) AS sales,
       IFNULL(SUM(purchases14d),0) AS orders,
       ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales14d),0))*100,0),2) AS acos,
       ROUND(IFNULL(SUM(sales14d)/NULLIF(SUM(cost),0),0),2)       AS roas,
       ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2)        AS cpc,
       ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) AS ctr,
       ROUND(IFNULL((SUM(purchases14d)/NULLIF(SUM(clicks),0))*100,0),2) AS cvr
     FROM sp_search_term_report
     WHERE marketplace_id = ? AND campaign_id IN (${campaignPh})
       AND report_date BETWEEN ? AND ?
       AND search_term IS NOT NULL AND search_term != ''
     GROUP BY search_term, campaign_id
     HAVING SUM(impressions) > 0`,
    [data.marketplaceId, ...campaignIds, start, end],
  ).catch(() => [[] as RowDataPacket[], null]);

  const searchTerms = stRows as RowDataPacket[];
  if (!searchTerms.length) return result;

  // ── Build existing-keyword lookup per campaign ──
  // ASINs already product-targeted (or negated) in the campaign share the set: a lower-case
  // ASIN is its own normalised text, and the harvest log rows (keyword_text = the ASIN) are
  // already read by getExistingKeywords.
  const existingMap = new Map<string, Set<string>>();
  for (const cid of campaignIds) {
    const [kw, asins] = await Promise.all([
      getExistingKeywords(pool, cid, data.marketplaceId),
      productTargetEntityRepository.listTargetedAsinsForCampaign(pool, data.marketplaceId, cid),
    ]);
    for (const a of asins) kw.add(a);
    existingMap.set(cid, kw);
  }
  // Manual product targets cannot go into an auto-targeting ad group.
  const targetingTypes = await getTargetingTypes(pool, data.marketplaceId, campaignIds);

  const toCreate:   Array<{ campaign_id: string; ad_group_id: string; keyword_text: string; match_type: 'EXACT' | 'PHRASE' | 'BROAD'; bid: number; state: 'ENABLED' }> = [];
  const toNegative: Array<{ campaign_id: string; ad_group_id?: string; keyword_text: string; match_type: string }> = [];
  // ASIN search terms → product targets / negative product targets, logged after Amazon answers.
  const toCreateAsin:   SpAsinTargetItem[] = [];
  const toNegativeAsin: SpNegativeAsinTargetItem[] = [];
  const asinHarvestLogs:  PendingAsinLog[] = [];
  const asinNegativeLogs: PendingAsinLog[] = [];
  const negatedAsinCache = new Map<string, { adGroups: string[]; negated: Set<string> }>();
  const negatedAsinsFor = async (cid: string) => {
    let hit = negatedAsinCache.get(cid);
    if (!hit) {
      const [adGroups, negated] = await Promise.all([
        productTargetEntityRepository.listAdGroupIdsForCampaign(pool, data.marketplaceId, cid),
        productTargetEntityRepository.listNegatedAsinsForCampaign(pool, data.marketplaceId, cid),
      ]);
      hit = { adGroups, negated };
      negatedAsinCache.set(cid, hit);
    }
    return hit;
  };
  const harvestedKeys = new Set<string>(); // terms promoted this run, never negate these
  // For History: what Amazon accepted, written once the answers are in.
  const historyRows: ChangeEventInput[] = [];
  const campaignNames = new Map<string, string>();
  const historyBase = { marketplace_id: data.marketplaceId, ad_type: 'SP' as const, source: 'harvest' as const, source_id: masterId || ruleId };
  const okAt = (results: Array<{ code?: string } | undefined> | undefined, i: number): boolean =>
    String(results?.[i]?.code ?? '').toUpperCase() === 'SUCCESS';
  const logStatus = data.mode === 'live' ? 'success' : 'dry_run';
  let evaluated = 0, matched = 0, negated = 0, skippedAutoAsins = 0, skippedAutoKeywords = 0;

  for (const st of searchTerms) {
    evaluated++;
    const term       = String(st['search_term'] ?? '').trim().replace(/\s+/g, ' ');
    const campaignId = String(st['campaign_id'] ?? '');
    const termKey    = normalizeKeywordText(term);

    if (!term) continue;
    if (harvestedToday.has(termKey)) continue; // already processed today (harvest or negative)
    // An ASIN search term is a product: it is harvested as a product target and blocked as a
    // negative product target — never as a keyword, which would target the ten characters.
    const asin = asinFromSearchTerm(term);

    const adGroupId   = String(st['ad_group_id'] ?? '');
    const campaignName= String(st['campaign_name'] ?? '');
    const adGroupName = String(st['ad_group_name'] ?? '');
    if (campaignName) campaignNames.set(campaignId, campaignName);

    const metrics = {
      impressions: Number(st['impressions'] ?? 0),
      clicks:      Number(st['clicks'] ?? 0),
      spend:       Number(st['spend'] ?? 0),
      sales:       Number(st['sales'] ?? 0),
      orders:      Number(st['orders'] ?? 0),
      acos:        Number(st['acos'] ?? 0),
      roas:        Number(st['roas'] ?? 0),
      cpc:         Number(st['cpc'] ?? 0),
      ctr:         Number(st['ctr'] ?? 0),
      cvr:         Number(st['cvr'] ?? 0),
    };

    // ── Harvest: promote profitable terms to enabled keywords (ASINs: product targets) ──
    const existing = existingMap.get(campaignId) ?? new Set();
    // An ASIN from an auto-targeting campaign: its own ad group cannot hold a manual product
    // target, so the rule has nowhere to put it — left for the seller (Keyword Harvesting page).
    const asinFromAuto = !!asin && targetingTypes.get(campaignId) === 'AUTO';
    // Same for a keyword: Amazon takes no keywords in an auto-targeting ad group, so creating
    // one there is always refused, and its log row (written as success before Amazon answers)
    // then hid the term for 30 days. Left out until the rule can name a manual campaign.
    const keywordFromAuto = !asin && targetingTypes.get(campaignId) === 'AUTO';
    // An empty criteria list passes everything, so no criteria must mean no harvesting.
    if (harvestEnabled && !existing.has(termKey) && evaluateRule({ criteria: criteria as never }, metrics).passed) {
      // Bid = average CPC from the search term data, floored and rounded in the
      // marketplace's own currency — a 0.02 floor is meaningless in yen, and rounding one
      // to 2 decimals produces a quantity that currency does not have.
      const factor       = 10 ** bidDecimals;
      const suggestedBid = Math.max(Number(st['cpc'] ?? bidFloor), bidFloor);
      // Never above the seller's max bid for Sponsored Products (account_max_bids).
      const bid          = capBid(Math.max(Math.round(suggestedBid * factor) / factor, bidFloor), maxSp, bidDecimals);

      if (asinFromAuto) {
        skippedAutoAsins++;
        result.skippedAutoTerms.add(termKey);
      } else if (keywordFromAuto) {
        skippedAutoKeywords++;
        result.skippedAutoTerms.add(termKey);
      } else if (asin) {
        matched++;
        // One product target in the ad group where the ASIN converted, at the same bid a
        // keyword would get. Match types do not apply to a product target.
        asinHarvestLogs.push({
          campaignId, campaignName, adGroupId, adGroupName, asin, bid,
          displayText: `Harvest ASIN "${asin}" as product target @ ${cur}${bid} (ROAS=${metrics.roas} ACoS=${metrics.acos}%)`,
          itemIdx: [toCreateAsin.length],
        });
        toCreateAsin.push({ campaign_id: campaignId, ad_group_id: adGroupId, asin, bid, state: 'ENABLED' });
        harvestedKeys.add(termKey);
        existing.add(termKey);
      } else {
        matched++;

        // One keyword per selected match type — a legacy single-select rule creates exactly
        // one (its resolvedMatchTypes array has exactly one element), unchanged from before.
        for (const mt of resolvedMatchTypes) {
          toCreate.push({
            campaign_id:  campaignId,
            ad_group_id:  adGroupId,
            keyword_text: term,
            match_type:   mt as 'EXACT' | 'PHRASE' | 'BROAD',
            bid,
            state:        'ENABLED' as const,
          });
        }
        harvestedKeys.add(termKey);

        const matchTypeLabel = resolvedMatchTypes.join('/');
        await writeLog(pool, {
          ruleId, masterId, marketplaceId: data.marketplaceId,
          campaignId, campaignName, adGroupId, adGroupName,
          keywordText: term, matchType: matchTypeLabel, bid,
          displayText: `Harvest "${term}" as ${matchTypeLabel} @ ${cur}${bid} (ROAS=${metrics.roas} ACoS=${metrics.acos}%)`,
          status: logStatus,
        });

        // Add to existing set so we don't create duplicates within this batch
        existing.add(termKey);
      }
    }

    // ── Negatives: block wasteful terms (separate criteria, exclusion campaigns) ──
    // Never negate a term we just promoted, to avoid promoting and blocking the same term.
    // In source-campaign mode a term that is already a keyword there is left to the bid
    // strategies: a negative exact would silently switch the seller's own keyword off.
    if (negativesEnabled && !harvestedKeys.has(termKey)
        && !(negateInSource && existing.has(termKey))
        && evaluateRule({ criteria: negCriteria as never }, metrics).passed) {
      negated++;
      if (asin) {
        // A negative product target per ad group of each exclusion campaign (the SP v3
        // negative-target resource is ad-group level), skipping ad groups — or whole
        // campaigns — where the ASIN is already negated.
        const idx: number[] = [];
        let knownAdGroups = 0;
        const asinKey = asin.toLowerCase();
        for (const negCid of negTargetsFor(campaignId)) {
          const { adGroups, negated: already } = await negatedAsinsFor(negCid);
          knownAdGroups += adGroups.length;
          if (already.has(`*|${asinKey}`)) continue;
          for (const ag of adGroups) {
            if (already.has(`${ag}|${asinKey}`)) continue;
            already.add(`${ag}|${asinKey}`);
            idx.push(toNegativeAsin.length);
            toNegativeAsin.push({ campaign_id: negCid, ad_group_id: ag, asin });
          }
        }
        // Already negated everywhere: nothing to send and nothing to log.
        if (idx.length || !knownAdGroups) {
          asinNegativeLogs.push({
            campaignId, campaignName, adGroupId, adGroupName, asin, bid: 0,
            displayText: `Negate ASIN "${asin}" as negative product target (clicks=${metrics.clicks} spend=${cur}${metrics.spend} sales=${cur}${metrics.sales})`,
            itemIdx: idx,
            ...(knownAdGroups
              ? {}
              : { failReason: 'No ad group is known for the exclusion campaign(s); a negative product target is created per ad group.' }),
          });
        }
      } else {
        // One negative keyword per (target campaign × selected negative match type) — a legacy
        // single-select rule has exactly one type in resolvedNegTypes, unchanged from before.
        for (const negCid of negTargetsFor(campaignId)) {
          for (const nt of resolvedNegTypes) {
            toNegative.push({
              campaign_id:  negCid,
              keyword_text: term,
              match_type:   nt,
            });
          }
        }
        const negTypeLabel = resolvedNegTypes.join('/');
        await writeLog(pool, {
          ruleId, masterId, marketplaceId: data.marketplaceId,
          campaignId, campaignName, adGroupId, adGroupName,
          keywordText: term, matchType: negTypeLabel, bid: 0,
          displayText: `Negate "${term}" as ${negTypeLabel} (clicks=${metrics.clicks} spend=${cur}${metrics.spend} sales=${cur}${metrics.sales})`,
          status: logStatus,
        });
      }
    }
  }

  // ── Apply via Amazon API ──
  if (data.mode === 'live') {
    if (toCreate.length) {
      try {
        const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
        const results = await client.createKeywords(toCreate);
        toCreate.forEach((k, i) => {
          const id = results[i]?.keywordId;
          if (!id || !okAt(results, i)) return;
          historyRows.push({
            ...historyBase, entity_type: 'keyword', entity_id: String(id), entity_label: k.keyword_text,
            match_type: k.match_type, campaign_id: k.campaign_id, campaign_name: campaignNames.get(k.campaign_id) ?? null,
            ad_group_id: k.ad_group_id, field: 'created', new_value: k.bid,
          });
        });
        const failed  = results.filter(r => r.code !== 'SUCCESS').length;
        if (failed > 0) {
          logger.warn(`keyword-harvest: ${failed}/${toCreate.length} keyword creates failed ruleId=${ruleId}`);
        }
        logger.info(
          `keyword-harvest: created ${toCreate.length - failed} keywords ruleId=${ruleId} userId=${data.userId}`,
        );
      } catch (err) {
        logger.error(
          `keyword-harvest: Amazon create failed ruleId=${ruleId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (toNegative.length) {
      try {
        const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
        // No ad_group_id on these: the client sends them as CAMPAIGN negatives.
        const results = await client.createNegativeKeywords(toNegative as unknown as import('../types/advertising.types.js').CreateNegativeKeywordItem[]);
        toNegative.forEach((k, i) => {
          const id = results[i]?.keywordId;
          if (!id || !okAt(results, i)) return;
          historyRows.push({
            ...historyBase, entity_type: 'negative_keyword', entity_id: String(id), entity_label: k.keyword_text,
            match_type: k.match_type, campaign_id: k.campaign_id, ad_group_id: k.ad_group_id ?? null, field: 'created',
          });
        });
        const failed  = results.filter(r => r?.code !== 'SUCCESS').length;
        if (failed > 0) {
          logger.warn(`keyword-harvest: ${failed}/${toNegative.length} negative keyword creates failed ruleId=${ruleId}`);
        }
        logger.info(
          `keyword-harvest: added ${toNegative.length - failed} negative keywords ruleId=${ruleId}`,
        );
      } catch (err) {
        logger.warn(
          `keyword-harvest: negative keyword create failed ruleId=${ruleId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  // ── ASIN product targets / negative product targets ──
  // Sent in their own calls (chunked, per-batch error isolation in the client) and logged per
  // term with Amazon's own per-item outcome — a rejected target (e.g. an ad group Amazon will
  // not put a product target in) is recorded as failed, never as harvested, and never fails
  // the rest of the run.
  type ItemResult = { code?: string; details?: string } | undefined;
  const sendAsin = async <T>(
    items: T[],
    send: (c: AmazonAdvertisingClient, batch: T[]) => Promise<ItemResult[]>,
    what: string,
  ): Promise<ItemResult[]> => {
    if (!items.length || data.mode !== 'live') return [];
    try {
      const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
      const results = await send(client, items);
      const failed = items.filter((_, i) => String(results[i]?.code ?? '').toUpperCase() !== 'SUCCESS').length;
      logger.info(`keyword-harvest: ${what} created=${items.length - failed} failed=${failed} ruleId=${ruleId} userId=${data.userId}`);
      return results;
    } catch (err) {
      const details = err instanceof Error ? err.message : String(err);
      logger.warn(`keyword-harvest: ${what} create failed ruleId=${ruleId}: ${details}`);
      return items.map(() => ({ code: 'ERROR', details }));
    }
  };
  const targetResults   = await sendAsin(toCreateAsin, (c, b) => c.createSpAsinTargets(b), 'ASIN product targets');
  const negativeResults = await sendAsin(toNegativeAsin, (c, b) => c.createSpNegativeAsinTargets(b), 'ASIN negative product targets');

  const writeAsinLogs = async (logs: PendingAsinLog[], results: ItemResult[]): Promise<void> => {
    for (const l of logs) {
      const outcome: { status: string; remark?: string } = l.failReason
        ? { status: 'failed', remark: l.failReason }
        : data.mode === 'live'
          ? asinOutcome(results, l.itemIdx)
          : { status: 'dry_run' };
      await writeLog(pool, {
        ruleId, masterId, marketplaceId: data.marketplaceId,
        campaignId: l.campaignId, campaignName: l.campaignName,
        adGroupId: l.adGroupId, adGroupName: l.adGroupName,
        keywordText: l.asin, matchType: ASIN_SAME_AS, bid: l.bid,
        displayText: l.displayText, remark: outcome.remark,
        status: outcome.status,
      });
    }
  };
  toCreateAsin.forEach((t, i) => {
    const id = (targetResults[i] as { targetId?: string } | undefined)?.targetId;
    if (!id || !okAt(targetResults, i)) return;
    historyRows.push({
      ...historyBase, entity_type: 'target', entity_id: String(id), entity_label: t.asin, match_type: ASIN_SAME_AS,
      campaign_id: t.campaign_id, campaign_name: campaignNames.get(t.campaign_id) ?? null,
      ad_group_id: t.ad_group_id, field: 'created', new_value: t.bid ?? null,
    });
  });
  toNegativeAsin.forEach((t, i) => {
    const id = (negativeResults[i] as { targetId?: string } | undefined)?.targetId;
    if (!id || !okAt(negativeResults, i)) return;
    historyRows.push({
      ...historyBase, entity_type: 'negative_target', entity_id: String(id), entity_label: t.asin, match_type: ASIN_SAME_AS,
      campaign_id: t.campaign_id, ad_group_id: t.ad_group_id, field: 'created',
    });
  });
  if (historyRows.length) await changeEventService.record(pool, historyRows);

  await writeAsinLogs(asinHarvestLogs, targetResults);
  await writeAsinLogs(asinNegativeLogs, negativeResults);

  logger.info(
    `keyword-harvest: rule=${ruleId} evaluated=${evaluated} matched=${matched} negated=${negated} ` +
    `creates=${toCreate.length} negatives=${toNegative.length} ` +
    `asin_targets=${toCreateAsin.length} asin_negatives=${toNegativeAsin.length} ` +
    `skipped_auto_asins=${skippedAutoAsins} skipped_auto_keywords=${skippedAutoKeywords} ` +
    `mode=${data.mode} userId=${data.userId}`,
  );
  result.harvested = matched;
  return result;
}

/**
 * After Autopilot's harvesting rule ran: when winning terms were found only in automatic
 * campaigns and nothing could be added, say so once in the Autopilot diary, so "New keywords
 * found: nothing yet" has its reason. At most one line per marketplace per (UTC) day.
 * Best-effort: bookkeeping never fails the harvest run.
 */
export async function noteNoHarvestDestination(
  dbName: string,
  marketplaceId: string,
  run: { harvested: number; skippedAutoTerms: number },
): Promise<void> {
  if (run.harvested > 0 || run.skippedAutoTerms <= 0) return;
  try {
    const last = await autopilotRepository.lastEventOfKind(dbName, marketplaceId, [HARVEST_NO_DESTINATION_KIND]);
    if (last && ymd(new Date(last.created_at * 1000)) === today()) return;
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: marketplaceId,
      kind: HARVEST_NO_DESTINATION_KIND,
      message: noDestinationMessage(run.skippedAutoTerms),
      detail: { terms: run.skippedAutoTerms },
    });
  } catch (err) {
    logger.warn(
      `keyword-harvest: no-destination diary note failed marketplace=${marketplaceId}: ` +
      `${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

// ─── main job ─────────────────────────────────────────────────────────────────

/** Autopilot's own harvesting rule (found by name, as Autopilot itself finds it). */
export function isAutopilotHarvestRule(master: Record<string, unknown>): boolean {
  return HARVEST_RULE_NAMES.includes(String(master['name'] ?? ''));
}

async function runKeywordHarvesting(data: RuleEvaluationJobData): Promise<void> {
  const { start, end } = lookback(30);
  const pool = getTenantPool(data.dbName);

  // On-demand (masterRuleId) runs the rule regardless of mode; the scheduled cron runs only
  // Auto Run rules — Manual rules wait for the "Run" button, mirroring rule-evaluation.
  const masterWhere = data.masterRuleId
    ? 'marketplace_id = ? AND deleted_at IS NULL AND id = ? AND rule_type = "search_term"'
    : 'marketplace_id = ? AND deleted_at IS NULL AND rule_status = "ACTIVE" AND rule_type = "search_term" AND COALESCE(rule_mode, \'\') <> \'manual\'';
  const masterParams = data.masterRuleId
    ? [data.marketplaceId, data.masterRuleId]
    : [data.marketplaceId];

  const [masterRows] = await pool.query<RowDataPacket[]>(
    `SELECT id, name,
            schedule_type, schedule_day, schedule_day_name, schedule_week_days,
            created_at, previous_execution_time
     FROM master_rule_data WHERE ${masterWhere}`,
    masterParams,
  ).catch(() => [[] as RowDataPacket[], null]);

  const masters = masterRows as RowDataPacket[];
  if (!masters.length) return;

  // The scheduled sweep is still dry_run for the seller's own Rule Book rules (scheduler,
  // "GATED FOR TESTING PHASE"). Autopilot's harvesting rule is the exception: the seller
  // switched harvesting/blocking on in Autopilot and approved its plan, and the page promises
  // it. Kept in dry_run it never blocked or added a single term (That Mouse, 10+ days). Live
  // only while Autopilot itself is on and not paused; AUTOPILOT_HARVEST_LIVE=false opts out.
  const autopilotLive = !data.masterRuleId && data.mode !== 'live'
    && process.env['AUTOPILOT_HARVEST_LIVE'] !== 'false'
    && masters.some(isAutopilotHarvestRule)
    // The admin platform switch stops every Autopilot change, this one included.
    && await appSettingsRepository.getAutopilotEnabled().catch(() => false)
    && await autopilotRepository.getSettings(data.dbName, data.marketplaceId)
      .then((s) => !!s && s.mode !== 'off' && s.paused_at == null)
      .catch(() => false);

  for (const master of masters) {
    const masterId = Number(master['id']);
    const runData: RuleEvaluationJobData = autopilotLive && isAutopilotHarvestRule(master) ? { ...data, mode: 'live' } : data;

    // Same schedule check as rule-evaluation, from the same shared predicate. A
    // search-term rule set to "Mondays only" has to mean that here too, or the
    // schedule would be honoured for some rule types and ignored for others —
    // worse than ignoring it everywhere, because nothing on screen says which.
    if (!data.masterRuleId) {
      const verdict = isRuleDueToday(master as Record<string, unknown>, today());
      if (!verdict.due) {
        logger.info(
          `keyword-harvest: skipping master=${masterId} today - ${verdict.reason} ` +
          `(userId=${data.userId} marketplace=${data.marketplaceId})`,
        );
        continue;
      }
    }

    // A NULL status counts as active: Autopilot's rule was written with raw SQL that left the
    // sub-rule's status empty, so this sweep skipped it (the master's status is the switch).
    const [subRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, rule_type, criteria, negative_criteria,
              campaign_list, filtered_by,
              move_to_negative_targeting_type,
              move_to_negative_targeting_ids,
              exclude_campaigns
       FROM rule_management
       WHERE master_rule_id = ? AND rule_type = 'search_term'
         AND deleted_at IS NULL AND (rule_status = 'ACTIVE' OR rule_status IS NULL)`,
      [masterId],
    ).catch(() => [[] as RowDataPacket[], null]);

    // Autopilot's own rule, run live: its diary says when winners had nowhere to go.
    const forDiary = runData.mode === 'live' && isAutopilotHarvestRule(master);
    let harvested = 0;
    const skippedAuto = new Set<string>();
    for (const sub of subRows as RowDataPacket[]) {
      try {
        const run = await executeHarvestRule(pool, runData, masterId, sub as Record<string, unknown>, start, end);
        harvested += run.harvested;
        for (const t of run.skippedAutoTerms) skippedAuto.add(t);
      } catch (err) {
        logger.error(
          `keyword-harvest: sub-rule ${sub['id']} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (forDiary) {
      await noteNoHarvestDestination(data.dbName, data.marketplaceId, { harvested, skippedAutoTerms: skippedAuto.size });
    }

    // Anchors an "every N days" schedule, and records the next due date from the
    // same predicate the skip above uses. Only the scheduled sweep stamps it — a
    // "Run now" is an extra run, and moving the anchor would push the next
    // scheduled run back by the seller's whole gap.
    if (!data.masterRuleId) {
      const ranAt = today();
      const next = nextDueDate(master as Record<string, unknown>, ranAt);
      await pool.query(
        `UPDATE master_rule_data
         SET previous_execution_time = UNIX_TIMESTAMP(?),
             next_execution_time = ${next ? 'UNIX_TIMESTAMP(?)' : 'NULL'},
             updated_at = UNIX_TIMESTAMP()
         WHERE id = ?`,
        next ? [ranAt, next, masterId] : [ranAt, masterId],
      ).catch((err) => {
        logger.warn(
          `keyword-harvest: could not stamp execution time for master=${masterId}: ` +
          `${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
  }
}

// ─── worker ───────────────────────────────────────────────────────────────────

// Keyword harvesting uses the same RULE_EVALUATION queue but is triggered
// by a separate daily job (06:00 AM) so search_term rules run independently
// of bid/budget rules (05:00 AM).

const HARVEST_QUEUE = 'keyword-harvesting';

let lastError = '';

const keywordHarvestingWorker = registerWorker(new Worker<RuleEvaluationJobData>(
  HARVEST_QUEUE,
  async (job) => {
    if (await dataFetchGate.shouldSkip(job.data.userId, 'keyword-harvesting')) return;
    if (await subscriptionPauseGate.shouldSkip(job.data.userId, 'keyword-harvesting')) return;
    await runKeywordHarvesting(job.data);
  },
  { connection: redisConnection, concurrency: 2, autorun: false },
));

keywordHarvestingWorker.on('completed', (job) => {
  logger.info(`keyword-harvesting completed jobId=${job.id} userId=${job.data.userId} mode=${job.data.mode}`);
});

keywordHarvestingWorker.on('failed', (job, err) => {
  logger.error(`keyword-harvesting failed jobId=${job?.id}: ${err.message}`);
});

keywordHarvestingWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`keyword-harvesting worker error: ${text}`);
});

void keywordHarvestingWorker.run().catch((err) => {
  logger.error(`keyword-harvesting worker failed to start: ${String(err)}`);
});

export { keywordHarvestingWorker };
