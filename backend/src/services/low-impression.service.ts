/**
 * low-impression.service.ts — the AI raises the bid of keywords that get almost no impressions
 * (ad expert, Nov 2026), once per AI check, for the SP campaigns of active AI bid strategies
 * (AI Strategies and Autopilot). Rules in utils/low-impression.util.ts.
 *
 * Runs after the placement tuner and before any AI bid rule, so a keyword raised here is left
 * alone by the tiers in the same check (AiCheck.touched). Never during the learning period,
 * while the safety check has stopped raises, for the comparison group, for locked keywords, for
 * keywords a person changed in the last 14 days, or in a campaign whose placement just moved.
 * Bids go through the app's own path (advertisingService.updateKeywordBids: held at the account
 * max and stock caps, only what Amazon accepted counts, History with the strategy as source).
 * Preview (not live) only logs. Every failure is logged and ignored.
 */

import type { RowDataPacket } from 'mysql2/promise';
import type { AiCheck } from './ai-check.service.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { tunableCampaigns } from './placement-tuner.service.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { maxBidResolver } from '../repositories/max-bid.repository.js';
import { inHoldout } from '../utils/ai-holdout.util.js';
import { MANUAL_CAP_HOLD_DAYS } from '../utils/ai-raise.util.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { chunk } from '../utils/number.util.js';
import { nowSec, shiftYmdUtc, todayYmd } from '../utils/time.util.js';
import { logger } from '../utils/logger.js';
import {
  BUDGET_CHECK_DAYS, LOW_IMPRESSION_MAX, LOW_IMPRESSION_MAX_RAISES, LOW_IMPRESSION_RAISE_LOOKBACK_DAYS,
  LOW_IMPRESSION_WINDOW_DAYS, isBudgetLimited, lowImpressionDecision, lowImpressionText,
} from '../utils/low-impression.util.js';

/** The History name of these raises (source 'rule', source_id = the strategy). */
export const LOW_IMPRESSION_SOURCE_NAME = 'AI raise for low impressions';
/** Human History sources: a keyword one of them changed recently is the seller's. */
const HUMAN_SOURCES = ['you', 'bmate', 'outside'];

export interface LowImpressionJob {
  userId: string | number;
  dbName: string;
  marketplaceId: string;
  live: boolean;
}

type Row = { id: string; campaignId: string; adGroupId: string | null; bid: number; targetingType: string | null; label: string; match: string | null; campaignName: string | null; createdAt: number | null };

