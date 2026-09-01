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
import { evaluateRule, computeNewBid, computeNewBudget, computeNewPortfolioBudget } from '../utils/rule-engine.util.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { parseStrategyAdType, parseStrategyLookbackDays } from '../utils/ad-type.util.js';
import { logger }                       from '../utils/logger.js';
import type { RuleEvaluationJobData }   from '../types/advertising.types.js';

// ─── helpers ─────────────────────────────────────────────────────────────────

/** Returns YYYY-MM-DD for a rolling window ending (yesterday - delayDays). */
export function lookbackRange(days = 30, delayDays = 0): { start: string; end: string } {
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
export function resolveSubRuleRange(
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
    return periodToDate(fmt(firstOfMonth), fmt(yesterday), 'month_to_date');
  }

  if (type === 'week_to_date') {
    const now        = new Date();
    const yesterday  = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const monday = new Date(now);
    monday.setDate(now.getDate() - ((now.getDay() + 6) % 7)); // ISO Monday
    return periodToDate(fmt(monday), fmt(yesterday), 'week_to_date');
  }

  return fallback;
}

/**
 * A *-to-date window ends YESTERDAY, so on the first day of the period the start
 * is after the end: on the 1st of a month, month_to_date spans
 * (1st → last day of the previous month); on a Monday, week_to_date spans
 * (Monday → Sunday).
 *
 * The range is returned UNCHANGED, because the resulting zero-row SQL is the
 * correct outcome — a period-to-date rule genuinely has no data to judge on the
 * period's first day, and widening it to the rolling fallback would make the
 * rule fire on data the user never asked it to consider.
 *
 * What was missing is the signal. Previously this happened silently once a month
 * (and once a week), so an operator asking "why did my rule do nothing today?"
 * had nothing to go on. The log line is the whole point of this helper.
 */
function periodToDate(start: string, end: string, label: string): { start: string; end: string } {
  if (start > end) {
    logger.info(
      `rule-eval: ${label} window is empty today (${start} → ${end}) — the period began ` +
      `today and *-to-date ends yesterday, so there is no data to evaluate yet. ` +
      `No entities will match; this is expected on the first day of the period.`,
    );
  }
  return { start, end };
}

function safeJson<T>(v: unknown, fb: T): T {
  if (v === null || v === undefined) return fb;
  if (typeof v !== 'string') return v as T;
  try { return JSON.parse(v) as T; } catch { return fb; }
}

function today(): string { return new Date().toISOString().slice(0, 10); }

// Normalize a value that may be a JS Date (mysql2 returns DATE columns as Date objects — the
// tenant pool has no dateStrings), an ISO string, or a YYYY-MM-DD string into YYYY-MM-DD.
// Returns undefined for empty/invalid input.
export function toYmd(v: unknown): string | undefined {
  if (v == null || v === '') return undefined;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : v.toISOString().slice(0, 10);
  const s = String(v);
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : undefined;
}

// ─── dedup / retry guard ────────────────────────────────────────────────────

// Stop retrying an entity after this many failed days (with no success in between).
export const GIVE_UP_AFTER_FAILED_DAYS = 3;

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
 *
 * `scopeIds` narrows the log scan to the campaign/portfolio IDs this sub-rule's caller
 * is already operating over. Every caller only ever calls `.has()` with an entity ID
 * drawn from a candidate list already filtered to this exact same ID list, and every
 * written log row carries its owning campaign/portfolio ID (COALESCE(keyword_id,
 * campaign_id) picks the keyword/target ID as entity_id, but campaign_id is still always
 * populated on the row) — so narrowing here only drops rows that could never be looked
 * up anyway. MEMORY: previously scanned every entity this rule_id has EVER touched across
 * its entire history, marketplace-wide, even though every caller already knows the exact
 * scope. All 7 call sites guarantee scopeIds is non-empty before calling this function.
 */
