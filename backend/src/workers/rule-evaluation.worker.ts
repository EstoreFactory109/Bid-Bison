/**
 * rule-evaluation.worker.ts
 *
 * Evaluates all ACTIVE rules for a user+marketplace and — when mode='live' —
 * applies the resulting bid/budget changes via the Amazon Advertising API.
 *
 * Supported rule types:
 *   bid    → keyword-level bid changes (SP targeting report)
 *   budget → campaign-level budget changes (all_campaign_list)
 *
 * Flow per sub-rule:
 *   1. Fetch entities (keywords or campaigns) filtered by campaign_list + filtered_by
 *   2. Compute 30-day aggregate KPI metrics per entity
 *   3. Evaluate ALL criteria (AND logic)
 *   4. Compute new bid / budget
 *   5. Skip if unchanged or already applied today (dedup guard)
 *   6. Live: call Amazon API in one batched request
 *   7. Log every outcome in adv_applied_rule_logs
 */

import { Worker }                       from 'bullmq';
import type { Pool, RowDataPacket }     from 'mysql2/promise';
import { redisConnection }              from '../queues/redis.js';
import { getTenantPool }                from '../lib/tenant-db.js';
import { ensureAppliedRuleLogStatusType } from '../lib/applied-rule-log-schema.js';
import { AmazonAdvertisingClient }      from '../lib/amazon-advertising.client.js';
import { QUEUE_NAMES }                  from '../lib/queue.js';
import { evaluateRule, computeNewBid, computeNewBudget } from '../utils/rule-engine.util.js';
import { parseStrategyAdType, parseStrategyLookbackDays } from '../utils/ad-type.util.js';
import { logger }                       from '../utils/logger.js';
import type { RuleEvaluationJobData }   from '../types/advertising.types.js';

// ─── helpers ─────────────────────────────────────────────────────────────────

/** Returns YYYY-MM-DD for a rolling window ending (yesterday - delayDays). */
function lookbackRange(days = 30, delayDays = 0): { start: string; end: string } {
  const end   = new Date();
  end.setDate(end.getDate() - 1 - delayDays); // yesterday minus any delay offset
  const start = new Date(end);
  start.setDate(start.getDate() - (days - 1));
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return { start: fmt(start), end: fmt(end) };
}

/**
 * Resolve a sub-rule's stored `time_periods` JSON into a concrete {start, end} date range.
 * Falls back to `fallback` when time_periods is absent, empty, or invalid — this keeps
 * AI-strategy sub-rules (which store [] for time_periods) and any legacy rules working
 * exactly as before.
 */
function resolveSubRuleRange(
  rawTimePeriods: unknown,
  fallback: { start: string; end: string },
): { start: string; end: string } {
  const tp = safeJson<unknown>(rawTimePeriods, null);
  // AI strategies store [], unset rules store null — both fall back unchanged
  if (!tp || Array.isArray(tp) || typeof tp !== 'object') return fallback;

  const t    = tp as Record<string, unknown>;
  const type = String(t['type'] ?? '');
  const fmt  = (d: Date) => d.toISOString().slice(0, 10);

  if (type === 'lookback_period') {
    const days      = Math.max(1, Number(t['days']       ?? 30));
    const delayDays = Math.max(0, Number(t['delay_days'] ?? 0));
    return lookbackRange(days, delayDays);
  }

  if (type === 'date_range') {
    // Dates may arrive as full ISO strings ("2026-07-06T…") or plain "YYYY-MM-DD"
    const s = String(t['start_date'] ?? '').slice(0, 10);
    const e = String(t['end_date']   ?? '').slice(0, 10);
    if (s && e && s <= e) return { start: s, end: e };
    return fallback;
  }

  if (type === 'month_to_date') {
    const now       = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    return { start: fmt(firstOfMonth), end: fmt(yesterday) };
  }

  if (type === 'week_to_date') {
    const now        = new Date();
    const yesterday  = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const monday = new Date(now);
    monday.setDate(now.getDate() - ((now.getDay() + 6) % 7)); // ISO Monday
    return { start: fmt(monday), end: fmt(yesterday) };
  }

  return fallback;
}

function safeJson<T>(v: unknown, fb: T): T {
  if (v === null || v === undefined) return fb;
  if (typeof v !== 'string') return v as T;
  try { return JSON.parse(v) as T; } catch { return fb; }
}

function today(): string { return new Date().toISOString().slice(0, 10); }

// ─── dedup / retry guard ────────────────────────────────────────────────────

// Stop retrying an entity after this many failed days (with no success in between).
const GIVE_UP_AFTER_FAILED_DAYS = 3;

/**
 * Returns the set of `keywordId|campaignId` entities to SKIP this run for a sub-rule.
 * An entity is skipped when either:
 *   (a) it was already attempted today (success OR failed) — at most one attempt per
 *       day, so repeated firings of the scheduled job never re-apply or re-log; or
 *   (b) it has failed on >= GIVE_UP_AFTER_FAILED_DAYS distinct days since its last
 *       success — a persistently failing entity is retried daily for a few days, then
 *       given up (otherwise it would be re-attempted and re-logged forever).
 *
 * Compares the `date` column (stored 'YYYY-MM-DD', same as today()) — NOT
 * DATE(created_at): created_at is epoch MILLISECONDS, which DATE() cannot parse, so the
 * old guard matched nothing and every run re-applied/re-logged the same entities.
 */