export const lowImpressionService = {
  async run(job: LowImpressionJob, check: AiCheck, masters: Array<Record<string, unknown>>): Promise<void> {
    try {
      await runRaises(job, check, masters);
    } catch (err) {
      logger.warn(`low-impression: skipped for userId=${job.userId} marketplace=${job.marketplaceId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
};

async function runRaises(job: LowImpressionJob, check: AiCheck, masters: Array<Record<string, unknown>>): Promise<void> {
  if (check.watchUntil) return;
  const pool = getTenantPool(job.dbName);
  if (await autopilotRepository.raisesStopped(pool, job.marketplaceId)) return;
  const owner = tunableCampaigns(masters);
  for (const c of check.placementChanged.keys()) owner.delete(c);
  if (!owner.size) return;
  const campaignIds = [...owner.keys()];
  const today = todayYmd();
  const end = shiftYmdUtc(today, -1);
  const start = shiftYmdUtc(end, -(LOW_IMPRESSION_WINDOW_DAYS - 1));

  const [kwRows] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_id, campaign_id, ad_group_id, keyword_bid, targeting_type, COALESCE(keyword, targeting) AS label,
            match_type, campaign_name, created_at
       FROM all_targeting_list
      WHERE marketplace_id = ? AND campaign_id IN (?) AND keyword_bid > 0
        AND campaign_type = 'SPONSORED_PRODUCTS'
        AND UPPER(COALESCE(ad_keyword_status, '')) = 'ENABLED' AND UPPER(COALESCE(campaign_status, '')) = 'ENABLED'
        AND keyword_id IS NOT NULL AND keyword_id <> ''`,
    [job.marketplaceId, campaignIds]);
  const rows: Row[] = kwRows.map((r) => ({
    id: String(r['keyword_id']), campaignId: String(r['campaign_id']), adGroupId: r['ad_group_id'] ? String(r['ad_group_id']) : null,
    bid: Number(r['keyword_bid']) || 0, targetingType: r['targeting_type'] ? String(r['targeting_type']) : null,
    label: String(r['label'] ?? ''), match: r['match_type'] ? String(r['match_type']) : null,
    campaignName: r['campaign_name'] ? String(r['campaign_name']) : null,
    createdAt: Number(r['created_at']) || null,
  })).filter((r) => !check.locked.has(r.id) && !check.touched.has(r.id)
    && !(check.holdoutPct > 0 && !check.holdoutExcluded.has(r.id) && inHoldout(job.marketplaceId, r.id, check.holdoutPct)));
  if (!rows.length) return;
  const ids = rows.map((r) => r.id);

  const impressions = new Map<string, number>();
  for (const part of chunk(ids, 500)) {
    const [rs] = await pool.query<RowDataPacket[]>(
      `SELECT keyword_id AS id, SUM(impressions) AS n FROM sp_targeting_report
        WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND keyword_id IN (?) GROUP BY keyword_id`,
      [job.marketplaceId, start, end, part]);
    for (const r of rs) impressions.set(String(r['id']), Number(r['n']) || 0);
  }
  const candidates = rows.filter((r) => (impressions.get(r.id) ?? 0) < LOW_IMPRESSION_MAX);
  if (!candidates.length) return;
  const candIds = candidates.map((r) => r.id);

  const since = nowSec();
  const [budgetRows, priorRows, humanRows, ceilings] = await Promise.all([
    pool.query<RowDataPacket[]>(
      `SELECT campaign_id, report_date, SUM(cost) AS cost, MAX(campaign_budget_amount) AS budget FROM sp_campaigns_report
        WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND campaign_id IN (?) GROUP BY campaign_id, report_date`,
      [job.marketplaceId, shiftYmdUtc(end, -(BUDGET_CHECK_DAYS - 1)), end, [...new Set(candidates.map((r) => r.campaignId))]],
    ).then(([r]) => r),
    pool.query<RowDataPacket[]>(
      `SELECT entity_id, COUNT(*) AS n FROM change_events
        WHERE marketplace_id = ? AND field = 'bid' AND source_name = ? AND status <> 'undone' AND created_at >= ? AND entity_id IN (?)
        GROUP BY entity_id`,
      [job.marketplaceId, LOW_IMPRESSION_SOURCE_NAME, since - LOW_IMPRESSION_RAISE_LOOKBACK_DAYS * 86_400, candIds],
    ).then(([r]) => r),
    pool.query<RowDataPacket[]>(
      `SELECT DISTINCT entity_id FROM change_events
        WHERE marketplace_id = ? AND field = 'bid' AND source IN (?) AND created_at >= ? AND entity_id IN (?)`,
      [job.marketplaceId, HUMAN_SOURCES, since - MANUAL_CAP_HOLD_DAYS * 86_400, candIds],
    ).then(([r]) => r),
    strategyCeilings(pool, masters),
  ]);

  const budgetDays = new Map<string, Array<{ cost: number; budget: number | null }>>();
  for (const r of budgetRows) {
    const id = String(r['campaign_id']);
    budgetDays.set(id, [...(budgetDays.get(id) ?? []), { cost: Number(r['cost']) || 0, budget: r['budget'] == null ? null : Number(r['budget']) }]);
  }
  const prior = new Map(priorRows.map((r) => [String(r['entity_id']), Number(r['n']) || 0]));
  const human = new Set(humanRows.map((r) => String(r['entity_id'])));
  const maxOf = await maxBidResolver(job.dbName, job.marketplaceId);
  const { decimals } = getBidLimits(job.marketplaceId);
  const cur = currencySymbolFor(job.marketplaceId);

  const planned: Array<{ row: Row; masterId: number; bid: number; text: string }> = [];
  let noTraffic = 0;
  for (const r of candidates) {
    if (human.has(r.id)) continue;
    const masterId = owner.get(r.campaignId)!;
    const caps = [ceilings.get(masterId) ?? null, maxOf('SP', r.campaignId, r.adGroupId, r.id)].filter((v): v is number => v != null && v > 0);
    const d = lowImpressionDecision({
      impressions: impressions.get(r.id) ?? 0,
      liveDays: r.createdAt ? (since - r.createdAt) / 86_400 : null,
      budgetLimited: isBudgetLimited(budgetDays.get(r.campaignId) ?? []),
      bid: r.bid, ceiling: caps.length ? Math.min(...caps) : null,
      priorRaises: prior.get(r.id) ?? 0, decimals,
    });
    if (d.action === 'no_traffic') {
      noTraffic++;
      check.note(check.scopeFor(masterId, 'SP', null, end), r.id, 'watching',
        `No traffic: ${LOW_IMPRESSION_MAX_RAISES} raises and still under ${LOW_IMPRESSION_MAX} impressions in ${LOW_IMPRESSION_WINDOW_DAYS} days, so the AI leaves it`,
        { label: r.label, matchType: r.match, campaignId: r.campaignId, campaignName: r.campaignName, oldBid: r.bid });
      continue;
    }
    if (d.action !== 'raise') continue;
    planned.push({ row: r, masterId, bid: d.bid, text: lowImpressionText(cur, r.bid, d.bid, impressions.get(r.id) ?? 0, (prior.get(r.id) ?? 0) + 1) });
  }
  logger.info(`low-impression: ${planned.length} raises, ${noTraffic} marked no traffic (window ${start}..${end}, live=${job.live}) userId=${job.userId} marketplace=${job.marketplaceId}`);
  for (const p of planned) check.touched.add(p.row.id);
  if (!planned.length) return;
  if (!job.live) {
    for (const p of planned) logger.info(`low-impression: preview keyword=${p.row.id} ${p.text}`);
    return;
  }

  // Loaded here, not at the top: the rule-evaluation worker imports this file.
  const { advertisingService } = await import('./advertising.service.js');
  const byKeyword = new Map(planned.map((p) => [p.row.id, p]));
  for (const part of chunk(planned, 200)) {
    try {
      const res = await advertisingService.updateKeywordBids(String(job.userId), {
        marketplace_id: job.marketplaceId,
        updates: part.map((p) => ({
          keyword_id: p.row.id, bid: p.bid, campaign_type: 'SPONSORED_PRODUCTS',
          ...(p.row.targetingType ? { targeting_type: p.row.targetingType } : {}),
          ...(p.row.adGroupId ? { ad_group_id: p.row.adGroupId } : {}),
        })),
      } as never, {
        source: 'rule',
        sourceName: () => LOW_IMPRESSION_SOURCE_NAME,
        sourceId: (id) => byKeyword.get(id)?.masterId ?? null,
      });
      for (const a of res.results ?? []) {
        const p = byKeyword.get(String(a.entity_id));
        if (!p) continue;
        if (a.status !== 'applied') {
          logger.warn(`low-impression: keyword=${p.row.id} not raised: ${a.error ?? 'Amazon did not confirm the change'}`);
          continue;
        }
        await check.recordChange(check.scopeFor(p.masterId, 'SP', null, end), {
          keyword_id: p.row.id, keyword_text: p.row.label, match_type: p.row.match ?? undefined,
          campaign_id: p.row.campaignId, campaign_name: p.row.campaignName ?? undefined,
          old_bid: p.row.bid, new_bid: p.bid, display_change_text: p.text,
          ai_metrics: { impressions: impressions.get(p.row.id) ?? 0 },
        });
      }
    } catch (err) {
      logger.warn(`low-impression: update failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/**
 * The highest bid each AI strategy allows: the lowest max_bid / max_afford_bid of its sub-rules
 * (Autopilot writes its bid ceiling there). Unreadable = none: the account max still holds.
 */
async function strategyCeilings(pool: ReturnType<typeof getTenantPool>, masters: Array<Record<string, unknown>>): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  const ids = masters.map((m) => Number(m['id'])).filter((n) => n > 0);
  if (!ids.length) return out;
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT master_rule_id, MIN(NULLIF(LEAST(COALESCE(NULLIF(max_bid, 0), 1e9), COALESCE(NULLIF(max_afford_bid, 0), 1e9)), 1e9)) AS cap
         FROM rule_management WHERE master_rule_id IN (?) AND deleted_at IS NULL GROUP BY master_rule_id`, [ids]);
    for (const r of rows) if (Number(r['cap']) > 0) out.set(Number(r['master_rule_id']), Number(r['cap']));
  } catch (err) {
    logger.warn(`low-impression: strategy ceilings unreadable: ${err instanceof Error ? err.message : String(err)}`);
  }
  return out;
}
