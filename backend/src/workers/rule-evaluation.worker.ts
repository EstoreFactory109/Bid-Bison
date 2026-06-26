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
import { AmazonAdvertisingClient }      from '../lib/amazon-advertising.client.js';
import { QUEUE_NAMES }                  from '../lib/queue.js';
import { evaluateRule, computeNewBid, computeNewBudget } from '../utils/rule-engine.util.js';
import { parseStrategyAdType, parseStrategyLookbackDays } from '../utils/ad-type.util.js';
import { logger }                       from '../utils/logger.js';
import type { RuleEvaluationJobData }   from '../types/advertising.types.js';

// ─── helpers ─────────────────────────────────────────────────────────────────

/** Returns YYYY-MM-DD for `daysAgo` days before yesterday. */
function lookbackRange(days = 30): { start: string; end: string } {
  const end   = new Date();
  end.setDate(end.getDate() - 1);            // yesterday — data is complete
  const start = new Date(end);
  start.setDate(start.getDate() - (days - 1));
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return { start: fmt(start), end: fmt(end) };
}

function safeJson<T>(v: unknown, fb: T): T {
  if (v === null || v === undefined) return fb;
  if (typeof v !== 'string') return v as T;
  try { return JSON.parse(v) as T; } catch { return fb; }
}

function today(): string { return new Date().toISOString().slice(0, 10); }

// ─── dedup guard ──────────────────────────────────────────────────────────────

