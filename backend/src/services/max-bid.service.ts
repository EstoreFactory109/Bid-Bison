import { userRepository } from '../repositories/user.repository.js';
import { maxBidRepository, type OverMaxRow } from '../repositories/max-bid.repository.js';
import { stockBidCapRepository } from '../repositories/stock-bid-cap.repository.js';
import { stockCapText } from '../utils/stock-rule.util.js';
import { advertisingService } from './advertising.service.js';
import { subscriptionPauseGate } from './subscription-pause-gate.service.js';
import type { ChangeSource } from './change-event.service.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { aboveMaxVerdict, capBid, hasAnyMax, MAX_BID_AD_TYPES, maxBidProblem, stepTowardsMax, type KeywordFacts, type MaxBidAdType, type MaxBids } from '../utils/max-bid.util.js';
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { campaignIdsOf } from '../repositories/placement.repository.js';
import { targetAcosOf } from './ai-check.service.js';
import { wasteMinClicks } from '../utils/ai-raise.util.js';
import { TARGETING_REPORT } from '../utils/targeting-report.util.js';
import { shiftYmdUtc, todayYmd } from '../utils/time.util.js';
import { chunk } from '../utils/number.util.js';
import { logger } from '../utils/logger.js';
import { outsideChangeService } from './outside-change.service.js';
import type { AccountLimits } from '../utils/outside-change.util.js';

/**
 * The account max bid (Keyword Report > Max bids): read, save, the list of bids above it,
 * and lowering them. Holding NEW bids under it is done where bids are sent (the Ads client
 * guard and the engine paths); this file is about the bids that are already too high.
 */

/** How many bids one Amazon call batch of lowering covers (updateKeywordBids chunks further). */
const LOWER_BATCH = 500;
/** Rows returned to the page; the counts always cover all of them. */
const LIST_LIMIT = 500;

export class MaxBidInputError extends Error {}

const AD_TYPE_NAME: Record<MaxBidAdType, string> = { SP: 'Sponsored Products', SB: 'Sponsored Brands', SD: 'Sponsored Display' };
const yes = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true';

/** The typed max bids, checked (Amazon's minimum) and rounded; blank = no limit for that ad type. */
function parseMaxBids(input: Partial<Record<MaxBidAdType, unknown>> & { lower_existing?: unknown; keep_winners?: unknown }, marketplaceId: string): MaxBids {
  const minBid = getBidLimits(marketplaceId).minBid;
  const value: MaxBids = { SP: null, SB: null, SD: null, lower_existing: yes(input.lower_existing), keep_winners: yes(input.keep_winners) };
  for (const t of MAX_BID_AD_TYPES) {
    const problem = maxBidProblem(input[t], minBid);
    if (problem) throw new MaxBidInputError(`The ${AD_TYPE_NAME[t]} max bid ${problem}.`);
    const raw = input[t];
    value[t] = raw === null || raw === undefined || raw === '' ? null : Math.round(Number(raw) * 10000) / 10000;
  }
  return value;
}

async function requireDb(userId: string): Promise<string> {
  const user = await userRepository.findById(Number(userId));
  if (!user?.db_name) throw new MaxBidInputError('No data is available for this account yet.');
  return user.db_name;
}

function counts(rows: OverMaxRow[]): Record<MaxBidAdType, number> {
  const out: Record<MaxBidAdType, number> = { SP: 0, SB: 0, SD: 0 };
  for (const r of rows) out[r.ad_type]++;
  return out;
}

export interface LowerResult {
  attempted: number;
  lowered: number;
  failed: number;
  /** Amazon's first refusal reason, if any. */
  reason: string | null;
}

/** Days of results a keyword above the max is judged on (winner or not). */
const WINNER_WINDOW_DAYS = 30;

/**
 * With `keep_winners`: which bids above the max to keep, and where the others go. Winners
 * (selling at or under the target ACoS of the AI strategy on their campaign, else Autopilot's)
 * keep their bid; unprofitable ones come down ABOVE_MAX_STEP_PCT towards the max; unclear ones
 * wait. Keywords with no target come down to the max as before. Fails safe: on a read error
 * every row is lowered to the max (the seller's cap wins).
 */