async function entitiesToSkip(
  pool: Pool,
  ruleId: number,
  marketplaceId: string,
  scopeIds: string[],
): Promise<Set<string>> {
  const td = today();
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(keyword_id, campaign_id) AS entity_id,
            DATE_FORMAT(date, '%Y-%m-%d') AS d, status
     FROM adv_applied_rule_logs
     WHERE rule_id = ? AND marketplace_id = ? AND date >= DATE_SUB(?, INTERVAL 30 DAY)
       AND campaign_id IN (${scopeIds.map(() => '?').join(',')})`,
    [ruleId, marketplaceId, td, ...scopeIds],
  ).catch((err) => {
    // A failure here empties the skip set (dedup fails OPEN), so in live mode the same
    // entities get re-applied and re-logged. Surface it instead of masquerading as "nothing
    // applied yet" so a real DB fault is diagnosable.
    logger.error(`rule-eval: entitiesToSkip query failed for rule=${ruleId} — dedup will fail open: ${err instanceof Error ? err.message : String(err)}`);
    return [[] as RowDataPacket[], null];
  });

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
  const sql =
    `INSERT INTO adv_applied_rule_logs
       (date, rule_type, rule_id, master_rule_id, advertising_type,
        campaign_id, campaign_name, ad_group_id, ad_group_name,
        keyword_id, keyword_text, match_type,
        old_bid, new_bid, old_budget, new_budget,
        display_change_text, remark, marketplace_id, status, created_at, updated_at)
     VALUES (?,?,?,?,?, ?,?,?,?, ?,?,?, ?,?,?,?, ?,?,?,?, UNIX_TIMESTAMP()*1000,UNIX_TIMESTAMP()*1000)`;
  const params = [
    p.date, p.rule_type, p.rule_id, p.master_rule_id, p.advertising_type ?? null,
    p.campaign_id ?? null, p.campaign_name ?? null,
    p.ad_group_id ?? null, p.ad_group_name ?? null,
    p.keyword_id ?? null, p.keyword_text ?? null, p.match_type ?? null,
    p.old_bid ?? null, p.new_bid ?? null,
    p.old_budget ?? null, p.new_budget ?? null,
    p.display_change_text ?? null, p.remark ?? null,
    p.marketplace_id, p.status,
  ];
  // A live apply whose log row fails to write is invisible to entitiesToSkip next run, so the
  // same entity gets re-applied daily. Retry a few times before giving up, and log at ERROR
  // (not warn) on total failure so the duplicate-apply risk is visible.
  // NOTE: the dedup `date` written here and the compare in entitiesToSkip both derive from
  // today() (UTC), so they stay internally consistent regardless of DB session timezone.
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { await pool.query(sql, params); return; }
    catch (e) { lastErr = e; }
  }
  logger.error(`rule-eval: log insert FAILED after 3 attempts (rule=${p.rule_id} entity=${p.keyword_id ?? p.campaign_id ?? '?'} status=${p.status}) — entity may be re-applied next run: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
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
// A pending change is EITHER a bid change (bid set) OR a state change (state set).
type PendingApply = { entityId: string; isTarget: boolean; bid?: number; state?: 'ENABLED' | 'PAUSED'; log: LogBase };
type BidResp = Array<{ code?: string; campaignId?: string; keywordId?: string; targetId?: string; details?: string }>;
type Appliers = {
  keyword?: (u: Array<{ keywordId: string; bid: number; adGroupId?: string }>) => Promise<BidResp>;
  target?: (u: Array<{ targetId: string; bid: number }>) => Promise<BidResp>;
  keywordState?: (u: Array<{ keywordId: string; state: string }>) => Promise<BidResp>;
  targetState?: (u: Array<{ targetId: string; state: string }>) => Promise<BidResp>;
};

// Auto-targeting ("close-match" etc.) and manual product/category targets report a
// match_type of TARGETING_EXPRESSION*; everything else is a real keyword.
export function isTargetingClause(matchType: unknown): boolean {
  return /TARGETING_EXPRESSION/i.test(String(matchType ?? ''));
}

export function buildResultMap(resp: BidResp): Map<string, { ok: boolean; reason?: string }> {
  const m = new Map<string, { ok: boolean; reason?: string }>();
  for (const r of resp ?? []) {
    const id = String(r?.keywordId ?? r?.targetId ?? r?.campaignId ?? '');
    if (!id) continue;
    const ok = String(r?.code ?? '').toUpperCase() === 'SUCCESS';
    m.set(id, ok ? { ok: true } : { ok: false, reason: r?.details || r?.code || 'Amazon API error' });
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

  // State-change rules (pause/enable) route to the state appliers; bid rules to the bid appliers.
  // A given applyAndLog call is entirely one kind (one rule = one action).
  const isStateMode = pending.some(p => p.state != null);
  if (isStateMode) {
    await run(pending.filter(p => !p.isTarget), appliers.keywordState, p => ({ keywordId: p.entityId, state: p.state }));
    await run(pending.filter(p => p.isTarget), appliers.targetState, p => ({ targetId: p.entityId, state: p.state }));
  } else {
    // adGroupId is required by the SB keyword endpoint; SP ignores it. Sourced from the log row.
    await run(pending.filter(p => !p.isTarget), appliers.keyword, p => ({ keywordId: p.entityId, bid: p.bid, adGroupId: p.log.ad_group_id }));
    await run(pending.filter(p => p.isTarget), appliers.target, p => ({ targetId: p.entityId, bid: p.bid }));
  }

  let applied = 0;
  for (const p of pending) {
    const r = result.get(p.entityId) ?? { ok: false, reason: 'Not attempted' };
    if (r.ok) applied++;
    await writeLog(pool, { ...p.log, status: r.ok ? 'success' : 'failed', ...(r.ok ? {} : { remark: r.reason }) });
  }
  return applied;
}

// Guard for entity-scoped rules (bid / keyword-target state): the campaign filter is
// applied only when campaignIds is non-empty, so an empty list would run the rule against
// the ENTIRE marketplace. A rule that was scoped to campaigns but whose campaign_list parses
// empty is either genuinely empty or a truncated/corrupt TEXT column — either way, skip it.
// (executeBudgetRule / executeCampaignStateRule already bail on empty campaignIds inline.)
// AI strategies always carry a non-empty campaign_list, so this never affects them.
export function shouldSkipUnscoped(sub: Record<string, unknown>, campaignIds: string[], ruleId: number): boolean {
  if (campaignIds.length) return false;
  // Truncation/corruption is only detectable when campaign_list is still a raw JSON STRING that
  // parsed to nothing (presets store it as a string). A normalized custom rule has already been
  // turned into an object/map, so an empty object there is just a legitimately empty selection —
  // don't raise the scary "truncated" error for it.
  const raw = sub['campaign_list'];
  const rawCl = typeof raw === 'string' ? raw.trim() : '';
  if (rawCl && rawCl !== '{}' && rawCl !== '[]') {
    logger.error(
      `rule-eval: rule=${ruleId} campaign_list present but parsed empty (len=${rawCl.length}) — ` +
      `skipping to avoid a marketplace-wide apply (likely truncated/corrupt campaign_list)`,
    );
  } else {
    logger.info(`rule-eval: rule=${ruleId} has no campaigns — skipping`);
  }
  return true;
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
  if (shouldSkipUnscoped(sub, campaignIds, ruleId)) return;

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

  const applied    = await entitiesToSkip(pool, ruleId, data.marketplaceId, campaignIds);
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

  const applied = await entitiesToSkip(pool, ruleId, data.marketplaceId, campaignIds);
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

// ─── portfolio budget-cap rule (Rule Book custom rules) ──────────────────────────
// Adjusts a PORTFOLIO's budget cap (not a campaign budget). Scopes by portfolio ids from the
// sub-rule, aggregates portfolio-level spend across SP/SB/SD (reusing getPortfolioCampaignMetrics),
// evaluates criteria, and applies via the portfolio update endpoint. Portfolio-level metrics
// available here are spend/sales/clicks/impressions and their ratios (acos/roas/cpc/ctr); orders
// and cvr are not aggregated per-portfolio and evaluate as 0.
async function executePortfolioBudgetRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
): Promise<void> {
  const ruleId       = Number(sub['id']);
  const criteria     = safeJson<unknown[]>(sub['criteria'], []);
  const portfolioIds = (safeJson<unknown[]>(sub['portfolio_ids'], []) as unknown[]).map((v) => String(v ?? '').trim()).filter(Boolean);
  if (!criteria.length) { logger.info(`rule-eval: portfolio rule=${ruleId} has no criteria, skipping`); return; }
  if (!portfolioIds.length) { logger.info(`rule-eval: portfolio rule=${ruleId} has no portfolios — skipping`); return; }

  // Portfolio-level metrics don't include orders/cvr (not aggregated per portfolio); those would
  // evaluate as 0 and make a criterion like `orders < N` or `cvr < N` match unconditionally.
  // Skip loudly rather than mis-fire on a metric we can't compute at the portfolio level.
  const UNAVAILABLE = new Set(['unit_ordered', 'total_orders', 'cvr']);
  const badAttr = (criteria as Array<Record<string, unknown>>).find((c) => UNAVAILABLE.has(String(c?.['attribute'] ?? '')));
  if (badAttr) {
    logger.warn(`rule-eval: portfolio rule=${ruleId} uses a metric not available at portfolio level ("${String(badAttr['attribute'])}") — skipping to avoid a false match`);
    return;
  }

  const action = String(sub['bid_change_type'] ?? '').toUpperCase();
  const valueType = String(sub['bid_value_type'] ?? 'FIXED').toUpperCase() === 'PERCENTAGE' ? 'PERCENTAGE' : 'FIXED';
  const value = Number(sub['bid_value'] ?? 0);
  if (!['INCREASE', 'DECREASE', 'SET_TO'].includes(action)) {
    logger.info(`rule-eval: portfolio rule=${ruleId} unsupported action "${action}", skipping`);
    return;
  }

  // Portfolio-level metrics across SP/SB/SD (sum each ad type's per-campaign spend into the
  // owning portfolio).
  const metricsByPortfolio = new Map<string, { spend: number; sales: number; clicks: number; impressions: number }>();
  try {
    const m = await advertisingRepository.getPortfolioCampaignMetrics(data.dbName, data.marketplaceId, start, end);
    const pidByCampaign = new Map<string, string>();
    for (const c of m.campaigns) {
      const pid = String(c['portfolio_id'] ?? ''); const cid = String(c['campaign_id'] ?? '');
      if (pid && cid) pidByCampaign.set(cid, pid);
    }
    const addRows = (rows: RowDataPacket[]) => {
      for (const r of rows) {
        const pid = pidByCampaign.get(String(r['campaign_id'] ?? '')); if (!pid) continue;
        const agg = metricsByPortfolio.get(pid) ?? { spend: 0, sales: 0, clicks: 0, impressions: 0 };
        agg.spend += Number(r['spend'] ?? 0); agg.sales += Number(r['sales14d'] ?? 0);
        agg.clicks += Number(r['clicks'] ?? 0); agg.impressions += Number(r['impressions'] ?? 0);
        metricsByPortfolio.set(pid, agg);
      }
    };
    addRows(m.sp); addRows(m.sb); addRows(m.sd);
  } catch (err) {
    logger.error(`rule-eval: portfolio metrics query failed rule=${ruleId}: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  // Current caps + policy/dates from the local portfolio cache.
  const [portRows] = await pool.query<RowDataPacket[]>(
    `SELECT portfolio_id, name, amount AS current_cap, policy, start_date, end_date, currency_code
     FROM campaign_portfolios WHERE marketplace_id = ? AND portfolio_id IN (${portfolioIds.map(() => '?').join(',')})`,
    [data.marketplaceId, ...portfolioIds],
  ).catch(() => [[] as RowDataPacket[], null]);
  const portById = new Map<string, RowDataPacket>();
  for (const r of portRows as RowDataPacket[]) portById.set(String(r['portfolio_id']), r);

  const applied = await entitiesToSkip(pool, ruleId, data.marketplaceId, portfolioIds);
  const td = today();
  let matched = 0;
  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);

  for (const pid of portfolioIds) {
    if (applied.has(pid)) continue;
    const port = portById.get(pid);
    const currentCap = Number(port?.['current_cap'] ?? 0);
    // A percent change needs an existing cap; only an absolute SET_TO can seed a capless portfolio.
    if (currentCap <= 0 && !(action === 'SET_TO' && value > 0)) continue;

    const agg = metricsByPortfolio.get(pid) ?? { spend: 0, sales: 0, clicks: 0, impressions: 0 };
    const metrics = {
      impressions: agg.impressions, clicks: agg.clicks, spend: agg.spend, sales: agg.sales,
      orders: 0, unit_ordered: 0,
      acos: agg.sales > 0 ? Math.round((agg.spend / agg.sales) * 10000) / 100 : 0,
      roas: agg.spend > 0 ? Math.round((agg.sales / agg.spend) * 100) / 100 : 0,
      cpc:  agg.clicks > 0 ? Math.round((agg.spend / agg.clicks) * 100) / 100 : 0,
      ctr:  agg.impressions > 0 ? Math.round((agg.clicks / agg.impressions) * 10000) / 100 : 0,
      cvr: 0,
    };
    if (!evaluateRule({ criteria: criteria as never }, metrics).passed) continue;
    matched++;

    const newCap = computeNewPortfolioBudget(currentCap, action as 'INCREASE' | 'DECREASE' | 'SET_TO', valueType, value);
    if (newCap === currentCap) continue;
    const name = String(port?.['name'] ?? '');
    const disp = `Portfolio budget cap $${currentCap} → $${newCap}`;
    let status = 'dry_run', remark: string | undefined;

    if (data.mode === 'live') {
      try {
        const res = await client.updatePortfolioBudget(pid, {
          amount: newCap,
          currencyCode: String(port?.['currency_code'] ?? 'USD'),
          // mysql2 returns DATE columns as JS Date objects; normalize to YYYY-MM-DD so the
          // client's date formatting produces a valid Amazon date (not "Mon Jul 20 2026 …").
          startDate: toYmd(port?.['start_date']),
          endDate: toYmd(port?.['end_date']),
          policy: port?.['policy'] ? String(port['policy']) : 'dateRange',
        });
        status = res.ok ? 'success' : 'failed';
        remark = res.ok ? undefined : res.reason;
        if (res.ok) {
          await pool.query(
            `UPDATE campaign_portfolios SET amount = ?, updated_at = UNIX_TIMESTAMP() WHERE portfolio_id = ? AND marketplace_id = ?`,
            [newCap, pid, data.marketplaceId],
          ).catch(() => null);
        }
      } catch (err) { status = 'failed'; remark = err instanceof Error ? err.message : String(err); }
    }

    await writeLog(pool, {
      date: td, rule_type: 'budget', rule_id: ruleId, master_rule_id: masterId,
      campaign_id: pid, campaign_name: name,
      old_budget: currentCap, new_budget: newCap,
      display_change_text: disp, remark, marketplace_id: data.marketplaceId, status,
    });
  }
  logger.info(`rule-eval: portfolio-budget rule=${ruleId} matched=${matched} mode=${data.mode} userId=${data.userId}`);
}

// ─── state rule: pause / enable (Rule Book custom rules — SP) ────────────────────
// Maps a sub-rule action of 'paused'/'enabled' to a state change. Returns the target
// state, or null when the action is not a state action (bid/budget/do_nothing/etc.).
export function stateActionOf(sub: Record<string, unknown>): 'ENABLED' | 'PAUSED' | null {
  const a = String(sub['bid_change_type'] ?? '').toLowerCase();
  if (a === 'paused')  return 'PAUSED';
  if (a === 'enabled') return 'ENABLED';
  return null;
}

// Keyword/target pause-or-enable for SP custom rules. Mirrors executeBidRule's keyword fetch +
// criteria eval, but applies a STATE change (not a bid) and only touches entities NOT already in
// the target state (query filters to the opposite ad_keyword_status).
async function executeStateRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
  targetState: 'ENABLED' | 'PAUSED',
): Promise<void> {
  const ruleId       = Number(sub['id']);
  const criteria     = safeJson<unknown[]>(sub['criteria'], []);
  const campaignList = safeJson<Record<string, string>>(sub['campaign_list'], {});
  const filteredBy   = safeJson<Array<{ field: string; value: string }>>(sub['filtered_by'], []);
  const campaignIds  = Object.keys(campaignList).filter(Boolean);
  if (!criteria.length) { logger.info(`rule-eval: state rule=${ruleId} has no criteria, skipping`); return; }
  if (shouldSkipUnscoped(sub, campaignIds, ruleId)) return;

  // Act on entities currently in the OPPOSITE state (so it's a real change / natural no-op skip).
  const fromState = targetState === 'PAUSED' ? 'ENABLED' : 'PAUSED';
  const conds: string[] = [
    't.marketplace_id = ?', 't.report_date BETWEEN ? AND ?',
    't.ad_keyword_status = ?', 't.keyword_id IS NOT NULL', 't.keyword_id != ""',
  ];
  const params: unknown[] = [data.marketplaceId, start, end, fromState];
  if (campaignIds.length) { conds.push(`t.campaign_id IN (${campaignIds.map(() => '?').join(',')})`); params.push(...campaignIds); }
  for (const f of filteredBy) if (f.field === 'match_type' && f.value) { conds.push('t.match_type = ?'); params.push(f.value); }

  const [kwRows] = await pool.query<RowDataPacket[]>(
    `SELECT t.keyword_id, MAX(t.targeting) AS keyword, t.match_type,
       t.campaign_id, MAX(t.campaign_name) AS campaign_name, t.ad_group_id, MAX(t.ad_group_name) AS ad_group_name,
       IFNULL(SUM(t.impressions),0) AS impressions, IFNULL(SUM(t.clicks),0) AS clicks,
       ROUND(IFNULL(SUM(t.cost),0),2) AS spend, ROUND(IFNULL(SUM(t.sales7d),0),2) AS sales,
       IFNULL(SUM(t.purchases7d),0) AS orders,
       ROUND(IFNULL((SUM(t.cost)/NULLIF(SUM(t.sales7d),0))*100,0),2) AS acos,
       ROUND(IFNULL(SUM(t.sales7d)/NULLIF(SUM(t.cost),0),0),2) AS roas,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.clicks),0),0),2) AS cpc,
       ROUND(IFNULL((SUM(t.clicks)/NULLIF(SUM(t.impressions),0))*100,0),2) AS ctr,
       ROUND(IFNULL((SUM(t.purchases7d)/NULLIF(SUM(t.clicks),0))*100,0),2) AS cvr
     FROM sp_targeting_report t WHERE ${conds.join(' AND ')}
     GROUP BY t.keyword_id, t.campaign_id, t.ad_group_id, t.match_type`,
    // NOTE: unlike the bid paths, state (pause/enable) rules intentionally OMIT
    // `HAVING SUM(impressions) > 0` — a common pause rule targets dormant/zero-impression
    // keywords ("pause dead keywords"), which the HAVING filter would exclude.
    params,
  ).catch(() => [[] as RowDataPacket[], null]);

  const keywords = kwRows as RowDataPacket[];
  if (!keywords.length) { logger.info(`rule-eval: state rule=${ruleId} found 0 ${fromState} entities`); return; }

  const applied = await entitiesToSkip(pool, ruleId, data.marketplaceId, campaignIds);
  const td = today();
  const pending: PendingApply[] = [];
  let evaluated = 0, matched = 0;
  for (const kw of keywords) {
    const keywordId = String(kw['keyword_id'] ?? '');
    if (!keywordId || applied.has(keywordId)) continue;
    evaluated++;
    const metrics = {
      impressions: Number(kw['impressions'] ?? 0), clicks: Number(kw['clicks'] ?? 0), spend: Number(kw['spend'] ?? 0),
      sales: Number(kw['sales'] ?? 0), orders: Number(kw['orders'] ?? 0), unit_ordered: Number(kw['orders'] ?? 0),
      acos: Number(kw['acos'] ?? 0), roas: Number(kw['roas'] ?? 0), cpc: Number(kw['cpc'] ?? 0),
      ctr: Number(kw['ctr'] ?? 0), cvr: Number(kw['cvr'] ?? 0),
    };
    if (!evaluateRule({ criteria: criteria as never }, metrics).passed) continue;
    matched++;
    pending.push({
      entityId: keywordId,
      isTarget: isTargetingClause(kw['match_type']),
      state: targetState,
      log: {
        date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId, advertising_type: 'SPONSORED_PRODUCTS',
        campaign_id: String(kw['campaign_id'] ?? ''), campaign_name: String(kw['campaign_name'] ?? ''),
        ad_group_id: String(kw['ad_group_id'] ?? ''), ad_group_name: String(kw['ad_group_name'] ?? ''),
        keyword_id: keywordId, keyword_text: String(kw['keyword'] ?? ''), match_type: String(kw['match_type'] ?? ''),
        display_change_text: `${targetState === 'PAUSED' ? 'Pause' : 'Enable'}: ${fromState} → ${targetState}`,
        marketplace_id: data.marketplaceId,
      },
    });
  }

  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
  const appliedCount = await applyAndLog(pool, data.mode, pending, {
    keywordState: (u) => client.bulkUpdateKeywordStates(u),
    targetState:  (u) => client.bulkUpdateSpTargetStates(u),
  });
  logger.info(`rule-eval: state(${targetState}) rule=${ruleId} evaluated=${evaluated} matched=${matched} applied=${appliedCount}/${pending.length} mode=${data.mode} userId=${data.userId}`);
}

// Campaign pause/enable for SP custom rules. Fetches campaigns like executeBudgetRule and applies
// a campaign state change to those currently in the opposite state.
async function executeCampaignStateRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
  targetState: 'ENABLED' | 'PAUSED',
): Promise<void> {
  const ruleId       = Number(sub['id']);
  const criteria     = safeJson<unknown[]>(sub['criteria'], []);
  const campaignList = safeJson<Record<string, string>>(sub['campaign_list'], {});
  const campaignIds  = Object.keys(campaignList).filter(Boolean);
  if (!criteria.length || !campaignIds.length) return;

  const [campRows] = await pool.query<RowDataPacket[]>(
    `SELECT c.campaign_id, c.campaign_name, c.state AS current_state,
       IFNULL(SUM(t.impressions),0) AS impressions, IFNULL(SUM(t.clicks),0) AS clicks,
       ROUND(IFNULL(SUM(t.cost),0),2) AS spend, ROUND(IFNULL(SUM(t.sales7d),0),2) AS sales,
       IFNULL(SUM(t.purchases7d),0) AS orders,
       ROUND(IFNULL((SUM(t.cost)/NULLIF(SUM(t.sales7d),0))*100,0),2) AS acos,
       ROUND(IFNULL(SUM(t.sales7d)/NULLIF(SUM(t.cost),0),0),2) AS roas,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.clicks),0),0),2) AS cpc,
       ROUND(IFNULL((SUM(t.clicks)/NULLIF(SUM(t.impressions),0))*100,0),2) AS ctr,
       ROUND(IFNULL((SUM(t.purchases7d)/NULLIF(SUM(t.clicks),0))*100,0),2) AS cvr
     FROM all_campaign_list c
     LEFT JOIN sp_targeting_report t ON t.campaign_id=c.campaign_id AND t.marketplace_id=c.marketplace_id AND t.report_date BETWEEN ? AND ?
     WHERE c.marketplace_id = ? AND c.campaign_id IN (${campaignIds.map(() => '?').join(',')}) GROUP BY c.campaign_id`,
    [start, end, data.marketplaceId, ...campaignIds],
  ).catch(() => [[] as RowDataPacket[], null]);

  const campaigns = campRows as RowDataPacket[];
  if (!campaigns.length) return;
  const applied = await entitiesToSkip(pool, ruleId, data.marketplaceId, campaignIds);
  const td = today();
  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
  let matched = 0, ok = 0;

  for (const camp of campaigns) {
    const campaignId = String(camp['campaign_id'] ?? '');
    if (!campaignId || applied.has(campaignId)) continue;
    if (String(camp['current_state'] ?? '').toUpperCase() === targetState) continue; // already in target state
    const metrics = {
      impressions: Number(camp['impressions'] ?? 0), clicks: Number(camp['clicks'] ?? 0), spend: Number(camp['spend'] ?? 0),
      sales: Number(camp['sales'] ?? 0), orders: Number(camp['orders'] ?? 0), unit_ordered: Number(camp['orders'] ?? 0),
      acos: Number(camp['acos'] ?? 0), roas: Number(camp['roas'] ?? 0), cpc: Number(camp['cpc'] ?? 0),
      ctr: Number(camp['ctr'] ?? 0), cvr: Number(camp['cvr'] ?? 0),
    };
    if (!evaluateRule({ criteria: criteria as never }, metrics).passed) continue;
    matched++;
    const disp = `${targetState === 'PAUSED' ? 'Pause' : 'Enable'} campaign: ${String(camp['current_state'] ?? '')} → ${targetState}`;
    let status = 'dry_run', remark: string | undefined;
    if (data.mode === 'live') {
      try {
        const resp = await client.bulkUpdateSPCampaigns([{ campaignId, state: targetState } as never]);
        const good = (resp ?? []).some(r => String(r?.code).toUpperCase() === 'SUCCESS');
        status = good ? 'success' : 'failed';
        if (good) ok++; else remark = 'Amazon did not confirm the campaign state change';
      } catch (err) { status = 'failed'; remark = err instanceof Error ? err.message : String(err); }
    }
    await writeLog(pool, {
      date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId, advertising_type: 'SPONSORED_PRODUCTS',
      campaign_id: campaignId, campaign_name: String(camp['campaign_name'] ?? ''),
      display_change_text: disp, remark, marketplace_id: data.marketplaceId, status,
    });
  }
  logger.info(`rule-eval: campaign-state(${targetState}) rule=${ruleId} matched=${matched} applied=${ok} mode=${data.mode} userId=${data.userId}`);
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
  if (shouldSkipUnscoped(sub, campaignIds, ruleId)) return;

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
  // MEMORY: scoped to this sub-rule's campaigns (already known from the fetch above) instead
  // of the whole marketplace — every lookup below only ever queries a keyword_id drawn from
  // `keywords`, which is itself already filtered to the same campaignIds.
  const [bidRows] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_id, MAX(keyword_bid) AS bid FROM all_targeting_list
     WHERE marketplace_id = ? AND keyword_bid > 0
       AND campaign_id IN (${campaignIds.map(() => '?').join(',')})
     GROUP BY keyword_id`,
    [data.marketplaceId, ...campaignIds],
  ).catch(() => [[] as RowDataPacket[], null]);
  const bidByKeyword = new Map<string, number>();
  for (const r of bidRows as RowDataPacket[]) {
    bidByKeyword.set(String(r['keyword_id'] ?? ''), Number(r['bid'] ?? 0));
  }

  const applied    = await entitiesToSkip(pool, ruleId, data.marketplaceId, campaignIds);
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
  if (shouldSkipUnscoped(sub, campaignIds, ruleId)) return;

  // vCPM campaigns to skip (never run click/ACoS rules on vCPM — "silent damage" guard).
  // MEMORY: scoped to this sub-rule's campaigns — vcpmCampaigns is only ever consulted for
  // campaign_id values drawn from `targets` below, itself already filtered to campaignIds.
  const [costRows] = await pool.query<RowDataPacket[]>(
    `SELECT campaign_id, MAX(cost_type) AS cost_type FROM sd_campaigns_report
     WHERE marketplace_id = ? AND campaign_id IN (${campaignIds.map(() => '?').join(',')})
     GROUP BY campaign_id`,
    [data.marketplaceId, ...campaignIds],
  ).catch(() => [[] as RowDataPacket[], null]);
  const vcpmCampaigns = new Set<string>();
  for (const r of costRows as RowDataPacket[]) {
    if (String(r['cost_type'] ?? '').toLowerCase() === 'vcpm') {
      vcpmCampaigns.add(String(r['campaign_id'] ?? ''));
    }
  }

  // Current SD target bids (the report has none) — keyed by target/keyword id.
  // MEMORY: scoped to this sub-rule's campaigns — same reasoning as the SB bid map above.
  const [bidRows] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_id, MAX(keyword_bid) AS bid FROM all_targeting_list
     WHERE marketplace_id = ? AND keyword_bid > 0
       AND campaign_id IN (${campaignIds.map(() => '?').join(',')})
     GROUP BY keyword_id`,
    [data.marketplaceId, ...campaignIds],
  ).catch(() => [[] as RowDataPacket[], null]);
  const bidByTarget = new Map<string, number>();
  for (const r of bidRows as RowDataPacket[]) {
    bidByTarget.set(String(r['keyword_id'] ?? ''), Number(r['bid'] ?? 0));
  }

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

  const applied    = await entitiesToSkip(pool, ruleId, data.marketplaceId, campaignIds);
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

// Portfolio budget-cap action tokens (from the client rulePortfolioDD) → canonical
// {action, valueType}. Reuses the same bid_change_type/bid_value_type/bid_value fields that
// executePortfolioBudgetRule reads.
const FORM_PORTFOLIO_ACTIONS: Record<string, { type: string; valueType: string }> = {
  decrease_budget_caps_percent: { type: 'DECREASE', valueType: 'PERCENTAGE' },
  decrease_budget_caps_value:   { type: 'DECREASE', valueType: 'FIXED' },
  increase_budget_caps_percent: { type: 'INCREASE', valueType: 'PERCENTAGE' },
  increase_budget_caps_value:   { type: 'INCREASE', valueType: 'FIXED' },
  set_budget_caps:              { type: 'SET_TO',   valueType: 'FIXED' },
};

export function normalizeFormSubRule(sub: Record<string, unknown>): Record<string, unknown> {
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

  // 2b) Portfolio budget-cap action — same canonical fields as the bid path.
  const pAction = FORM_PORTFOLIO_ACTIONS[String(sub['bid_change_type'] ?? '')];
  if (pAction) {
    out['bid_change_type'] = pAction.type;
    out['bid_value_type']  = pAction.valueType;
    out['bid_value']       = Number(sub['bid_value'] ?? 0);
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
    // Portfolio scope: the form nests portfolio ids under filtered_by.portfolio_list (array or
    // a single id). Surface them as a flat portfolio_ids array for executePortfolioBudgetRule,
    // since the reshaped filtered_by array below drops them.
    const pl = obj['portfolio_list'];
    if (pl != null && pl !== '') {
      // `String(v ?? '')` rather than `String(v)`: String(null) is the
      // four-character string 'null', which is TRUTHY and so survived
      // `.filter(Boolean)`. The bogus id then reached the portfolio query and
      // matched nothing. (JSON.stringify turns an undefined array element into
      // null, so a blank form field lands here as null.) Mirrors
      // normalizeCampaignIds in keyword-harvesting.worker, which already did this.
      out['portfolio_ids'] = (Array.isArray(pl) ? pl : [pl])
        .map((v) => String(v ?? '').trim())
        .filter(Boolean);
    }
    const filters: Array<{ field: string; value: string }> = [];
    if (obj['keyword_match_type']) {
      filters.push({ field: 'match_type', value: String(obj['keyword_match_type']) });
    }
    out['filtered_by'] = filters;
  }

  return out;
}

export async function runRuleEvaluation(data: RuleEvaluationJobData): Promise<void> {
  // Scheduled sweeps delay the window end by 1 day so they don't act on the still-arriving
  // latest day (Amazon report/attribution lag). On-demand "Run now" (masterRuleId set) keeps
  // delayDays=0 — the user explicitly wants the freshest possible data.
  const delayDays = data.masterRuleId ? 0 : 1;
  const { start, end } = lookbackRange(30, delayDays);
  const pool = getTenantPool(data.dbName);

  // Freshness signal: if the newest SP report row is older than the window end, the data
  // pipeline is lagging and rules are evaluating over an incomplete window. Warn (don't
  // block) so a stalled pipeline is visible instead of silently shrinking the window.
  const [freshRows] = await pool.query<RowDataPacket[]>(
    `SELECT MAX(report_date) AS latest FROM sp_targeting_report WHERE marketplace_id = ?`,
    [data.marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null]);
  const latest = toYmd((freshRows as RowDataPacket[])[0]?.['latest']);
  if (latest && latest < end) {
    logger.warn(
      `rule-eval: sp_targeting_report latest=${latest} is older than window end=${end} ` +
      `for userId=${data.userId} marketplace=${data.marketplaceId} — report pipeline may be lagging`,
    );
  }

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
  ).catch((err) => {
    // If this fails the whole job silently does nothing (masters=[] → early return) and looks
    // healthy. Log it so a DB fault is distinguishable from "this tenant has no rules".
    logger.error(`rule-eval: master_rule_data query failed for userId=${data.userId} marketplace=${data.marketplaceId}: ${err instanceof Error ? err.message : String(err)}`);
    return [[] as RowDataPacket[], null];
  });

  const masters = masterRows as RowDataPacket[];
  if (!masters.length) return;

  let totalBidRules = 0;
  let totalBudgetRules = 0;
  let totalStateRules = 0;

  for (const master of masters) {
    const masterId = Number(master['id']);
    // Ad type comes from the master's description metadata (existing column).
    // Every SP/custom rule resolves to SPONSORED_PRODUCTS → unchanged behavior.
    const adType = parseStrategyAdType((master as Record<string, unknown>)['description']);
    // SB/SD strategies may use a longer lookback (e.g. SD Lane B / SB Video = 45 days),
    // read from the master metadata. SP keeps the global 30-day window unchanged.
    const stratRange = adType === 'SPONSORED_PRODUCTS'
      ? { start, end }
      : lookbackRange(parseStrategyLookbackDays((master as Record<string, unknown>)['description']), delayDays);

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

      // Pause/enable (state) actions take priority over the bid/budget action class —
      // they're a state change, not a bid/budget change. SP-only (custom Rule Book rules).
      const stateAction = stateActionOf(normSub);
      if (stateAction && adType !== 'SPONSORED_PRODUCTS') {
        // State (pause/enable) execution reads sp_targeting_report and applies via the SP
        // state endpoints, so it is SP-only. Rule Book is SP-only by design and presets never
        // emit paused/enabled, so this branch is defensive: if an SB/SD rule ever carries a
        // state action, skip it rather than misroute an SB/SD entity id to the SP API.
        logger.info(
          `rule-eval: skipping ${adType} state sub-rule ${sub['id']} master=${masterId} — ` +
          `pause/enable is supported for Sponsored Products only`,
        );
      } else if (stateAction) {
        totalStateRules++;
        const scope = String(sub['rule_type'] ?? '');
        try {
          if (scope === 'campaigns') {
            await executeCampaignStateRule(pool, data, masterId, normSub, subRange.start, subRange.end, stateAction);
          } else {
            await executeStateRule(pool, data, masterId, normSub, subRange.start, subRange.end, stateAction);
          }
        } catch (err) {
          logger.error(
            `rule-eval: state sub-rule ${sub['id']} master=${masterId} failed: ` +
            `${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } else if (actionClass === 'bid') {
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
        const scope = String(sub['rule_type'] ?? '');
        // Campaign budget is SP-only (executeBudgetRule → SP /sp/campaigns). Portfolio budget
        // caps are ad-type-agnostic (a portfolio spans ad types) and always resolve to SP here.
        // Guard: never send an SB/SD campaign-budget rule to the SP endpoint.
        if (scope !== 'portfolios' && adType !== 'SPONSORED_PRODUCTS') {
          logger.info(`rule-eval: skipping ${adType} budget sub-rule ${sub['id']} master=${masterId} — campaign budget is Sponsored Products only`);
          continue;
        }
        try {
          if (scope === 'portfolios') {
            await executePortfolioBudgetRule(pool, data, masterId, normSub, subRange.start, subRange.end);
          } else {
            await executeBudgetRule(pool, data, masterId, normSub, subRange.start, subRange.end);
          }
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
    `rule-eval: done bidRules=${totalBidRules} budgetRules=${totalBudgetRules} stateRules=${totalStateRules} ` +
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

// Auto-run in normal server/worker processes. Tests/CLI that only need runRuleEvaluation set
// RULE_WORKER_AUTORUN=false so importing this module doesn't start consuming jobs.
if (process.env['RULE_WORKER_AUTORUN'] !== 'false') {
  void ruleEvaluationWorker.run().catch((err) => {
    logger.error(`rule-evaluation worker failed to start: ${String(err)}`);
  });
}

export { ruleEvaluationWorker };
