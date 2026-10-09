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
 *      case- and whitespace-insensitively. ASIN search terms are skipped: a product is
 *      targeted as a product, never created as a keyword (or negative keyword).
 *   4. Create the qualifying search terms as ENABLED keywords via Amazon
 *      Advertising API (default EXACT match; rule can override via filtered_by).
 *   5. Independently, if the rule has a separate negative_criteria AND
 *      move_to_negative_targeting_ids: evaluate each term against that criteria
 *      and add wasteful terms as NEGATIVE_EXACT/PHRASE keywords in those campaigns
 *      (stops wasted spend). A term promoted as a keyword is never also negated.
 *   6. Log every action in adv_applied_rule_logs.
 *
 * Runs daily at 06:00 AM — after fresh report data lands.
 */

import { Worker }                          from 'bullmq';
import type { Pool, RowDataPacket }         from 'mysql2/promise';
import { redisConnection }                  from '../queues/redis.js';
import { getTenantPool }                    from '../lib/tenant-db.js';
import { ensureAppliedRuleLogSchema }   from '../lib/applied-rule-log-schema.js';
import { isRuleDueToday, nextDueDate } from '../utils/rule-schedule.util.js';
import { AmazonAdvertisingClient }          from '../lib/amazon-advertising.client.js';
import { QUEUE_NAMES }                      from '../lib/queue.js';
import { evaluateRule }                     from '../utils/rule-engine.util.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { logger }                           from '../utils/logger.js';
import { dataFetchGate }                    from '../services/data-fetch-gate.service.js';
import { subscriptionPauseGate }            from '../services/subscription-pause-gate.service.js';
import type { RuleEvaluationJobData }        from '../types/advertising.types.js';
import {
  keywordEntityRepository,
  normalizeKeywordText,
  ASIN_TERM_RE,
} from '../repositories/keyword-entity.repository.js';

// ─── helpers ─────────────────────────────────────────────────────────────────

function safeJson<T>(v: unknown, fb: T): T {
  if (!v) return fb;
  if (typeof v !== 'string') return v as T;
  try { return JSON.parse(v) as T; } catch { return fb; }
}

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

function today(): string { return new Date().toISOString().slice(0, 10); }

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
         AND COALESCE(display_change_text, '') NOT LIKE 'Negate %'
         AND COALESCE(display_change_text, '') NOT LIKE 'Manual: negate %'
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