async function keepWinners(dbName: string, marketplaceId: string, rows: OverMaxRow[]): Promise<{ lower: OverMaxRow[]; winners: OverMaxRow[] }> {
  const pool = getTenantPool(dbName);
  try {
    const [masters] = await pool.query<RowDataPacket[]>(
      `SELECT m.description, r.campaign_list FROM rule_management r JOIN master_rule_data m ON m.id = r.master_rule_id
        WHERE m.marketplace_id = ? AND m.deleted_at IS NULL AND r.deleted_at IS NULL
          AND UPPER(COALESCE(m.rule_status, '')) = 'ACTIVE' AND m.rule_mode = 'AI_STRATEGY'`, [marketplaceId]);
    const targetOf = new Map<string, number>();
    for (const m of masters) {
      const t = targetAcosOf(m['description']);
      if (t == null) continue;
      for (const c of campaignIdsOf(m['campaign_list'])) targetOf.set(c, Math.min(targetOf.get(c) ?? t, t));
    }
    const [ap] = await pool.query<RowDataPacket[]>(
      'SELECT target_acos FROM autopilot_settings WHERE marketplace_id = ? LIMIT 1', [marketplaceId],
    ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
    const autopilotTarget = Number(ap[0]?.['target_acos']) > 0 ? Number(ap[0]?.['target_acos']) : null;

    const facts = new Map<string, KeywordFacts>();
    const since = shiftYmdUtc(todayYmd(), -WINNER_WINDOW_DAYS);
    let clicks = 0;
    let orders = 0;
    for (const t of MAX_BID_AD_TYPES) {
      const ids = rows.filter((r) => r.ad_type === t).map((r) => r.keyword_id);
      const rep = TARGETING_REPORT[t];
      for (const part of chunk(ids, 500)) {
        const [rs] = await pool.query<RowDataPacket[]>(
          `SELECT ${rep.id} AS id, SUM(clicks) AS clicks, SUM(${rep.orders}) AS orders, SUM(cost) AS spend, SUM(${rep.sales}) AS sales
             FROM ${rep.table} WHERE marketplace_id = ? AND report_date >= ? AND ${rep.id} IN (?) GROUP BY ${rep.id}`,
          [marketplaceId, since, part]);
        for (const r of rs) {
          const f = { clicks: Number(r['clicks']) || 0, orders: Number(r['orders']) || 0, spend: Number(r['spend']) || 0, sales: Number(r['sales']) || 0 };
          facts.set(String(r['id']), f);
          clicks += f.clicks;
          orders += f.orders;
        }
      }
    }
    // The waste threshold from these keywords' own conversion rate (the account's is not read here).
    const waste = wasteMinClicks(clicks > 0 ? orders / clicks : null);
    const decimals = getBidLimits(marketplaceId).decimals;
    const lower: OverMaxRow[] = [];
    const winners: OverMaxRow[] = [];
    for (const r of rows) {
      const target = (r.campaign_id ? targetOf.get(r.campaign_id) : undefined) ?? autopilotTarget;
      const v = aboveMaxVerdict(facts.get(r.keyword_id), target, waste);
      if (v === 'winner') winners.push(r);
      else if (v === 'unprofitable') lower.push(target ? { ...r, max_bid: stepTowardsMax(r.bid, r.max_bid, decimals) } : r);
    }
    return { lower, winners };
  } catch (err) {
    logger.warn(`max-bid: keep-winners check failed, every bid above the max is lowered mkt=${marketplaceId}: ${String(err)}`);
    return { lower: rows, winners: [] };
  }
}

async function lowerRows(userId: string, marketplaceId: string, rows: OverMaxRow[], source: ChangeSource, sourceName?: (keywordId: string) => string | null): Promise<LowerResult> {
  const decimals = getBidLimits(marketplaceId).decimals;
  const out: LowerResult = { attempted: rows.length, lowered: 0, failed: 0, reason: null };
  for (let i = 0; i < rows.length; i += LOWER_BATCH) {
    const batch = rows.slice(i, i + LOWER_BATCH);
    const res = await advertisingService.updateKeywordBids(userId, {
      marketplace_id: marketplaceId,
      updates: batch.map((r) => ({
        keyword_id: r.keyword_id,
        bid: capBid(r.bid, r.max_bid, decimals),
        campaign_type: r.campaign_type,
        ...(r.targeting_type ? { targeting_type: r.targeting_type } : {}),
        ...(r.ad_group_id ? { ad_group_id: r.ad_group_id } : {}),
      })),
    } as never, { source, sourceName }) as unknown as { affected_count?: number; failed_count?: number; actions?: Array<{ status?: string; error?: string | null }> };
    out.lowered += Number(res.affected_count ?? 0);
    out.failed += Number(res.failed_count ?? 0);
    out.reason ??= res.actions?.find((a) => a.status === 'failed')?.error ?? null;
  }
  return out;
}

export const maxBidService = {
  async status(userId: string, marketplaceId: string) {
    const dbName = await requireDb(userId);
    const limits = await maxBidRepository.get(dbName, marketplaceId);
    const rows = await maxBidRepository.overMax(dbName, marketplaceId, limits);
    // Winners kept above the max are flagged on the page (raises stay blocked by the max).
    const winners = limits.keep_winners && rows.length ? (await keepWinners(dbName, marketplaceId, rows)).winners : [];
    const all = await maxBidRepository.getLimits(dbName, marketplaceId).catch(() => null);
    const campaignsOver = all ? await maxBidRepository.campaignsOverLimits(dbName, marketplaceId, all, LIST_LIMIT).catch(() => []) : [];
    return {
      limits,
      // The placement (SP) and daily budget limits, and the campaigns above them now.
      other_limits: all ? { max_placement_pct: all.max_placement_pct, max_daily_budget: all.max_daily_budget } : null,
      campaigns_over: campaignsOver,
      // Changes made on Amazon outside Bid Bison in the last 7 days (History, "Outside Bid Bison").
      outside: await outsideChangeService.recentSummary(dbName, marketplaceId, 7).catch(() => null),
      currency: currencySymbolFor(marketplaceId),
      min_bid: getBidLimits(marketplaceId).minBid,
      over_total: rows.length,
      over_by_type: counts(rows),
      rows: rows.slice(0, LIST_LIMIT),
      winners_kept: winners.length,
      winner_ids: winners.slice(0, LIST_LIMIT).map((r) => r.keyword_id),
    };
  },

  /**
   * Saves the max bids. With `lower_existing`, the bids already above them are lowered now
   * (as the seller's own change in History) and again after every daily bid sync.
   */
  async save(userId: string, marketplaceId: string, input: Partial<Record<MaxBidAdType, unknown>> & {
    lower_existing?: unknown; keep_winners?: unknown; max_placement_pct?: unknown; max_daily_budget?: Partial<Record<MaxBidAdType, unknown>>;
  }) {
    const dbName = await requireDb(userId);
    const value = parseMaxBids(input, marketplaceId);
    // The placement and budget limits: only the ones sent are changed (older pages send none).
    const current = await maxBidRepository.getLimits(dbName, marketplaceId);
    const extra: Pick<AccountLimits, 'max_placement_pct' | 'max_daily_budget'> = { max_placement_pct: current.max_placement_pct, max_daily_budget: { ...current.max_daily_budget } };
    const blank = (v: unknown) => v === null || v === '';
    if (input.max_placement_pct !== undefined) {
      const v = input.max_placement_pct;
      if (!blank(v) && !(Number(v) >= 0 && Number(v) <= 900)) throw new MaxBidInputError('The placement limit must be between 0% and 900%.');
      extra.max_placement_pct = blank(v) ? null : Math.round(Number(v));
    }
    for (const t of MAX_BID_AD_TYPES) {
      const v = input.max_daily_budget?.[t];
      if (v === undefined) continue;
      if (!blank(v) && !(Number(v) >= 1)) throw new MaxBidInputError(`The ${AD_TYPE_NAME[t]} daily budget limit must be at least 1.`);
      extra.max_daily_budget[t] = blank(v) ? null : Math.round(Number(v) * 100) / 100;
    }
    await maxBidRepository.save(dbName, marketplaceId, value, Number(userId) || null);
    await maxBidRepository.saveExtraLimits(dbName, marketplaceId, extra, Number(userId) || null);

    let lowered: LowerResult | null = null;
    if (value.lower_existing && hasAnyMax(value)) {
      const all = await maxBidRepository.overMax(dbName, marketplaceId, value, 20000);
      const rows = value.keep_winners ? (await keepWinners(dbName, marketplaceId, all)).lower : all;
      if (rows.length) lowered = await lowerRows(userId, marketplaceId, rows, 'you');
    }
    // Budgets and placements above the new limits, brought down as the bids are.
    if (value.lower_existing) await outsideChangeService.enforceCampaignLimits(userId, dbName, marketplaceId);
    return { ...(await this.status(userId, marketplaceId)), lowered };
  },

  /**
   * The bids that WOULD be above these max bids, before they are saved (the settings dialog
   * shows them while the seller types, so the list is there before a cap is set; Basecamp,
   * That Mouse). Same list as `status` (live keywords and targets, enabled and paused, archived
   * campaigns left out, vCPM and Amazon-set SD bids left out). Nothing is saved or sent.
   */
  async preview(userId: string, marketplaceId: string, input: Partial<Record<MaxBidAdType, unknown>>) {
    const dbName = await requireDb(userId);
    const value = parseMaxBids(input, marketplaceId);
    const rows = hasAnyMax(value) ? await maxBidRepository.overMax(dbName, marketplaceId, value) : [];
    return {
      currency: currencySymbolFor(marketplaceId),
      over_total: rows.length,
      over_by_type: counts(rows),
      rows: rows.slice(0, LIST_LIMIT),
    };
  },

  /** "Lower them to the max" on the page: every bid above the max, as the seller's change. */
  async lowerNow(userId: string, marketplaceId: string): Promise<LowerResult> {
    const dbName = await requireDb(userId);
    const limits = await maxBidRepository.get(dbName, marketplaceId);
    if (!hasAnyMax(limits)) throw new MaxBidInputError('Set a max bid first.');
    const rows = await maxBidRepository.overMax(dbName, marketplaceId, limits, 20000);
    if (!rows.length) return { attempted: 0, lowered: 0, failed: 0, reason: null };
    return lowerRows(userId, marketplaceId, rows, 'you');
  },

  /**
   * A stock rule's max bid bands (stock_bid_caps per ad group, stock_bid_pct_caps per keyword):
   * every live SP bid above its cap is lowered to it, recorded in History as the stock rule's
   * change with the reason ("stock rule: 7 days of cover, max £0.13", plus ", 50% of the bid" for
   * a percent band). Called by the inventory guard after it writes the caps.
   */
  async enforceStockCaps(userId: string, dbName: string, marketplaceId: string): Promise<LowerResult> {
    const caps = await stockBidCapRepository.all(dbName, marketplaceId);
    const rows = await stockBidCapRepository.overCap(dbName, marketplaceId, caps);
    if (!rows.length) return { attempted: 0, lowered: 0, failed: 0, reason: null };
    const cur = currencySymbolFor(marketplaceId);
    const why = new Map(rows.map((r) => [r.keyword_id, stockCapText(r.cap.days_of_cover, r.cap.max_bid, cur, r.cap.bid_pct)]));
    return lowerRows(userId, marketplaceId, rows, 'stock_guard', (id) => why.get(id) ?? null);
  },

  /**
   * After the daily bid sync (which reads the live bids, including ones changed in the Amazon
   * console): lowers anything above the max, when the seller asked for that. Never throws;
   * skipped while the subscription is paused, like every job that changes Amazon.
   */
  async enforceAfterSync(userId: string, dbName: string, marketplaceId: string): Promise<void> {
    try {
      const limits = await maxBidRepository.get(dbName, marketplaceId);
      if (!limits.lower_existing || !hasAnyMax(limits)) return;
      if (await subscriptionPauseGate.shouldSkip(userId, 'max-bid')) return;
      const over = await maxBidRepository.overMax(dbName, marketplaceId, limits, 20000);
      const rows = limits.keep_winners && over.length ? (await keepWinners(dbName, marketplaceId, over)).lower : over;
      if (!rows.length) return;
      const r = await lowerRows(userId, marketplaceId, rows, 'max_bid');
      logger.info(`max-bid: lowered ${r.lowered}/${r.attempted} bids to the max userId=${userId} mkt=${marketplaceId}${r.failed ? ` failed=${r.failed} (${r.reason})` : ''}`);
    } catch (err) {
      logger.warn(`max-bid: enforce after sync failed userId=${userId} mkt=${marketplaceId}: ${String(err)}`);
    }
  },
};