async function entitiesToSkip(
  pool: Pool,
  ruleId: number,
  marketplaceId: string,
): Promise<Set<string>> {
  const td = today();
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(keyword_id, campaign_id) AS entity_id,
            DATE_FORMAT(date, '%Y-%m-%d') AS d, status
     FROM adv_applied_rule_logs
     WHERE rule_id = ? AND marketplace_id = ? AND date >= DATE_SUB(?, INTERVAL 30 DAY)`,
    [ruleId, marketplaceId, td],
  ).catch(() => [[] as RowDataPacket[], null]);

  type Agg = { attemptedToday: boolean; lastSuccess: string; failedDays: Set<string> };
  const byEntity = new Map<string, Agg>();
  for (const r of rows as RowDataPacket[]) {
    const id = String(r['entity_id'] ?? '');
    if (!id) continue;
    const d = String(r['d'] ?? '');
    const status = String(r['status'] ?? '');
    let a = byEntity.get(id);
    if (!a) { a = { attemptedToday: false, lastSuccess: '', failedDays: new Set() }; byEntity.set(id, a); }
    if (d === td) a.attemptedToday = true;
    if (status === 'success') { if (d > a.lastSuccess) a.lastSuccess = d; }
    else if (status === 'failed') a.failedDays.add(d);
  }

  const skip = new Set<string>();
  for (const [id, a] of byEntity) {
    const failedSinceSuccess = [...a.failedDays].filter(d => d > a.lastSuccess).length;
    if (a.attemptedToday || failedSinceSuccess >= GIVE_UP_AFTER_FAILED_DAYS) skip.add(id);
  }
  return skip;
}

// ─── log helper ───────────────────────────────────────────────────────────────

async function writeLog(
  pool: Pool,
  p: {
    date: string; rule_type: string; rule_id: number; master_rule_id: number;
    advertising_type?: string;
    campaign_id?: string; campaign_name?: string;
    ad_group_id?: string; ad_group_name?: string;
    keyword_id?: string;  keyword_text?: string; match_type?: string;
    old_bid?: number;   new_bid?: number;
    old_budget?: number; new_budget?: number;
    display_change_text?: string; remark?: string;
    marketplace_id: string; status: string;
  },
): Promise<void> {
  // Widen status int → VARCHAR on legacy tenants before writing, so 'success' /
  // 'dry_run' / 'failed' are stored verbatim instead of coercing to 0. Memoized.
  await ensureAppliedRuleLogStatusType(pool);
  await pool.query(
    `INSERT INTO adv_applied_rule_logs
       (date, rule_type, rule_id, master_rule_id, advertising_type,
        campaign_id, campaign_name, ad_group_id, ad_group_name,
        keyword_id, keyword_text, match_type,
        old_bid, new_bid, old_budget, new_budget,
        display_change_text, remark, marketplace_id, status, created_at, updated_at)
     VALUES (?,?,?,?,?, ?,?,?,?, ?,?,?, ?,?,?,?, ?,?,?,?, UNIX_TIMESTAMP()*1000,UNIX_TIMESTAMP()*1000)`,
    [
      p.date, p.rule_type, p.rule_id, p.master_rule_id, p.advertising_type ?? null,
      p.campaign_id ?? null, p.campaign_name ?? null,
      p.ad_group_id ?? null, p.ad_group_name ?? null,
      p.keyword_id ?? null, p.keyword_text ?? null, p.match_type ?? null,
      p.old_bid ?? null, p.new_bid ?? null,
      p.old_budget ?? null, p.new_budget ?? null,
      p.display_change_text ?? null, p.remark ?? null,
      p.marketplace_id, p.status,
    ],
  ).catch(e => logger.warn(`rule-eval: log insert failed: ${e.message}`));
}

// ─── apply-then-log helper ──────────────────────────────────────────────────
//
// Applies bid changes to Amazon and writes ONE log row per entity reflecting the
// ACTUAL result: 'success' when Amazon accepted it, 'failed' (with the reason in
// remark) when it did not. Previously each path logged 'success' before the API
// call and only console-logged errors, so failed applies looked successful.
//
// Routing: entities are split into keyword vs target updates so auto-targeting /
// product-targeting clauses (match_type TARGETING_EXPRESSION*) go through the
// targets API instead of the keywords API (which rejects them). Callers pass the
// appropriate appliers for the ad type (SP: both, SB: keyword, SD: target).

type LogBase = Omit<Parameters<typeof writeLog>[1], 'status' | 'remark'>;
type PendingApply = { entityId: string; isTarget: boolean; bid: number; log: LogBase };
type BidResp = Array<{ code?: string; campaignId?: string; keywordId?: string; targetId?: string; description?: string }>;
type Appliers = {
  keyword?: (u: Array<{ keywordId: string; bid: number; adGroupId?: string }>) => Promise<BidResp>;
  target?: (u: Array<{ targetId: string; bid: number }>) => Promise<BidResp>;
};

// Auto-targeting ("close-match" etc.) and manual product/category targets report a
// match_type of TARGETING_EXPRESSION*; everything else is a real keyword.
function isTargetingClause(matchType: unknown): boolean {
  return /TARGETING_EXPRESSION/i.test(String(matchType ?? ''));
}

function buildResultMap(resp: BidResp): Map<string, { ok: boolean; reason?: string }> {
  const m = new Map<string, { ok: boolean; reason?: string }>();
  for (const r of resp ?? []) {
    const id = String(r?.keywordId ?? r?.targetId ?? r?.campaignId ?? '');
    if (!id) continue;
    const ok = String(r?.code ?? '').toUpperCase() === 'SUCCESS';
    m.set(id, ok ? { ok: true } : { ok: false, reason: r?.description || r?.code || 'Amazon API error' });
  }
  return m;
}

async function applyAndLog(
  pool: Pool,
  mode: string,
  pending: PendingApply[],
  appliers: Appliers,
): Promise<number> {
  if (!pending.length) return 0;

  // Preview: never call Amazon, just record the intended change.
  if (mode !== 'live') {
    for (const p of pending) await writeLog(pool, { ...p.log, status: 'dry_run' });
    return 0;
  }

  const result = new Map<string, { ok: boolean; reason?: string }>();
  const run = async (
    list: PendingApply[],
    fn: ((u: never) => Promise<BidResp>) | undefined,
    payload: (p: PendingApply) => unknown,
  ): Promise<void> => {
    if (!list.length) return;
    if (!fn) {
      for (const p of list) result.set(p.entityId, { ok: false, reason: 'No API route for this entity type' });
      return;
    }
    try {
      const resp = await fn(list.map(payload) as never);
      const rm = buildResultMap(resp);
      for (const p of list) result.set(p.entityId, rm.get(p.entityId) ?? { ok: false, reason: 'No response from Amazon for this entity' });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      for (const p of list) result.set(p.entityId, { ok: false, reason });
    }
  };

  // adGroupId is required by the SB keyword endpoint; SP ignores it. Sourced from the log row.
  await run(pending.filter(p => !p.isTarget), appliers.keyword, p => ({ keywordId: p.entityId, bid: p.bid, adGroupId: p.log.ad_group_id }));
  await run(pending.filter(p => p.isTarget), appliers.target, p => ({ targetId: p.entityId, bid: p.bid }));

  let applied = 0;
  for (const p of pending) {
    const r = result.get(p.entityId) ?? { ok: false, reason: 'Not attempted' };
    if (r.ok) applied++;
    await writeLog(pool, { ...p.log, status: r.ok ? 'success' : 'failed', ...(r.ok ? {} : { remark: r.reason }) });
  }
  return applied;
}

// ─── bid rule ─────────────────────────────────────────────────────────────────

async function executeBidRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
): Promise<void> {
  const ruleId       = Number(sub['id']);
  const criteria     = safeJson<unknown[]>(sub['criteria'], []);
  const campaignList = safeJson<Record<string, string>>(sub['campaign_list'], {});
  const filteredBy   = safeJson<Array<{ field: string; value: string }>>(sub['filtered_by'], []);
  const campaignIds  = Object.keys(campaignList).filter(Boolean);

  if (!criteria.length) {
    logger.info(`rule-eval: bid rule=${ruleId} has no criteria, skipping`);
    return;
  }

  // ── fetch keyword-level metrics ──
  const conds: string[] = [
    't.marketplace_id = ?',
    't.report_date BETWEEN ? AND ?',
    't.ad_keyword_status = "ENABLED"',
    't.keyword_id IS NOT NULL',
    't.keyword_id != ""',
  ];
  const params: unknown[] = [data.marketplaceId, start, end];

  if (campaignIds.length) {
    conds.push(`t.campaign_id IN (${campaignIds.map(() => '?').join(',')})`);
    params.push(...campaignIds);
  }

  for (const f of filteredBy) {
    if (!f.field || !f.value) continue;
    if (f.field === 'match_type')        { conds.push('t.match_type = ?');        params.push(f.value); }
    else if (f.field === 'ad_keyword_status') { /* already filtered to ENABLED above */ }
    else if (f.field === 'campaign_type') { /* handled via campaign_list */ }
  }

  const [kwRows] = await pool.query<RowDataPacket[]>(
    `SELECT
       -- The keyword/target phrase lives in t.targeting; t.keyword is always
       -- empty in sp_targeting_report, which is why logs showed a blank target.
       t.keyword_id, MAX(t.targeting) AS keyword, t.match_type,
       t.campaign_id, MAX(t.campaign_name) AS campaign_name,
       t.ad_group_id, MAX(t.ad_group_name) AS ad_group_name,
       MAX(t.keyword_bid) AS current_bid,
       IFNULL(SUM(t.impressions),0) AS impressions,
       IFNULL(SUM(t.clicks),0)      AS clicks,
       ROUND(IFNULL(SUM(t.cost),0),2)     AS spend,
       ROUND(IFNULL(SUM(t.sales7d),0),2)  AS sales,
       IFNULL(SUM(t.purchases7d),0) AS orders,
       ROUND(IFNULL((SUM(t.cost)/NULLIF(SUM(t.sales7d),0))*100,0),2) AS acos,
       ROUND(IFNULL(SUM(t.sales7d)/NULLIF(SUM(t.cost),0),0),2)       AS roas,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.clicks),0),0),2)        AS cpc,
       ROUND(IFNULL((SUM(t.clicks)/NULLIF(SUM(t.impressions),0))*100,0),2) AS ctr,
       ROUND(IFNULL((SUM(t.purchases7d)/NULLIF(SUM(t.clicks),0))*100,0),2) AS cvr
     FROM sp_targeting_report t
     WHERE ${conds.join(' AND ')}
     GROUP BY t.keyword_id, t.campaign_id, t.ad_group_id, t.match_type
     HAVING SUM(t.impressions) > 0`,
    params,
  ).catch(() => [[] as RowDataPacket[], null]);

  const keywords = kwRows as RowDataPacket[];
  if (!keywords.length) {
    logger.info(
      `rule-eval: bid rule=${ruleId} found 0 keywords ` +
      `(campaigns=${campaignIds.length}, window=${start}..${end}) — ` +
      `no enabled keyword-level data for the selected campaigns. ` +
      `Note: auto/PAT campaigns use targets, not keywords, and are not evaluated by this path.`,
    );
    return;
  }

  const applied    = await entitiesToSkip(pool, ruleId, data.marketplaceId);
  const td         = today();
  const pending: PendingApply[] = [];
  let evaluated = 0, matched = 0;

  for (const kw of keywords) {
    evaluated++;
    const keywordId = String(kw['keyword_id'] ?? '');
    if (applied.has(keywordId)) continue; // already processed today

    const metrics = {
      impressions: Number(kw['impressions'] ?? 0),
      clicks:      Number(kw['clicks'] ?? 0),
      spend:       Number(kw['spend'] ?? 0),
      sales:       Number(kw['sales'] ?? 0),
      orders:      Number(kw['orders'] ?? 0),
      acos:        Number(kw['acos'] ?? 0),
      roas:        Number(kw['roas'] ?? 0),
      cpc:         Number(kw['cpc'] ?? 0),
      ctr:         Number(kw['ctr'] ?? 0),
      cvr:         Number(kw['cvr'] ?? 0),
    };

    const result = evaluateRule({ criteria: criteria as never }, metrics);
    if (!result.passed) continue;

    matched++;
    const currentBid = Math.max(Number(kw['current_bid'] ?? 0.02), 0.02);
    const newBid     = computeNewBid(currentBid, {
      bid_change_type: (sub['bid_change_type'] as never) ?? 'INCREASE',
      bid_value:       Number(sub['bid_value'] ?? 0),
      bid_value_type:  (sub['bid_value_type'] as never) ?? 'FIXED',
      min_bid:         sub['min_bid'] != null ? Number(sub['min_bid']) : undefined,
      max_bid:         sub['max_bid'] != null ? Number(sub['max_bid']) : undefined,
      max_afford_bid:  sub['max_afford_bid'] != null ? Number(sub['max_afford_bid']) : undefined,
    });

    // Diagnostic: show why a matched keyword does/doesn't change bid.
    logger.info(
      `rule-eval: bid rule=${ruleId} kw=${keywordId} current=${currentBid} new=${newBid} ` +
      `action=${String(sub['bid_change_type'])} value=${String(sub['bid_value'])} ` +
      `type=${String(sub['bid_value_type'])} min=${String(sub['min_bid'])} max=${String(sub['max_bid'])}`,
    );

    if (newBid === currentBid) continue; // bid unchanged

    const label = sub['bid_value_type'] === 'PERCENTAGE'
      ? `${sub['bid_change_type']} ${sub['bid_value']}%`
      : `${sub['bid_change_type']} $${sub['bid_value']}`;
    const displayText = `Bid ${label}: $${currentBid} → $${newBid}`;

    pending.push({
      entityId: keywordId,
      isTarget: isTargetingClause(kw['match_type']),
      bid: newBid,
      log: {
        date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId,
        advertising_type: 'SPONSORED_PRODUCTS',
        campaign_id:   String(kw['campaign_id'] ?? ''),
        campaign_name: String(kw['campaign_name'] ?? ''),
        ad_group_id:   String(kw['ad_group_id'] ?? ''),
        ad_group_name: String(kw['ad_group_name'] ?? ''),
        keyword_id:    keywordId,
        keyword_text:  String(kw['keyword'] ?? ''),
        match_type:    String(kw['match_type'] ?? ''),
        old_bid: currentBid, new_bid: newBid,
        display_change_text: displayText,
        marketplace_id: data.marketplaceId,
      },
    });
  }

  // Apply to Amazon (keywords → keywords API, targeting clauses → targets API) and
  // log each entity's real result.
  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
  const appliedCount = await applyAndLog(pool, data.mode, pending, {
    keyword: (u) => client.bulkUpdateKeywordBids(u),
    target:  (u) => client.bulkUpdateSpTargetBids(u),
  });

  logger.info(
    `rule-eval: bid rule=${ruleId} evaluated=${evaluated} matched=${matched} ` +
    `applied=${appliedCount}/${pending.length} mode=${data.mode} userId=${data.userId}`,
  );
}

// ─── budget rule ──────────────────────────────────────────────────────────────

async function executeBudgetRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
): Promise<void> {
  const ruleId       = Number(sub['id']);
  const criteria     = safeJson<unknown[]>(sub['criteria'], []);
  const campaignList = safeJson<Record<string, string>>(sub['campaign_list'], {});
  const campaignIds  = Object.keys(campaignList).filter(Boolean);

  if (!criteria.length || !campaignIds.length) return;

  // ── fetch campaign metrics + current budget ──
  const [campRows] = await pool.query<RowDataPacket[]>(
    `SELECT
       c.campaign_id, c.campaign_name, c.budget_amount AS current_budget, c.budget_type,
       IFNULL(SUM(t.impressions),0) AS impressions,
       IFNULL(SUM(t.clicks),0)      AS clicks,
       ROUND(IFNULL(SUM(t.cost),0),2)    AS spend,
       ROUND(IFNULL(SUM(t.sales7d),0),2) AS sales,
       IFNULL(SUM(t.purchases7d),0) AS orders,
       ROUND(IFNULL((SUM(t.cost)/NULLIF(SUM(t.sales7d),0))*100,0),2) AS acos,
       ROUND(IFNULL(SUM(t.sales7d)/NULLIF(SUM(t.cost),0),0),2)       AS roas,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.clicks),0),0),2)        AS cpc,
       ROUND(IFNULL((SUM(t.clicks)/NULLIF(SUM(t.impressions),0))*100,0),2) AS ctr,
       ROUND(IFNULL((SUM(t.purchases7d)/NULLIF(SUM(t.clicks),0))*100,0),2) AS cvr
     FROM all_campaign_list c
     LEFT JOIN sp_targeting_report t
       ON  t.campaign_id = c.campaign_id
       AND t.marketplace_id = c.marketplace_id
       AND t.report_date BETWEEN ? AND ?
     WHERE c.marketplace_id = ? AND c.campaign_id IN (${campaignIds.map(() => '?').join(',')})
     GROUP BY c.campaign_id`,
    [start, end, data.marketplaceId, ...campaignIds],
  ).catch(() => [[] as RowDataPacket[], null]);

  const campaigns = campRows as RowDataPacket[];
  if (!campaigns.length) return;

  const applied = await entitiesToSkip(pool, ruleId, data.marketplaceId);
  const td      = today();
  let matched   = 0;

  for (const camp of campaigns) {
    const campaignId = String(camp['campaign_id'] ?? '');
    if (applied.has(campaignId)) continue;

    const metrics = {
      impressions: Number(camp['impressions'] ?? 0),
      clicks:      Number(camp['clicks'] ?? 0),
      spend:       Number(camp['spend'] ?? 0),
      sales:       Number(camp['sales'] ?? 0),
      orders:      Number(camp['orders'] ?? 0),
      acos:        Number(camp['acos'] ?? 0),
      roas:        Number(camp['roas'] ?? 0),
      cpc:         Number(camp['cpc'] ?? 0),
      ctr:         Number(camp['ctr'] ?? 0),
      cvr:         Number(camp['cvr'] ?? 0),
    };

    const result = evaluateRule({ criteria: criteria as never }, metrics);
    if (!result.passed) continue;

    matched++;
    const currentBudget = Math.max(Number(camp['current_budget'] ?? 1), 1);
    const newBudget = computeNewBudget(
      currentBudget,
      Number(sub['increase_by_percentage'] ?? 0),
      sub['increased_budget_amount'] != null ? Number(sub['increased_budget_amount']) : undefined,
    );

    if (newBudget === currentBudget) continue;

    const budgetType    = String(camp['budget_type'] ?? 'DAILY');
    const displayText   = `Budget $${currentBudget} → $${newBudget} (${budgetType})`;

    if (data.mode === 'live') {
      try {
        const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
        await client.updateCampaignBudget(campaignId, newBudget, budgetType);
        // Keep local cache in sync
        await pool.query(
          `UPDATE all_campaign_list SET budget_amount = ?, updated_at = UNIX_TIMESTAMP()
           WHERE campaign_id = ? AND marketplace_id = ?`,
          [newBudget, campaignId, data.marketplaceId],
        ).catch(() => null);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        logger.error(`rule-eval: budget update failed campaign=${campaignId}: ${reason}`);
        await writeLog(pool, {
          date: td, rule_type: 'budget', rule_id: ruleId, master_rule_id: masterId,
          campaign_id: campaignId, campaign_name: String(camp['campaign_name'] ?? ''),
          old_budget: currentBudget, new_budget: newBudget,
          display_change_text: displayText, remark: reason,
          marketplace_id: data.marketplaceId, status: 'failed',
        });
        continue;
      }
    }

    await writeLog(pool, {
      date: td, rule_type: 'budget', rule_id: ruleId, master_rule_id: masterId,
      campaign_id:   campaignId,
      campaign_name: String(camp['campaign_name'] ?? ''),
      old_budget: currentBudget, new_budget: newBudget,
      display_change_text: displayText,
      marketplace_id: data.marketplaceId,
      status: data.mode === 'live' ? 'success' : 'dry_run',
    });
  }

  logger.info(
    `rule-eval: budget rule=${ruleId} matched=${matched} mode=${data.mode} userId=${data.userId}`,
  );
}

// ─── Sponsored Brands bid rule (AI Strategies — SB) ─────────────────────────────
// Mirrors executeBidRule but reads sb_targeting_report (populated by the 'SB Targeting'
// /sbTargeting report), computes the SB-specific NTB order-share signal, and pushes via
// the SB keyword endpoint. Reached only for rules whose master metadata sets
// ad_type=SPONSORED_BRANDS — never for SP/custom rules.

async function executeSbBidRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
): Promise<void> {
  const ruleId       = Number(sub['id']);
  const criteria     = safeJson<unknown[]>(sub['criteria'], []);
  const campaignList = safeJson<Record<string, string>>(sub['campaign_list'], {});
  const filteredBy   = safeJson<Array<{ field: string; value: string }>>(sub['filtered_by'], []);
  const campaignIds  = Object.keys(campaignList).filter(Boolean);

  if (!criteria.length) {
    logger.info(`rule-eval(SB): sub-rule ${ruleId} has no criteria, skipping`);
    return;
  }

  const conds: string[] = [
    't.marketplace_id = ?',
    't.report_date BETWEEN ? AND ?',
    't.ad_keyword_status = "ENABLED"',
    't.keyword_id IS NOT NULL',
  ];
  const params: unknown[] = [data.marketplaceId, start, end];

  if (campaignIds.length) {
    conds.push(`t.campaign_id IN (${campaignIds.map(() => '?').join(',')})`);
    params.push(...campaignIds);
  }
  for (const f of filteredBy) {
    if (!f.field || !f.value) continue;
    if (f.field === 'match_type') { conds.push('t.match_type = ?'); params.push(f.value); }
  }

  const [kwRows] = await pool.query<RowDataPacket[]>(
    `SELECT
       -- keyword_text can land blank (the pipeline's global KEY_MAP maps keywordText→
       -- a 'keyword' column that sb_targeting_report lacks); fall back to targeting_text
       -- so logs show the actual target phrase instead of an empty label.
       t.keyword_id, MAX(COALESCE(NULLIF(t.keyword_text, ''), t.targeting_text)) AS keyword, t.match_type,
       t.campaign_id, MAX(t.campaign_name) AS campaign_name,
       t.ad_group_id, MAX(t.ad_group_name) AS ad_group_name,
       MAX(t.keyword_bid) AS current_bid,
       IFNULL(SUM(t.impressions),0) AS impressions,
       IFNULL(SUM(t.clicks),0)      AS clicks,
       ROUND(IFNULL(SUM(t.cost),0),2)                AS spend,
       ROUND(IFNULL(SUM(t.sales),0),2)               AS sales,
       IFNULL(SUM(t.purchases),0)                    AS orders,
       IFNULL(SUM(t.new_to_brand_purchases),0)       AS ntb_orders,
       ROUND(IFNULL((SUM(t.cost)/NULLIF(SUM(t.sales),0))*100,0),2)              AS acos,
       ROUND(IFNULL(SUM(t.sales)/NULLIF(SUM(t.cost),0),0),2)                    AS roas,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.clicks),0),0),2)                   AS cpc,
       ROUND(IFNULL((SUM(t.clicks)/NULLIF(SUM(t.impressions),0))*100,0),2)      AS ctr,
       ROUND(IFNULL((SUM(t.purchases)/NULLIF(SUM(t.clicks),0))*100,0),2)        AS cvr,
       ROUND(IFNULL((SUM(t.new_to_brand_purchases)/NULLIF(SUM(t.purchases),0))*100,0),2) AS ntb_order_share
     FROM sb_targeting_report t
     WHERE ${conds.join(' AND ')}
     GROUP BY t.keyword_id, t.campaign_id, t.ad_group_id, t.match_type
     HAVING SUM(t.impressions) > 0`,
    params,
  ).catch(() => [[] as RowDataPacket[], null]);

  const keywords = kwRows as RowDataPacket[];
  if (!keywords.length) {
    logger.info(`rule-eval(SB): sub-rule ${ruleId} found 0 keywords (window=${start}..${end}) — no SB keyword data in sb_targeting_report for this marketplace`);
    return;
  }

  // Current bids from all_targeting_list (kept fresh by bid-sync worker).
  // sb_targeting_report.keyword_bid is not populated by Amazon's report API,
  // so we look up actual live bids here instead.
  const [bidRows] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_id, MAX(keyword_bid) AS bid FROM all_targeting_list
     WHERE marketplace_id = ? AND keyword_bid > 0 GROUP BY keyword_id`,
    [data.marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null]);
  const bidByKeyword = new Map<string, number>(
    (bidRows as RowDataPacket[]).map(r => [String(r['keyword_id'] ?? ''), Number(r['bid'] ?? 0)]),
  );

  const applied    = await entitiesToSkip(pool, ruleId, data.marketplaceId);
  const td         = today();
  const pending: PendingApply[] = [];
  let evaluated = 0, matched = 0, skippedNoBid = 0;

  for (const kw of keywords) {
    const keywordId = String(kw['keyword_id'] ?? '');
    if (!keywordId || applied.has(keywordId)) continue;

    const currentBid = bidByKeyword.get(keywordId);
    if (!currentBid || currentBid <= 0) { skippedNoBid++; continue; }

    evaluated++;
    const metrics = {
      impressions:     Number(kw['impressions'] ?? 0),
      clicks:          Number(kw['clicks'] ?? 0),
      spend:           Number(kw['spend'] ?? 0),
      sales:           Number(kw['sales'] ?? 0),
      orders:          Number(kw['orders'] ?? 0),
      acos:            Number(kw['acos'] ?? 0),
      roas:            Number(kw['roas'] ?? 0),
      cpc:             Number(kw['cpc'] ?? 0),
      ctr:             Number(kw['ctr'] ?? 0),
      cvr:             Number(kw['cvr'] ?? 0),
      ntb_order_share: Number(kw['ntb_order_share'] ?? 0),
    };

    const result = evaluateRule({ criteria: criteria as never }, metrics);
    if (!result.passed) continue;

    matched++;
    const newBid     = computeNewBid(currentBid, {
      bid_change_type: (sub['bid_change_type'] as never) ?? 'INCREASE',
      bid_value:       Number(sub['bid_value'] ?? 0),
      bid_value_type:  (sub['bid_value_type'] as never) ?? 'FIXED',
      min_bid:         sub['min_bid'] != null ? Number(sub['min_bid']) : undefined,
      max_bid:         sub['max_bid'] != null ? Number(sub['max_bid']) : undefined,
      max_afford_bid:  sub['max_afford_bid'] != null ? Number(sub['max_afford_bid']) : undefined,
    });

    if (newBid === currentBid) continue;

    const label = sub['bid_value_type'] === 'PERCENTAGE'
      ? `${sub['bid_change_type']} ${sub['bid_value']}%`
      : `${sub['bid_change_type']} $${sub['bid_value']}`;
    const displayText = `Bid ${label}: $${currentBid} → $${newBid}`;

    pending.push({
      entityId: keywordId,
      isTarget: false, // SB path is keyword-based
      bid: newBid,
      log: {
        date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId,
        advertising_type: 'SPONSORED_BRANDS',
        campaign_id:   String(kw['campaign_id'] ?? ''),
        campaign_name: String(kw['campaign_name'] ?? ''),
        ad_group_id:   String(kw['ad_group_id'] ?? ''),
        ad_group_name: String(kw['ad_group_name'] ?? ''),
        keyword_id:    keywordId,
        keyword_text:  String(kw['keyword'] ?? ''),
        match_type:    String(kw['match_type'] ?? ''),
        old_bid: currentBid, new_bid: newBid,
        display_change_text: displayText,
        marketplace_id: data.marketplaceId,
      },
    });
  }

  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
  const appliedCount = await applyAndLog(pool, data.mode, pending, {
    keyword: (u) => client.bulkUpdateSbKeywordBids(u),
  });

  logger.info(
    `rule-eval(SB): rule=${ruleId} evaluated=${evaluated} matched=${matched} ` +
    `skippedNoBid=${skippedNoBid} applied=${appliedCount}/${pending.length} mode=${data.mode} userId=${data.userId}`,
  );
}