async function executeHarvestRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
): Promise<void> {
  const ruleId       = Number(sub['id']);
  // Harvested keywords are created with a bid, so they need the marketplace's floor and
  // precision exactly as the rule engine's own bid paths do. In JPY that means a whole yen.
  const { minBid, decimals: bidDecimals } = getBidLimits(data.marketplaceId);
  const bidFloor     = minBid ?? 0.02;
  const cur          = currencySymbolFor(data.marketplaceId);
  const criteria     = coerceCriteria(sub['criteria']);
  const negCriteria  = coerceCriteria(sub['negative_criteria']);
  const { campaignList, matchTypes } = normalizeScope(sub);
  const negTargetIds = normalizeCampaignIds(sub['move_to_negative_targeting_ids']);
  const negTypes      = toStringArray(sub['move_to_negative_targeting_type']);
  const campaignIds  = Object.keys(campaignList).filter(Boolean);

  if (!criteria.length || !campaignIds.length) return;

  // Negatives run only when the rule has a separate wasteful-term criteria AND target
  // campaigns to add them to. This is independent of the harvest (positive) criteria.
  const negativesEnabled = negCriteria.length > 0 && negTargetIds.length > 0;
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
  if (!searchTerms.length) return;

  // ── Build existing-keyword lookup per campaign ──
  const existingMap = new Map<string, Set<string>>();
  for (const cid of campaignIds) {
    existingMap.set(cid, await getExistingKeywords(pool, cid, data.marketplaceId));
  }

  const toCreate:   Array<{ campaign_id: string; ad_group_id: string; keyword_text: string; match_type: 'EXACT' | 'PHRASE' | 'BROAD'; bid: number; state: 'ENABLED' }> = [];
  const toNegative: Array<{ campaign_id: string; ad_group_id?: string; keyword_text: string; match_type: string }> = [];
  const harvestedKeys = new Set<string>(); // terms promoted this run — never negate these
  const logStatus = data.mode === 'live' ? 'success' : 'dry_run';
  let evaluated = 0, matched = 0, negated = 0, skippedAsins = 0;

  for (const st of searchTerms) {
    evaluated++;
    const term       = String(st['search_term'] ?? '').trim().replace(/\s+/g, ' ');
    const campaignId = String(st['campaign_id'] ?? '');
    const termKey    = normalizeKeywordText(term);

    if (!term) continue;
    if (harvestedToday.has(termKey)) continue; // already processed today (harvest or negative)
    // An ASIN search term is a product: creating it as a keyword (or a negative keyword)
    // targets the ten-character string, not the product.
    if (ASIN_TERM_RE.test(term)) { skippedAsins++; continue; }

    const adGroupId   = String(st['ad_group_id'] ?? '');
    const campaignName= String(st['campaign_name'] ?? '');
    const adGroupName = String(st['ad_group_name'] ?? '');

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

    // ── Harvest: promote profitable terms to enabled keywords ──
    const existing = existingMap.get(campaignId) ?? new Set();
    if (!existing.has(termKey) && evaluateRule({ criteria: criteria as never }, metrics).passed) {
      matched++;

      // Bid = average CPC from the search term data, floored and rounded in the
      // marketplace's own currency — a 0.02 floor is meaningless in yen, and rounding one
      // to 2 decimals produces a quantity that currency does not have.
      const factor       = 10 ** bidDecimals;
      const suggestedBid = Math.max(Number(st['cpc'] ?? bidFloor), bidFloor);
      const bid          = Math.max(Math.round(suggestedBid * factor) / factor, bidFloor);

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

    // ── Negatives: block wasteful terms (separate criteria, exclusion campaigns) ──
    // Never negate a term we just promoted, to avoid promoting and blocking the same term.
    if (negativesEnabled && !harvestedKeys.has(termKey)
        && evaluateRule({ criteria: negCriteria as never }, metrics).passed) {
      negated++;
      // One negative keyword per (target campaign × selected negative match type) — a legacy
      // single-select rule has exactly one type in resolvedNegTypes, unchanged from before.
      for (const negCid of negTargetIds) {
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

  // ── Apply via Amazon API ──
  if (data.mode === 'live') {
    if (toCreate.length) {
      try {
        const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
        const results = await client.createKeywords(toCreate);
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
        await client.createNegativeKeywords(toNegative as unknown as import('../types/advertising.types.js').CreateNegativeKeywordItem[]);
        logger.info(
          `keyword-harvest: added ${toNegative.length} negative keywords ruleId=${ruleId}`,
        );
      } catch (err) {
        logger.warn(
          `keyword-harvest: negative keyword create failed ruleId=${ruleId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  logger.info(
    `keyword-harvest: rule=${ruleId} evaluated=${evaluated} matched=${matched} negated=${negated} ` +
    `skipped_asins=${skippedAsins} ` +
    `creates=${toCreate.length} negatives=${toNegative.length} ` +
    `mode=${data.mode} userId=${data.userId}`,
  );
}

// ─── main job ─────────────────────────────────────────────────────────────────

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

  for (const master of masters) {
    const masterId = Number(master['id']);

    // Same schedule check as rule-evaluation, from the same shared predicate. A
    // search-term rule set to "Mondays only" has to mean that here too, or the
    // schedule would be honoured for some rule types and ignored for others —
    // worse than ignoring it everywhere, because nothing on screen says which.
    if (!data.masterRuleId) {
      const verdict = isRuleDueToday(master as Record<string, unknown>, today());
      if (!verdict.due) {
        logger.info(
          `keyword-harvest: skipping master=${masterId} today — ${verdict.reason} ` +
          `(userId=${data.userId} marketplace=${data.marketplaceId})`,
        );
        continue;
      }
    }

    const [subRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, rule_type, criteria, negative_criteria,
              campaign_list, filtered_by,
              move_to_negative_targeting_type,
              move_to_negative_targeting_ids,
              exclude_campaigns
       FROM rule_management
       WHERE master_rule_id = ? AND rule_type = 'search_term'
         AND deleted_at IS NULL AND rule_status = 'ACTIVE'`,
      [masterId],
    ).catch(() => [[] as RowDataPacket[], null]);

    for (const sub of subRows as RowDataPacket[]) {
      try {
        await executeHarvestRule(pool, data, masterId, sub as Record<string, unknown>, start, end);
      } catch (err) {
        logger.error(
          `keyword-harvest: sub-rule ${sub['id']} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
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

const keywordHarvestingWorker = new Worker<RuleEvaluationJobData>(
  HARVEST_QUEUE,
  async (job) => {
    if (await dataFetchGate.shouldSkip(job.data.userId, 'keyword-harvesting')) return;
    if (await subscriptionPauseGate.shouldSkip(job.data.userId, 'keyword-harvesting')) return;
    await runKeywordHarvesting(job.data);
  },
  { connection: redisConnection, concurrency: 2, autorun: false },
);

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
