import { userRepository } from '../repositories/user.repository.js';
import { maxBidRepository, type OverMaxRow } from '../repositories/max-bid.repository.js';
import { stockBidCapRepository } from '../repositories/stock-bid-cap.repository.js';
import { stockCapText } from '../utils/stock-rule.util.js';
import { advertisingService } from './advertising.service.js';
import { subscriptionPauseGate } from './subscription-pause-gate.service.js';
import type { ChangeSource } from './change-event.service.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { capBid, hasAnyMax, MAX_BID_AD_TYPES, maxBidProblem, type MaxBidAdType, type MaxBids } from '../utils/max-bid.util.js';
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
    };
  },

  /**
   * Saves the max bids. With `lower_existing`, the bids already above them are lowered now
   * (as the seller's own change in History) and again after every daily bid sync.
   */
  async save(userId: string, marketplaceId: string, input: Partial<Record<MaxBidAdType, unknown>> & {
    lower_existing?: unknown; max_placement_pct?: unknown; max_daily_budget?: Partial<Record<MaxBidAdType, unknown>>;
  }) {
    const dbName = await requireDb(userId);
    const minBid = getBidLimits(marketplaceId).minBid;
    const value: MaxBids = { SP: null, SB: null, SD: null, lower_existing: input.lower_existing === true || input.lower_existing === 1 || input.lower_existing === '1' || input.lower_existing === 'true' };
    const names: Record<MaxBidAdType, string> = { SP: 'Sponsored Products', SB: 'Sponsored Brands', SD: 'Sponsored Display' };
    for (const t of MAX_BID_AD_TYPES) {
      const problem = maxBidProblem(input[t], minBid);
      if (problem) throw new MaxBidInputError(`The ${names[t]} max bid ${problem}.`);
      const raw = input[t];
      value[t] = raw === null || raw === undefined || raw === '' ? null : Math.round(Number(raw) * 10000) / 10000;
    }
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
      if (!blank(v) && !(Number(v) >= 1)) throw new MaxBidInputError(`The ${names[t]} daily budget limit must be at least 1.`);
      extra.max_daily_budget[t] = blank(v) ? null : Math.round(Number(v) * 100) / 100;
    }
    await maxBidRepository.save(dbName, marketplaceId, value, Number(userId) || null);
    await maxBidRepository.saveExtraLimits(dbName, marketplaceId, extra, Number(userId) || null);

    let lowered: LowerResult | null = null;
    if (value.lower_existing && hasAnyMax(value)) {
      const rows = await maxBidRepository.overMax(dbName, marketplaceId, value, 20000);
      if (rows.length) lowered = await lowerRows(userId, marketplaceId, rows, 'you');
    }
    // Budgets and placements above the new limits, brought down as the bids are.
    if (value.lower_existing) await outsideChangeService.enforceCampaignLimits(userId, dbName, marketplaceId);
    return { ...(await this.status(userId, marketplaceId)), lowered };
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
      const rows = await maxBidRepository.overMax(dbName, marketplaceId, limits, 20000);
      if (!rows.length) return;
      const r = await lowerRows(userId, marketplaceId, rows, 'max_bid');
      logger.info(`max-bid: lowered ${r.lowered}/${r.attempted} bids to the max userId=${userId} mkt=${marketplaceId}${r.failed ? ` failed=${r.failed} (${r.reason})` : ''}`);
    } catch (err) {
      logger.warn(`max-bid: enforce after sync failed userId=${userId} mkt=${marketplaceId}: ${String(err)}`);
    }
  },
};