// ─── Sponsored Display bid rule (AI Strategies — SD Lanes A & B, CPC) ────────────
// Target-level (ASIN/category/audience). SD report tables carry no current bid and no
// cost type, so the current bid is sourced from all_targeting_list and vCPM campaigns
// are sourced from sd_campaigns_report. Targets on vCPM campaigns or without a known
// current bid are skipped (Lane C / vCPM is deferred). Reached only for SD strategies.

async function executeSdBidRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
): Promise<void> {
  const ruleId       = Number(sub['id']);
  const criteria     = safeJson<unknown[]>(sub['criteria'], []);
  const campaignList = safeJson<Record<string, string>>(sub['campaign_list'], {});
  const campaignIds  = Object.keys(campaignList).filter(Boolean);

  if (!criteria.length) return;

  // vCPM campaigns to skip (never run click/ACoS rules on vCPM — "silent damage" guard).
  const [costRows] = await pool.query<RowDataPacket[]>(
    `SELECT campaign_id, MAX(cost_type) AS cost_type FROM sd_campaigns_report
     WHERE marketplace_id = ? GROUP BY campaign_id`,
    [data.marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null]);
  const vcpmCampaigns = new Set(
    (costRows as RowDataPacket[])
      .filter(r => String(r['cost_type'] ?? '').toLowerCase() === 'vcpm')
      .map(r => String(r['campaign_id'] ?? '')),
  );

  // Current SD target bids (the report has none) — keyed by target/keyword id.
  const [bidRows] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_id, MAX(keyword_bid) AS bid FROM all_targeting_list
     WHERE marketplace_id = ? AND keyword_bid > 0 GROUP BY keyword_id`,
    [data.marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null]);
  const bidByTarget = new Map<string, number>(
    (bidRows as RowDataPacket[]).map(r => [String(r['keyword_id'] ?? ''), Number(r['bid'] ?? 0)]),
  );

  const conds: string[] = [
    't.marketplace_id = ?',
    't.report_date BETWEEN ? AND ?',
    't.ad_keyword_status = "ENABLED"',
    't.targeting_id IS NOT NULL',
    't.targeting_id != ""',
  ];
  const params: unknown[] = [data.marketplaceId, start, end];
  if (campaignIds.length) {
    conds.push(`t.campaign_id IN (${campaignIds.map(() => '?').join(',')})`);
    params.push(...campaignIds);
  }

  const [tgtRows] = await pool.query<RowDataPacket[]>(
    `SELECT
       -- targeting_text can be blank (the sdTargeting report carries targetingExpression,
       -- not a text); fall back to targeting_expression so logs show the real target.
       t.targeting_id, MAX(COALESCE(NULLIF(t.targeting_text, ''), t.targeting_expression)) AS target_text,
       t.campaign_id, MAX(t.campaign_name) AS campaign_name,
       t.ad_group_id, MAX(t.ad_group_name) AS ad_group_name,
       IFNULL(SUM(t.impressions),0) AS impressions,
       IFNULL(SUM(t.clicks),0)      AS clicks,
       ROUND(IFNULL(SUM(t.cost),0),2)   AS spend,
       ROUND(IFNULL(SUM(t.sales),0),2)  AS sales,
       IFNULL(SUM(t.purchases),0)   AS orders,
       IFNULL(SUM(t.detail_page_views),0) AS dpv,
       ROUND(IFNULL((SUM(t.cost)/NULLIF(SUM(t.sales),0))*100,0),2) AS acos,
       ROUND(IFNULL(SUM(t.sales)/NULLIF(SUM(t.cost),0),0),2)       AS roas,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.clicks),0),0),2)      AS cpc,
       ROUND(IFNULL((SUM(t.clicks)/NULLIF(SUM(t.impressions),0))*100,0),2) AS ctr,
       ROUND(IFNULL((SUM(t.purchases)/NULLIF(SUM(t.clicks),0))*100,0),2)   AS cvr,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.detail_page_views),0),0),2)   AS cost_per_dpv
     FROM sd_targeting_report t
     WHERE ${conds.join(' AND ')}
     GROUP BY t.targeting_id, t.campaign_id, t.ad_group_id
     HAVING SUM(t.impressions) > 0`,
    params,
  ).catch(() => [[] as RowDataPacket[], null]);

  const targets = tgtRows as RowDataPacket[];
  if (!targets.length) return;

  const applied    = await entitiesToSkip(pool, ruleId, data.marketplaceId);
  const td         = today();
  const pending: PendingApply[] = [];
  let evaluated = 0, matched = 0, skippedVcpm = 0, skippedNoBid = 0;

  for (const tg of targets) {
    const targetId  = String(tg['targeting_id'] ?? '');
    const campaignId = String(tg['campaign_id'] ?? '');
    if (!targetId || applied.has(targetId)) continue;
    if (vcpmCampaigns.has(campaignId)) { skippedVcpm++; continue; } // never touch vCPM
    const currentBid = bidByTarget.get(targetId);
    if (!currentBid || currentBid <= 0) { skippedNoBid++; continue; } // no reliable bid → skip
    evaluated++;

    const metrics = {
      impressions:  Number(tg['impressions'] ?? 0),
      clicks:       Number(tg['clicks'] ?? 0),
      spend:        Number(tg['spend'] ?? 0),
      sales:        Number(tg['sales'] ?? 0),
      orders:       Number(tg['orders'] ?? 0),
      acos:         Number(tg['acos'] ?? 0),
      roas:         Number(tg['roas'] ?? 0),
      cpc:          Number(tg['cpc'] ?? 0),
      ctr:          Number(tg['ctr'] ?? 0),
      cvr:          Number(tg['cvr'] ?? 0),
      cost_per_dpv: Number(tg['cost_per_dpv'] ?? 0),
    };

    const result = evaluateRule({ criteria: criteria as never }, metrics);
    if (!result.passed) continue;

    matched++;
    const baseBid = Math.max(currentBid, 0.02);
    const newBid  = computeNewBid(baseBid, {
      bid_change_type: (sub['bid_change_type'] as never) ?? 'INCREASE',
      bid_value:       Number(sub['bid_value'] ?? 0),
      bid_value_type:  (sub['bid_value_type'] as never) ?? 'FIXED',
      min_bid:         sub['min_bid'] != null ? Number(sub['min_bid']) : undefined,
      max_bid:         sub['max_bid'] != null ? Number(sub['max_bid']) : undefined,
      max_afford_bid:  sub['max_afford_bid'] != null ? Number(sub['max_afford_bid']) : undefined,
    });

    if (newBid === baseBid) continue;

    const label = sub['bid_value_type'] === 'PERCENTAGE'
      ? `${sub['bid_change_type']} ${sub['bid_value']}%`
      : `${sub['bid_change_type']} $${sub['bid_value']}`;
    const displayText = `Bid ${label}: $${baseBid} → $${newBid}`;

    pending.push({
      entityId: targetId,
      isTarget: true, // SD path is target-based
      bid: newBid,
      log: {
        date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId,
        advertising_type: 'SPONSORED_DISPLAY',
        campaign_id:   campaignId,
        campaign_name: String(tg['campaign_name'] ?? ''),
        ad_group_id:   String(tg['ad_group_id'] ?? ''),
        ad_group_name: String(tg['ad_group_name'] ?? ''),
        keyword_id:    targetId,                       // SD target id stored in keyword_id column
        keyword_text:  String(tg['target_text'] ?? ''),
        old_bid: baseBid, new_bid: newBid,
        display_change_text: displayText,
        marketplace_id: data.marketplaceId,
      },
    });
  }

  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
  const appliedCount = await applyAndLog(pool, data.mode, pending, {
    target: (u) => client.bulkUpdateSdTargetBids(u),
  });

  logger.info(
    `rule-eval(SD): rule=${ruleId} evaluated=${evaluated} matched=${matched} applied=${appliedCount}/${pending.length} ` +
    `skippedVcpm=${skippedVcpm} skippedNoBid=${skippedNoBid} mode=${data.mode} userId=${data.userId}`,
  );
}

// ─── main evaluation ──────────────────────────────────────────────────────────

// ─── rule-book (manual) → engine shape adapter ─────────────────────────────────
// Manual rules created via the Rule Book UI are persisted in a UI-oriented shape that
// differs from the engine's canonical shape (which AI-Strategy presets already use).
// normalizeFormSubRule maps a form-shaped sub-rule into the canonical shape so the
// existing executeBidRule / executeBudgetRule consume it unchanged.
//
// It is shape-detecting and idempotent: any field already in canonical form is passed
// through untouched, so preset rules are a guaranteed no-op (and the caller skips it
// for presets anyway).
const FORM_BID_ACTIONS: Record<string, { type: string; valueType: string }> = {
  decrease_bids_percent: { type: 'DECREASE', valueType: 'PERCENTAGE' },
  decrease_bids_value:   { type: 'DECREASE', valueType: 'FIXED' },
  increase_bids_percent: { type: 'INCREASE', valueType: 'PERCENTAGE' },
  increase_bids_value:   { type: 'INCREASE', valueType: 'FIXED' },
  set_bids:              { type: 'SET_TO',   valueType: 'FIXED' },
};

function normalizeFormSubRule(sub: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...sub };

  // 1) Criteria — coerce each threshold to a number. The form stores it as a string,
  //    which breaks the engine's strict '=' comparison (e.g. 0 === "0" is false).
  const criteria = safeJson<unknown[]>(sub['criteria'], []);
  if (Array.isArray(criteria) && criteria.length) {
    out['criteria'] = criteria.map((c) => {
      const cond = (c ?? {}) as Record<string, unknown>;
      return { ...cond, value: Number(cond['value']) };
    });
  }

  // 2) Bid action — map the form's action token to {bid_change_type, bid_value_type}.
  //    Canonical tokens (INCREASE/DECREASE/SET_TO) and non-bid actions
  //    (paused/enabled/do_nothing) are not in the map and are left untouched.
  const action = FORM_BID_ACTIONS[String(sub['bid_change_type'] ?? '')];
  if (action) {
    out['bid_change_type'] = action.type;
    out['bid_value_type']  = action.valueType;
    out['bid_value']       = Number(sub['bid_value'] ?? 0);
    // The form exposes a single limit box: a floor for decreases, a ceiling otherwise.
    const raw = sub['max_bid'];
    const limit = raw != null && raw !== '' ? Number(raw) : undefined;
    const safeLimit = limit != null && !Number.isNaN(limit) ? limit : undefined;
    if (action.type === 'DECREASE') {
      out['min_bid'] = safeLimit;
      out['max_bid'] = undefined;
    } else {
      out['max_bid'] = safeLimit;
    }
  }

  // 3) filtered_by / campaign_list — the form nests campaigns inside a filtered_by
  //    object; the engine wants a campaign_list map plus a filtered_by array of
  //    {field,value}. Only convert when filtered_by is an object (form shape); an
  //    array (canonical) is left as-is.
  const fb = safeJson<unknown>(sub['filtered_by'], null);
  if (fb && !Array.isArray(fb) && typeof fb === 'object') {
    const obj = fb as Record<string, unknown>;
    const campaigns = Array.isArray(obj['campaign_list']) ? obj['campaign_list'] : [];
    if (campaigns.length) {
      const clMap: Record<string, string> = {};
      for (const c of campaigns as Record<string, unknown>[]) {
        const id = c?.['campaign_id'];
        if (id != null && id !== '') clMap[String(id)] = String(c?.['campaign_name'] ?? '');
      }
      out['campaign_list'] = clMap;
    }
    const filters: Array<{ field: string; value: string }> = [];
    if (obj['keyword_match_type']) {
      filters.push({ field: 'match_type', value: String(obj['keyword_match_type']) });
    }
    out['filtered_by'] = filters;
  }

  return out;
}

async function runRuleEvaluation(data: RuleEvaluationJobData): Promise<void> {
  const { start, end } = lookbackRange(30);
  const pool = getTenantPool(data.dbName);

  // Load ACTIVE master rules for this marketplace (or a specific one).
  // When masterRuleId is set, this is an on-demand ("Run now") trigger: run that
  // exact rule regardless of mode. Otherwise it's the scheduled sweep, which skips
  // rules whose rule_mode is 'manual' so they only ever run on demand.
  // COALESCE keeps NULL / 'auto-run' / 'AI_STRATEGY' rules running unchanged — only
  // an explicit 'manual' is excluded.
  const masterWhere = data.masterRuleId
    ? 'marketplace_id = ? AND deleted_at IS NULL AND id = ?'
    : 'marketplace_id = ? AND deleted_at IS NULL AND rule_status = "ACTIVE" AND COALESCE(rule_mode, \'\') <> \'manual\'';
  const masterParams = data.masterRuleId
    ? [data.marketplaceId, data.masterRuleId]
    : [data.marketplaceId];

  const [masterRows] = await pool.query<RowDataPacket[]>(
    `SELECT id, name, description, rule_type, rule_mode FROM master_rule_data WHERE ${masterWhere}`,
    masterParams,
  ).catch(() => [[] as RowDataPacket[], null]);

  const masters = masterRows as RowDataPacket[];
  if (!masters.length) return;

  let totalBidRules = 0;
  let totalBudgetRules = 0;

  for (const master of masters) {
    const masterId = Number(master['id']);
    // Ad type comes from the master's description metadata (existing column).
    // Every SP/custom rule resolves to SPONSORED_PRODUCTS → unchanged behavior.
    const adType = parseStrategyAdType((master as Record<string, unknown>)['description']);
    // SB/SD strategies may use a longer lookback (e.g. SD Lane B / SB Video = 45 days),
    // read from the master metadata. SP keeps the global 30-day window unchanged.
    const stratRange = adType === 'SPONSORED_PRODUCTS'
      ? { start, end }
      : lookbackRange(parseStrategyLookbackDays((master as Record<string, unknown>)['description']));

    // The action class (bid/budget/search_term) lives on the master rule. Preset
    // (AI-Strategy) rules are already in the engine's canonical shape and must be
    // passed through without normalization.
    const masterRuleType = String((master as Record<string, unknown>)['rule_type'] ?? '');
    const isPreset = String((master as Record<string, unknown>)['rule_mode'] ?? '') === 'AI_STRATEGY';

    // On-demand ("Run now") triggers evaluate the rule regardless of active state —
    // the user explicitly asked to run it, and manual rules have no Active toggle.
    // The scheduled sweep still only runs ACTIVE sub-rules (unchanged).
    const subWhere = data.masterRuleId
      ? 'master_rule_id = ? AND deleted_at IS NULL'
      : 'master_rule_id = ? AND deleted_at IS NULL AND rule_status = "ACTIVE"';
    const [subRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, rule_type, criteria,
              bid_change_type, bid_value, bid_value_type, min_bid, max_bid, max_afford_bid,
              campaign_list, filtered_by, time_periods,
              budget_rule_type, increase_by_percentage, increased_budget_amount
       FROM rule_management
       WHERE ${subWhere}`,
      [masterId],
    ).catch(() => [[] as RowDataPacket[], null]);

    for (const sub of subRows as RowDataPacket[]) {
      // Action class is the MASTER rule's type. Manual rule-book rules store the
      // targeting type (keywords/targets/…) on the sub-rule, so it must not be read
      // from there. Fall back to the sub-rule only for legacy rows that stored it there.
      const subRuleType = String(sub['rule_type'] ?? '');
      const actionClass =
        masterRuleType === 'bid' || masterRuleType === 'budget' || masterRuleType === 'search_term'
          ? masterRuleType
          : subRuleType;

      // Translate manual rule-book rules into the engine's canonical shape. Preset
      // (AI-Strategy) rules are already canonical and pass through untouched.
      const normSub = isPreset
        ? (sub as Record<string, unknown>)
        : normalizeFormSubRule(sub as Record<string, unknown>);

      // Resolve the date window for this sub-rule from its stored time_periods.
      // AI-strategy sub-rules store [] → falls back to stratRange (unchanged).
      // Custom rules with no time_periods set → also falls back to stratRange.
      // Only custom rules with an explicit time_periods object get the user's setting.
      const subRange = resolveSubRuleRange(sub['time_periods'], stratRange);

      if (actionClass === 'bid') {
        totalBidRules++;
        if (adType === 'SPONSORED_PRODUCTS') {
          // Isolate execution: one bad sub-rule must never abort the whole job and
          // starve the remaining rules in this run.
          try {
            await executeBidRule(pool, data, masterId, normSub, subRange.start, subRange.end);
          } catch (err) {
            logger.error(
              `rule-eval: SP bid sub-rule ${sub['id']} master=${masterId} failed: ` +
              `${err instanceof Error ? err.message : String(err)}`,
            );
          }
        } else if (adType === 'SPONSORED_BRANDS' || adType === 'SPONSORED_DISPLAY') {
          // Isolate SB/SD execution: a failure in a new ad-type path must never abort the
          // whole job and starve the remaining SP/budget rules in this run.
          try {
            if (adType === 'SPONSORED_BRANDS') {
              await executeSbBidRule(pool, data, masterId, normSub, subRange.start, subRange.end);
            } else {
              await executeSdBidRule(pool, data, masterId, normSub, subRange.start, subRange.end);
            }
          } catch (err) {
            logger.error(
              `rule-eval: ${adType} sub-rule ${sub['id']} master=${masterId} failed: ` +
              `${err instanceof Error ? err.message : String(err)}`,
            );
          }
        } else {
          logger.info(
            `rule-eval: skipping ${adType} bid sub-rule ${sub['id']} master=${masterId} — unknown ad type`,
          );
        }
      } else if (actionClass === 'budget') {
        totalBudgetRules++;
        try {
          await executeBudgetRule(pool, data, masterId, normSub, subRange.start, subRange.end);
        } catch (err) {
          logger.error(
            `rule-eval: budget sub-rule ${sub['id']} master=${masterId} failed: ` +
            `${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      // 'search_term' handled by keyword harvesting (separate feature)
    }
  }

  logger.info(
    `rule-eval: done bidRules=${totalBidRules} budgetRules=${totalBudgetRules} ` +
    `mode=${data.mode} userId=${data.userId} marketplace=${data.marketplaceId}`,
  );
}

// ─── worker ───────────────────────────────────────────────────────────────────

let lastError = '';

const ruleEvaluationWorker = new Worker<RuleEvaluationJobData>(
  QUEUE_NAMES.RULE_EVALUATION,
  async (job) => { await runRuleEvaluation(job.data); },
  { connection: redisConnection, concurrency: 2, autorun: false },
);

ruleEvaluationWorker.on('completed', (job) => {
  logger.info(`rule-evaluation completed jobId=${job.id} userId=${job.data.userId} mode=${job.data.mode}`);
});

ruleEvaluationWorker.on('failed', (job, err) => {
  logger.error(`rule-evaluation failed jobId=${job?.id} attempt=${job?.attemptsMade}: ${err.message}`);
});

ruleEvaluationWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`rule-evaluation worker error: ${text}`);
});

void ruleEvaluationWorker.run().catch((err) => {
  logger.error(`rule-evaluation worker failed to start: ${String(err)}`);
});

export { ruleEvaluationWorker };
