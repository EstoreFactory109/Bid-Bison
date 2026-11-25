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
  const listed: Row[] = kwRows.map((r) => ({
    id: String(r['keyword_id']), campaignId: String(r['campaign_id']), adGroupId: r['ad_group_id'] ? String(r['ad_group_id']) : null,
    bid: Number(r['keyword_bid']) || 0, targetingType: r['targeting_type'] ? String(r['targeting_type']) : null,
    label: String(r['label'] ?? ''), match: r['match_type'] ? String(r['match_type']) : null,
    campaignName: r['campaign_name'] ? String(r['campaign_name']) : null,
    createdAt: Number(r['created_at']) || null,
  }));
  const rows: Row[] = [...listed, ...await quietKeywords(pool, job.marketplaceId, listed, today)]
    .filter((r) => !check.locked.has(r.id) && !check.touched.has(r.id)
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
  // Ad groups switched off on Amazon (the synced list) show nothing whatever the bid.
  const [agRows] = await pool.query<RowDataPacket[]>(
    `SELECT ad_group_id FROM advertising_campaign_ad_groups
      WHERE marketplace_id = ? AND campaign_id IN (?) AND UPPER(COALESCE(ad_group_state, 'ENABLED')) <> 'ENABLED'`,
    [job.marketplaceId, campaignIds],
  ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
  const offGroups = new Set(agRows.map((r) => String(r['ad_group_id'])));
  const candidates = rows.filter((r) => (impressions.get(r.id) ?? 0) < LOW_IMPRESSION_MAX && !(r.adGroupId && offGroups.has(r.adGroupId)));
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
      `SELECT entity_id, COUNT(*) AS n, MAX(created_at) AS last_at FROM change_events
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
  // One raise per impressions window: the window still holds the days before the last raise, so
  // without a gap the 3 raises stacked within a week (+73%) before any settled data (review, Nov 2026).
  const lastRaise = new Map(priorRows.map((r) => [String(r['entity_id']), Number(r['last_at']) || 0]));
  const human = new Set(humanRows.map((r) => String(r['entity_id'])));
  const maxOf = await maxBidResolver(job.dbName, job.marketplaceId);
  const { decimals } = getBidLimits(job.marketplaceId);
  const cur = currencySymbolFor(job.marketplaceId);

  const planned: Array<{ row: Row; masterId: number; bid: number; text: string; ceiling: number | null }> = [];
  let noTraffic = 0;
  for (const r of candidates) {
    if (human.has(r.id)) continue;
    if (since - (lastRaise.get(r.id) ?? 0) < LOW_IMPRESSION_WINDOW_DAYS * 86_400) continue;
    // Another AI change on it is still being measured (e.g. a cut at the last check): leave it.
    if (check.prior.get(r.id)?.verdict === 'measuring') continue;
    const masterId = owner.get(r.campaignId)!;
    const caps = [ceilings.get(masterId) ?? null, maxOf('SP', r.campaignId, r.adGroupId, r.id)]
      .filter((v): v is number => v != null && v > 0);
    const ceiling = caps.length ? Math.min(...caps) : null;
    const d = lowImpressionDecision({
      impressions: impressions.get(r.id) ?? 0,
      liveDays: r.createdAt ? (since - r.createdAt) / 86_400 : null,
      budgetLimited: isBudgetLimited(budgetDays.get(r.campaignId) ?? []),
      bid: r.bid, ceiling, priorRaises: prior.get(r.id) ?? 0, decimals,
    });
    if (d.action === 'no_traffic') {
      noTraffic++;
      check.note(check.scopeFor(masterId, 'SP', null, end), r.id, 'watching',
        `No traffic: ${LOW_IMPRESSION_MAX_RAISES} raises and still under ${LOW_IMPRESSION_MAX} impressions in ${LOW_IMPRESSION_WINDOW_DAYS} days, so the AI leaves it`,
        { label: r.label, matchType: r.match, campaignId: r.campaignId, campaignName: r.campaignName, oldBid: r.bid });
      continue;
    }
    if (d.action !== 'raise') continue;
    planned.push({ row: r, masterId, bid: d.bid, text: '', ceiling });
  }
  // At most MAX_RAISES_PER_CHECK a check, the keywords closest to getting traffic first (most
  // impressions), so a big account is not raised all at once (account 192 preview: 1,325).
  planned.sort((a, b) => (impressions.get(b.row.id) ?? 0) - (impressions.get(a.row.id) ?? 0) || a.row.id.localeCompare(b.row.id));
  const deferred = Math.max(0, planned.length - MAX_RAISES_PER_CHECK);
  planned.splice(MAX_RAISES_PER_CHECK);
  // Then the top of Amazon's suggested range: the raise never goes above it either.
  const tops = await suggestedTops(job, planned.map((p) => p.row));
  for (let i = planned.length - 1; i >= 0; i--) {
    const p = planned[i]!;
    const d = lowImpressionDecision({
      impressions: impressions.get(p.row.id) ?? 0, liveDays: LOW_IMPRESSION_WINDOW_DAYS, budgetLimited: false,
      bid: p.row.bid, ceiling: [p.ceiling, tops.get(p.row.id) ?? null].filter((v): v is number => v != null && v > 0).reduce((m, v) => Math.min(m, v), Infinity),
      priorRaises: prior.get(p.row.id) ?? 0, decimals,
    });
    if (d.action !== 'raise') { planned.splice(i, 1); continue; }
    p.bid = d.bid;
    p.text = lowImpressionText(cur, p.row.bid, d.bid, impressions.get(p.row.id) ?? 0, (prior.get(p.row.id) ?? 0) + 1);
  }
  logger.info(`low-impression: ${planned.length} raises${deferred ? ` (${deferred} more wait for later checks)` : ''}, ${noTraffic} marked no traffic, ${tops.size} with Amazon's suggested bid (window ${start}..${end}, live=${job.live}) userId=${job.userId} marketplace=${job.marketplaceId}`);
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

/** At most this many low-impression raises a check. */
export const MAX_RAISES_PER_CHECK = 100;

/** At most this many ad groups are asked for Amazon's suggested bids per check. */
const MAX_SUGGESTION_AD_GROUPS = 40;

/**
 * The top of Amazon's suggested bid range per keyword (ad expert, Nov 2026: raise up to the
 * strategy ceiling or the top of Amazon's suggested bid, whichever is lower). Keywords only
 * (product targets have no keyword suggestion); at most MAX_SUGGESTION_AD_GROUPS ad groups a
 * check. A refused or failed read leaves the keyword without one (the other caps still hold).
 */
async function suggestedTops(job: LowImpressionJob, rows: Row[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const byGroup = new Map<string, Row[]>();
  for (const r of rows) {
    if (!r.adGroupId || !r.match || !/^(EXACT|PHRASE|BROAD)$/i.test(r.match) || !r.label) continue;
    const k = `${r.campaignId}|${r.adGroupId}`;
    byGroup.set(k, [...(byGroup.get(k) ?? []), r]);
  }
  if (!byGroup.size) return out;
  const { AmazonAdvertisingClient } = await import('../lib/amazon-advertising.client.js');
  const client = new AmazonAdvertisingClient(job.dbName, job.marketplaceId);
  for (const [k, list] of [...byGroup].slice(0, MAX_SUGGESTION_AD_GROUPS)) {
    const [campaignId, adGroupId] = k.split('|') as [string, string];
    try {
      const tops = await client.getExistingKeywordBidTops(campaignId, adGroupId, list.map((r) => ({ keyword: r.label, matchType: r.match! })));
      for (const r of list) {
        const top = tops.get(`${r.match!.toUpperCase()}|${r.label.toLowerCase()}`);
        if (top) out.set(r.id, top);
      }
    } catch (err) {
      logger.info(`low-impression: no suggested bids for adGroup=${adGroupId}: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`);
    }
  }
  return out;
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

/**
 * Enabled SP keywords that all_targeting_list does not hold. That list is built from the
 * targeting report and drops rows over 30 days old, so a keyword with no impressions for a
 * month (the very keyword this raise is for) was never seen (review, Nov 2026). They come from
 * the complete keyword mirror (advertising_keyword_targeting, bid-sync), in campaigns that have
 * an enabled listed keyword. The mirror is replaced on every sync, so its created_at is not the
 * keyword's age: the age is the earliest of an add in History or a report row in the last 90
 * days. A keyword with neither cannot be shown to be 14+ days old and is left out.
 */
async function quietKeywords(pool: ReturnType<typeof getTenantPool>, marketplaceId: string, listed: Row[], today: string): Promise<Row[]> {
  const known = new Set(listed.map((r) => r.id));
  const campaigns = new Map(listed.map((r) => [r.campaignId, r.campaignName]));
  if (!campaigns.size) return [];
  try {
    const [mirror] = await pool.query<RowDataPacket[]>(
      `SELECT keyword_id, campaign_id, ad_group_id, bid, keyword_text, match_type FROM advertising_keyword_targeting
        WHERE marketplace_id = ? AND advertising_type = 'SPONSORED_PRODUCTS' AND campaign_id IN (?)
          AND UPPER(COALESCE(state, '')) = 'ENABLED' AND bid > 0 AND keyword_id IS NOT NULL AND keyword_id <> ''`,
      [marketplaceId, [...campaigns.keys()]]);
    const extra = mirror.filter((r) => !known.has(String(r['keyword_id'])));
    if (!extra.length) return [];
    const ids = extra.map((r) => String(r['keyword_id']));
    const firstSeen = new Map<string, number>();
    const seen = (id: string, at: number): void => {
      if (at > 0 && (!firstSeen.has(id) || at < firstSeen.get(id)!)) firstSeen.set(id, at);
    };
    for (const part of chunk(ids, 1000)) {
      const [added] = await pool.query<RowDataPacket[]>(
        `SELECT entity_id AS id, MIN(created_at) AS at FROM change_events WHERE entity_type = 'keyword' AND entity_id IN (?) AND marketplace_id = ? GROUP BY entity_id`,
        [part, marketplaceId]);
      for (const r of added) seen(String(r['id']), Number(r['at']) || 0);
      const [reported] = await pool.query<RowDataPacket[]>(
        `SELECT keyword_id AS id, UNIX_TIMESTAMP(MIN(report_date)) AS at FROM sp_targeting_report
          WHERE marketplace_id = ? AND report_date >= ? AND keyword_id IN (?) GROUP BY keyword_id`,
        [marketplaceId, shiftYmdUtc(today, -90), part]);
      for (const r of reported) seen(String(r['id']), Number(r['at']) || 0);
    }
    return extra.filter((r) => firstSeen.has(String(r['keyword_id']))).map((r) => ({
      id: String(r['keyword_id']), campaignId: String(r['campaign_id']), adGroupId: r['ad_group_id'] ? String(r['ad_group_id']) : null,
      bid: Number(r['bid']) || 0, targetingType: null,
      label: String(r['keyword_text'] ?? ''), match: r['match_type'] ? String(r['match_type']) : null,
      campaignName: campaigns.get(String(r['campaign_id'])) ?? null,
      createdAt: firstSeen.get(String(r['keyword_id'])) ?? null,
    }));
  } catch (err) {
    // Without them the raise still covers every listed keyword, as before.
    logger.warn(`low-impression: keyword mirror unreadable marketplace=${marketplaceId}: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}