/** Returns a Set of `keywordId|campaignId` strings already logged today for this sub-rule. */
async function alreadyAppliedToday(
  pool: Pool,
  ruleId: number,
  marketplaceId: string,
): Promise<Set<string>> {
  const td = today();
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(keyword_id, campaign_id) AS entity_id
     FROM adv_applied_rule_logs
     WHERE rule_id = ? AND marketplace_id = ? AND DATE(created_at) = ?`,
    [ruleId, marketplaceId, td],
  ).catch(() => [[] as RowDataPacket[], null]);
  return new Set((rows as RowDataPacket[]).map(r => String(r['entity_id'] ?? '')));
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
  await pool.query(
    `INSERT INTO adv_applied_rule_logs
       (date, rule_type, rule_id, master_rule_id, advertising_type,
        campaign_id, campaign_name, ad_group_id, ad_group_name,
        keyword_id, keyword_text, match_type,
        old_bid, new_bid, old_budget, new_budget,
        display_change_text, remark, marketplace_id, status, created_at, updated_at)
     VALUES (?,?,?,?,?, ?,?,?,?, ?,?,?, ?,?,?,?, ?,?,?,?, NOW(),NOW())`,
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
    logger.debug(`rule-eval: sub-rule ${ruleId} has no criteria, skipping`);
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
       t.keyword_id, MAX(t.keyword) AS keyword, t.match_type,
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
  if (!keywords.length) return;

  const applied    = await alreadyAppliedToday(pool, ruleId, data.marketplaceId);
  const td         = today();
  const bidUpdates: { keywordId: string; bid: number }[] = [];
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

    if (newBid === currentBid) continue; // bid unchanged

    const label = sub['bid_value_type'] === 'PERCENTAGE'
      ? `${sub['bid_change_type']} ${sub['bid_value']}%`
      : `${sub['bid_change_type']} $${sub['bid_value']}`;
    const displayText = `Bid ${label}: $${currentBid} → $${newBid}`;

    if (data.mode === 'live') bidUpdates.push({ keywordId, bid: newBid });

    await writeLog(pool, {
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
      status: data.mode === 'live' ? 'success' : 'dry_run',
    });
  }

  // ── apply all bid updates in a single batch call ──
  if (data.mode === 'live' && bidUpdates.length) {
    try {
      const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
      await client.bulkUpdateKeywordBids(bidUpdates);
      logger.info(
        `rule-eval: bid rule ${ruleId} applied ${bidUpdates.length} updates userId=${data.userId}`,
      );
    } catch (err) {
      logger.error(
        `rule-eval: bid rule ${ruleId} Amazon batch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  logger.info(
    `rule-eval: bid rule=${ruleId} evaluated=${evaluated} matched=${matched} ` +
    `updates=${bidUpdates.length} mode=${data.mode} userId=${data.userId}`,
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

  const applied = await alreadyAppliedToday(pool, ruleId, data.marketplaceId);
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
        logger.error(
          `rule-eval: budget update failed campaign=${campaignId}: ${err instanceof Error ? err.message : String(err)}`,
        );
        await writeLog(pool, {
          date: td, rule_type: 'budget', rule_id: ruleId, master_rule_id: masterId,
          campaign_id: campaignId, campaign_name: String(camp['campaign_name'] ?? ''),
          old_budget: currentBudget, new_budget: newBudget,
          display_change_text: displayText, remark: 'Amazon API error',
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
// Mirrors executeBidRule but reads sb_keywords_report_v2, computes the SB-specific
// NTB order-share signal, and pushes via the SB keyword endpoint. Reached only for
// rules whose master metadata sets ad_type=SPONSORED_BRANDS — never for SP/custom rules.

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
    logger.debug(`rule-eval(SB): sub-rule ${ruleId} has no criteria, skipping`);
    return;
  }

  const conds: string[] = [
    't.marketplace_id = ?',
    't.report_date BETWEEN ? AND ?',
    't.keyword_status = "ENABLED"',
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
       t.keyword_id, MAX(t.keyword_text) AS keyword, t.match_type,
       t.campaign_id, MAX(t.campaign_name) AS campaign_name,
       t.ad_group_id, MAX(t.ad_group_name) AS ad_group_name,
       MAX(t.keyword_bid) AS current_bid,
       IFNULL(SUM(t.impressions),0) AS impressions,
       IFNULL(SUM(t.clicks),0)      AS clicks,
       ROUND(IFNULL(SUM(t.cost),0),2)                AS spend,
       ROUND(IFNULL(SUM(t.attributed_sales_14d),0),2) AS sales,
       IFNULL(SUM(t.attributed_conversions_14d),0)   AS orders,
       IFNULL(SUM(t.attributed_orders_new_to_brand_14d),0) AS ntb_orders,
       ROUND(IFNULL((SUM(t.cost)/NULLIF(SUM(t.attributed_sales_14d),0))*100,0),2) AS acos,
       ROUND(IFNULL(SUM(t.attributed_sales_14d)/NULLIF(SUM(t.cost),0),0),2)       AS roas,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.clicks),0),0),2)                     AS cpc,
       ROUND(IFNULL((SUM(t.clicks)/NULLIF(SUM(t.impressions),0))*100,0),2)        AS ctr,
       ROUND(IFNULL((SUM(t.attributed_conversions_14d)/NULLIF(SUM(t.clicks),0))*100,0),2) AS cvr,
       ROUND(IFNULL((SUM(t.attributed_orders_new_to_brand_14d)/NULLIF(SUM(t.attributed_conversions_14d),0))*100,0),2) AS ntb_order_share
     FROM sb_keywords_report_v2 t
     WHERE ${conds.join(' AND ')}
     GROUP BY t.keyword_id, t.campaign_id, t.ad_group_id, t.match_type
     HAVING SUM(t.impressions) > 0`,
    params,
  ).catch(() => [[] as RowDataPacket[], null]);

  const keywords = kwRows as RowDataPacket[];
  if (!keywords.length) return;

  const applied    = await alreadyAppliedToday(pool, ruleId, data.marketplaceId);
  const td         = today();
  const bidUpdates: { keywordId: string; bid: number }[] = [];
  let evaluated = 0, matched = 0;

  for (const kw of keywords) {
    evaluated++;
    const keywordId = String(kw['keyword_id'] ?? '');
    if (!keywordId || applied.has(keywordId)) continue;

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
    const currentBid = Math.max(Number(kw['current_bid'] ?? 0.02), 0.02);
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

    if (data.mode === 'live') bidUpdates.push({ keywordId, bid: newBid });

    await writeLog(pool, {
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
      status: data.mode === 'live' ? 'success' : 'dry_run',
    });
  }

  if (data.mode === 'live' && bidUpdates.length) {
    try {
      const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
      await client.bulkUpdateSbKeywordBids(bidUpdates);
      logger.info(`rule-eval(SB): rule ${ruleId} applied ${bidUpdates.length} updates userId=${data.userId}`);
    } catch (err) {
      logger.error(`rule-eval(SB): rule ${ruleId} Amazon batch failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  logger.info(
    `rule-eval(SB): rule=${ruleId} evaluated=${evaluated} matched=${matched} ` +
    `updates=${bidUpdates.length} mode=${data.mode} userId=${data.userId}`,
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
       t.targeting_id, MAX(t.targeting_text) AS target_text,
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

  const applied    = await alreadyAppliedToday(pool, ruleId, data.marketplaceId);
  const td         = today();
  const bidUpdates: { targetId: string; bid: number }[] = [];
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

    if (data.mode === 'live') bidUpdates.push({ targetId, bid: newBid });

    await writeLog(pool, {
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
      status: data.mode === 'live' ? 'success' : 'dry_run',
    });
  }

  if (data.mode === 'live' && bidUpdates.length) {
    try {
      const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
      await client.bulkUpdateSdTargetBids(bidUpdates);
      logger.info(`rule-eval(SD): rule ${ruleId} applied ${bidUpdates.length} updates userId=${data.userId}`);
    } catch (err) {
      logger.error(`rule-eval(SD): rule ${ruleId} Amazon batch failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  logger.info(
    `rule-eval(SD): rule=${ruleId} evaluated=${evaluated} matched=${matched} updates=${bidUpdates.length} ` +
    `skippedVcpm=${skippedVcpm} skippedNoBid=${skippedNoBid} mode=${data.mode} userId=${data.userId}`,
  );
}

// ─── main evaluation ──────────────────────────────────────────────────────────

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
    `SELECT id, name, description FROM master_rule_data WHERE ${masterWhere}`,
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

    const [subRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, rule_type, criteria,
              bid_change_type, bid_value, bid_value_type, min_bid, max_bid, max_afford_bid,
              campaign_list, filtered_by,
              budget_rule_type, increase_by_percentage, increased_budget_amount
       FROM rule_management
       WHERE master_rule_id = ? AND deleted_at IS NULL AND rule_status = "ACTIVE"`,
      [masterId],
    ).catch(() => [[] as RowDataPacket[], null]);

    for (const sub of subRows as RowDataPacket[]) {
      const ruleType = String(sub['rule_type'] ?? '');

      if (ruleType === 'bid') {
        totalBidRules++;
        if (adType === 'SPONSORED_PRODUCTS') {
          await executeBidRule(pool, data, masterId, sub as Record<string, unknown>, start, end);
        } else if (adType === 'SPONSORED_BRANDS' || adType === 'SPONSORED_DISPLAY') {
          // Isolate SB/SD execution: a failure in a new ad-type path must never abort the
          // whole job and starve the remaining SP/budget rules in this run.
          try {
            if (adType === 'SPONSORED_BRANDS') {
              await executeSbBidRule(pool, data, masterId, sub as Record<string, unknown>, stratRange.start, stratRange.end);
            } else {
              await executeSdBidRule(pool, data, masterId, sub as Record<string, unknown>, stratRange.start, stratRange.end);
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
      } else if (ruleType === 'budget') {
        totalBudgetRules++;
        await executeBudgetRule(pool, data, masterId, sub as Record<string, unknown>, start, end);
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
