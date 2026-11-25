import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { getBidLimits, minBidFromRefusal } from '../utils/bid-limits.util.js';
import { capBid, hasAnyMax, MAX_BID_AD_TYPES, maxBidAdType, NO_MAX_BIDS, type MaxBidAdType, type MaxBids } from '../utils/max-bid.util.js';
import { logger } from '../utils/logger.js';
import { sdBidControlRepository } from './sd-bid-control.repository.js';
import { stockBidCapRepository, stockCapFor, type StockCaps } from './stock-bid-cap.repository.js';
import type { AccountLimits } from '../utils/outside-change.util.js';

/**
 * The seller's max bid per ad type (`account_max_bids`), and the guard every bid passes on
 * its way to Amazon (`capBidsForAmazon`, called inside AmazonAdvertisingClient).
 *
 * Reads are cached for a minute per tenant and marketplace: the guard runs on every bid
 * batch the rule engine and day-parting send. Saving drops the cache in this process.
 */

const CACHE_MS = 60_000;
const VCPM_CACHE_MS = 10 * 60_000;
const ensured = new Set<string>();
const cache = new Map<string, { at: number; value: MaxBids }>();
const vcpmCache = new Map<string, { at: number; ids: Set<string> }>();
const key = (dbName: string, marketplaceId: string): string => `${dbName}|${marketplaceId}`;

async function ensureTable(dbName: string): Promise<void> {
  if (ensured.has(dbName)) return;
  // Imported lazily: the migration service pulls in every table definition.
  const { maxBidSchemaService } = await import('../services/user-db-migration.service.js');
  await maxBidSchemaService.ensureForTenant(dbName);
  ensured.add(dbName);
}

export interface OverMaxRow {
  keyword_id: string;
  keyword: string | null;
  match_type: string | null;
  targeting_type: string | null;
  ad_type: MaxBidAdType;
  campaign_type: string;
  campaign_id: string | null;
  campaign_name: string | null;
  ad_group_id: string | null;
  ad_group_name: string | null;
  state: string | null;
  bid: number;
  max_bid: number;
}

export const maxBidRepository = {
  async get(dbName: string, marketplaceId: string): Promise<MaxBids> {
    const hit = cache.get(key(dbName, marketplaceId));
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    await ensureTable(dbName);
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT ad_type, max_bid, lower_existing, keep_winners FROM account_max_bids WHERE marketplace_id = ?`,
      [marketplaceId],
    );
    const value: MaxBids = { ...NO_MAX_BIDS };
    for (const r of rows) {
      const t = maxBidAdType(String(r['ad_type'] ?? ''));
      if (!t) continue;
      const n = r['max_bid'] == null ? null : Number(r['max_bid']);
      // FLOAT columns read back as 0.25000000372; keep the cents the seller typed.
      value[t] = n != null && n > 0 ? Math.round(n * 10000) / 10000 : null;
      if (Number(r['lower_existing'] ?? 0) === 1) value.lower_existing = true;
      if (Number(r['keep_winners'] ?? 0) === 1) value.keep_winners = true;
    }
    cache.set(key(dbName, marketplaceId), { at: Date.now(), value });
    return value;
  },

  async save(dbName: string, marketplaceId: string, value: MaxBids, userId: number | null): Promise<void> {
    await ensureTable(dbName);
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    for (const t of MAX_BID_AD_TYPES) {
      await pool.query(
        `INSERT INTO account_max_bids (marketplace_id, ad_type, max_bid, lower_existing, keep_winners, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE max_bid = VALUES(max_bid), lower_existing = VALUES(lower_existing),
                                 keep_winners = VALUES(keep_winners),
                                 updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
        [marketplaceId, t, value[t], value.lower_existing ? 1 : 0, value.keep_winners ? 1 : 0, userId, now],
      );
    }
    cache.delete(key(dbName, marketplaceId));
  },

  /**
   * SB / SD campaigns a CPC max must not touch: billed per thousand impressions (a 15p vCPM
   * bid is not a bid), or not yet known to be CPC. The cost type is Amazon's own, saved by
   * campaign-sync on all_campaign_list (the campaign reports never carry it). Until a
   * campaign's first sync says CPC its bids are left alone, never cut by mistake.
   */
  async vcpmCampaignIds(dbName: string, marketplaceId: string): Promise<Set<string>> {
    const hit = vcpmCache.get(key(dbName, marketplaceId));
    if (hit && Date.now() - hit.at < VCPM_CACHE_MS) return hit.ids;
    await ensureTable(dbName);
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT DISTINCT campaign_id FROM all_campaign_list
        WHERE marketplace_id = ? AND ad_type IN ('SPONSORED_BRANDS', 'SPONSORED_DISPLAY')
          AND LOWER(COALESCE(cost_type, '')) <> 'cpc'`,
      [marketplaceId],
    );
    const ids = new Set<string>();
    for (const r of rows as RowDataPacket[]) if (r['campaign_id']) ids.add(String(r['campaign_id']));
    vcpmCache.set(key(dbName, marketplaceId), { at: Date.now(), ids });
    return ids;
  },

  /** Every live keyword/target whose bid is above the max for its ad type (vCPM and Amazon-set SD bids left out). */
  async overMax(dbName: string, marketplaceId: string, max: MaxBids, limit = 5000): Promise<OverMaxRow[]> {
    const types = MAX_BID_AD_TYPES.filter((t) => max[t] != null);
    if (!types.length) return [];
    const longName: Record<MaxBidAdType, string> = { SP: 'SPONSORED_PRODUCTS', SB: 'SPONSORED_BRANDS', SD: 'SPONSORED_DISPLAY' };
    const conds = types.map(() => '(campaign_type = ? AND keyword_bid > ?)').join(' OR ');
    const params = types.flatMap((t) => [longName[t], Number(max[t]) + 0.000001]);
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT keyword_id, COALESCE(keyword, targeting) AS keyword, match_type, targeting_type, campaign_type,
              campaign_id, campaign_name, ad_group_id, ad_group_name, ad_keyword_status, keyword_bid
         FROM all_targeting_list
        WHERE marketplace_id = ? AND (${conds})
          AND keyword_id IS NOT NULL AND keyword_id <> ''
          AND UPPER(COALESCE(ad_keyword_status, '')) NOT IN ('ARCHIVED', 'DELETED')
          AND UPPER(COALESCE(campaign_status, '')) NOT IN ('ARCHIVED', 'DELETED')
        ORDER BY keyword_bid DESC
        LIMIT ${Math.max(1, Math.min(20000, Math.floor(limit)))}`,
      [marketplaceId, ...params],
    );
    // null = cost types unreadable: SB/SD rows are left out rather than risk listing vCPM bids.
    const vcpm = types.some((t) => t !== 'SP') ? await this.vcpmCampaignIds(dbName, marketplaceId).catch(() => null) : new Set<string>();
    // SD ad groups whose bids Amazon sets (cost control rule): Amazon refuses any change, so
    // their stored bids are never listed or lowered. Fails open (none flagged).
    const amazonSet = types.includes('SD') ? await sdBidControlRepository.controlledAdGroups(dbName, marketplaceId) : new Map<string, number | null>();
    const out: OverMaxRow[] = [];
    for (const r of rows) {
      const t = maxBidAdType(String(r['campaign_type'] ?? ''));
      if (!t || max[t] == null) continue;
      if (t !== 'SP' && (!vcpm || vcpm.has(String(r['campaign_id'] ?? '')))) continue;
      if (t === 'SD' && amazonSet.has(String(r['ad_group_id'] ?? ''))) continue;
      out.push({
        keyword_id: String(r['keyword_id']),
        keyword: r['keyword'] == null ? null : String(r['keyword']),
        match_type: r['match_type'] == null ? null : String(r['match_type']),
        targeting_type: r['targeting_type'] == null ? null : String(r['targeting_type']),
        ad_type: t,
        campaign_type: String(r['campaign_type']),
        campaign_id: r['campaign_id'] == null ? null : String(r['campaign_id']),
        campaign_name: r['campaign_name'] == null ? null : String(r['campaign_name']),
        ad_group_id: r['ad_group_id'] == null ? null : String(r['ad_group_id']),
        ad_group_name: r['ad_group_name'] == null ? null : String(r['ad_group_name']),
        state: r['ad_keyword_status'] == null ? null : String(r['ad_keyword_status']).toUpperCase(),
        bid: Math.round(Number(r['keyword_bid']) * 10000) / 10000,
        max_bid: Number(max[t]),
      });
    }
    return out;
  },

  /**
   * Every account limit: the max bids (as `get`) plus the max placement increase (SP) and max
   * daily budget per ad type, stored on the same rows. Not cached: read once per sync or page.
   */
  async getLimits(dbName: string, marketplaceId: string): Promise<AccountLimits> {
    const bids = await this.get(dbName, marketplaceId);
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT ad_type, max_placement_pct, max_daily_budget FROM account_max_bids WHERE marketplace_id = ?`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const limits: AccountLimits = {
      max_bid: { SP: bids.SP, SB: bids.SB, SD: bids.SD },
      max_placement_pct: null,
      max_daily_budget: { SP: null, SB: null, SD: null },
      lower_existing: bids.lower_existing,
    };
    const tidy = (v: unknown) => (v == null || !(Number(v) >= 0) ? null : Math.round(Number(v) * 100) / 100);
    for (const r of rows as RowDataPacket[]) {
      const t = maxBidAdType(String(r['ad_type'] ?? ''));
      if (!t) continue;
      if (t === 'SP') limits.max_placement_pct = tidy(r['max_placement_pct']);
      const b = tidy(r['max_daily_budget']);
      limits.max_daily_budget[t] = b != null && b > 0 ? b : null;
    }
    return limits;
  },

  /** Saves the placement and budget limits (the max bids and the switch are saved by `save`). */
  async saveExtraLimits(dbName: string, marketplaceId: string, l: Pick<AccountLimits, 'max_placement_pct' | 'max_daily_budget'>, userId: number | null): Promise<void> {
    await ensureTable(dbName);
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    for (const t of MAX_BID_AD_TYPES) {
      await pool.query(
        `INSERT INTO account_max_bids (marketplace_id, ad_type, max_placement_pct, max_daily_budget, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE max_placement_pct = VALUES(max_placement_pct), max_daily_budget = VALUES(max_daily_budget),
                                 updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
        [marketplaceId, t, t === 'SP' ? l.max_placement_pct : null, l.max_daily_budget[t], userId, now],
      );
    }
    cache.delete(key(dbName, marketplaceId));
  },

  /**
   * Campaigns whose placement increase (SP, as last read from Amazon) or daily budget is above
   * the account limits. Placements count only once a sync has read them.
   */
  async campaignsOverLimits(dbName: string, marketplaceId: string, l: AccountLimits, limit = 500): Promise<Array<{
    campaign_id: string; campaign_name: string | null; ad_type: MaxBidAdType; field: 'budget' | 'placement_top' | 'placement_rest' | 'placement_product'; value: number; limit: number;
  }>> {
    const anyBudget = MAX_BID_AD_TYPES.some((t) => l.max_daily_budget[t] != null);
    if (l.max_placement_pct == null && !anyBudget) return [];
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name, ad_type, budget_amount, top_of_search_placement, rest_of_search_placement,
              product_pages_placement, placements_synced_at
         FROM all_campaign_list
        WHERE marketplace_id = ? AND UPPER(COALESCE(state, '')) NOT IN ('ARCHIVED', 'DELETED')`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const out: Array<{ campaign_id: string; campaign_name: string | null; ad_type: MaxBidAdType; field: 'budget' | 'placement_top' | 'placement_rest' | 'placement_product'; value: number; limit: number }> = [];
    for (const r of rows as RowDataPacket[]) {
      const t = maxBidAdType(String(r['ad_type'] ?? '')) ?? 'SP';
      const base = { campaign_id: String(r['campaign_id']), campaign_name: r['campaign_name'] == null ? null : String(r['campaign_name']), ad_type: t };
      const cap = l.max_daily_budget[t];
      const budget = r['budget_amount'] == null ? null : Number(r['budget_amount']);
      if (cap != null && budget != null && budget > cap + 0.005) out.push({ ...base, field: 'budget', value: budget, limit: cap });
      if (t === 'SP' && l.max_placement_pct != null && r['placements_synced_at'] != null) {
        for (const [field, col] of [['placement_top', 'top_of_search_placement'], ['placement_rest', 'rest_of_search_placement'], ['placement_product', 'product_pages_placement']] as const) {
          const v = Number(r[col] ?? 0);
          if (v > l.max_placement_pct + 0.5) out.push({ ...base, field, value: v, limit: l.max_placement_pct });
        }
      }
      if (out.length >= limit) break;
    }
    return out;
  },

  /** The campaign of each keyword/target id, for the vCPM check on SB/SD bids. */
  async campaignOf(dbName: string, marketplaceId: string, ids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const uniq = [...new Set(ids.filter(Boolean))];
    if (!uniq.length) return out;
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT keyword_id, campaign_id FROM all_targeting_list WHERE marketplace_id = ? AND keyword_id IN (?)`,
      [marketplaceId, uniq],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    for (const r of rows as RowDataPacket[]) if (r['campaign_id']) out.set(String(r['keyword_id']), String(r['campaign_id']));
    return out;
  },
};

/**
 * The max that applies to one bid: by ad type, and none for an SB/SD campaign billed per
 * thousand impressions. For callers that compute bids and record them (rules, day-parting,
 * manual edits), so what they record is what was sent. Fails open (no max) on a lookup error.
 */
/**
 * "Keep winners" (account_max_bids.keep_winners): a bid that is ALREADY above the account max
 * may stay there or come down (the daily step of 10% towards the max), never go up. So for those
 * keywords the account cap is the higher of the max and the bid they have now
 * (all_targeting_list). Without this, both caps below clamped them straight to the max: the
 * 10% step never happened and a kept winner was cut the first time anything sent its bid
 * (review, Nov 2026). Empty when keep_winners is off or nothing is above; fails open to empty
 * (the plain max, the safe side).
 */
async function keptAboveMax(dbName: string, marketplaceId: string, m: MaxBids): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!m.keep_winners) return out;
  const maxes = MAX_BID_AD_TYPES.map((t) => m[t]).filter((v): v is number => v != null && v > 0);
  if (!maxes.length) return out;
  try {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT keyword_id, keyword_bid, campaign_type FROM all_targeting_list
        WHERE marketplace_id = ? AND keyword_bid > ? AND keyword_id IS NOT NULL AND keyword_id <> ''`,
      [marketplaceId, Math.min(...maxes)],
    );
    for (const r of rows) {
      const t = maxBidAdType(r['campaign_type'] as string | null);
      const bid = Number(r['keyword_bid']);
      const max = t ? m[t] : null;
      if (max != null && bid > max) out.set(String(r['keyword_id']), bid);
    }
  } catch (err) {
    logger.warn(`max-bid: kept bids above the max unreadable db=${dbName} mkt=${marketplaceId}: ${String(err)}`);
  }
  return out;
}

/** The account cap for one keyword: the max, or its kept bid above it (keptAboveMax). */
const accountCapFor = (max: number | null, kept: Map<string, number>, keywordId?: string | null): number | null =>
  max == null ? null : Math.max(max, (keywordId ? kept.get(String(keywordId)) : undefined) ?? max);

export async function maxBidResolver(
  dbName: string, marketplaceId: string,
): Promise<(adType: string | null | undefined, campaignId?: string | null, adGroupId?: string | null, keywordId?: string | null) => number | null> {
  // A stock rule's band cap: the SP ad group's (amount bands, stock_bid_caps) and the keyword's
  // own (percent bands, stock_bid_pct_caps, only when the caller passes the keyword id; the Ads
  // client holds it at send otherwise). The lowest of them and the account max wins.
  const stock = await stockBidCapRepository.allOrNone(dbName, marketplaceId);
  const withStock = (t: MaxBidAdType | null, max: number | null, adGroupId?: string | null, keywordId?: string | null): number | null => {
    const s = t === 'SP' ? stockCapFor(stock, adGroupId, keywordId) : null;
    return s == null ? max : max == null ? s : Math.min(s, max);
  };
  try {
    const m = await maxBidRepository.get(dbName, marketplaceId);
    if (!hasAnyMax(m)) return (adType, _c, adGroupId, keywordId) => withStock(maxBidAdType(adType), null, adGroupId, keywordId);
    const vcpm = m.SB != null || m.SD != null ? await maxBidRepository.vcpmCampaignIds(dbName, marketplaceId) : new Set<string>();
    const kept = await keptAboveMax(dbName, marketplaceId, m);
    return (adType, campaignId, adGroupId, keywordId) => {
      const t = maxBidAdType(adType);
      if (!t) return null;
      if (t !== 'SP' && campaignId && vcpm.has(String(campaignId))) return null;
      return withStock(t, accountCapFor(m[t], kept, keywordId), adGroupId, keywordId);
    };
  } catch (err) {
    logger.warn(`max-bid: lookup failed db=${dbName} mkt=${marketplaceId}: ${String(err)}`);
    return (adType, _c, adGroupId, keywordId) => withStock(maxBidAdType(adType), null, adGroupId, keywordId);
  }
}

/** How far back Amazon's minimum-bid refusals are read. */
export const LEARNED_MIN_BID_DAYS = 90;

/**
 * The minimum Amazon has told us per ad type for this account and marketplace, from the
 * refusals it gave (`adv_applied_rule_logs`, "[minBid: 0.15, ...]"), highest seen wins: a
 * floor at or above Amazon's minimum is always accepted. Empty when there is none, and on a
 * lookup error (fails open to the currency floor; logged).
 */
export async function learnedMinBids(dbName: string, marketplaceId: string): Promise<Partial<Record<MaxBidAdType, number>>> {
  const out: Partial<Record<MaxBidAdType, number>> = {};
  try {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT advertising_type, remark FROM adv_applied_rule_logs
        WHERE marketplace_id = ? AND status = 'failed' AND remark LIKE '%minBid:%'
          AND date >= DATE_SUB(UTC_DATE(), INTERVAL ? DAY)
        GROUP BY advertising_type, remark`,
      [marketplaceId, LEARNED_MIN_BID_DAYS],
    );
    for (const r of rows) {
      const t = maxBidAdType(r['advertising_type'] as string | null);
      const v = minBidFromRefusal(r['remark'] as string | null);
      if (t && v != null && v > (out[t] ?? 0)) out[t] = v;
    }
  } catch (err) {
    logger.warn(`max-bid: learned minimum lookup failed db=${dbName} mkt=${marketplaceId}: ${String(err)}`);
  }
  return out;
}

/** Test hook: forget cached limits. */
export function clearMaxBidCache(): void {
  cache.clear();
  vcpmCache.clear();
}

/**
 * The last line of the max bid: every bid the Ads client sends passes through here, so no
 * path (rules, strategies, Autopilot, day-parting, undo, B Mate, new keywords) can send a bid
 * above the seller's max. Callers that record what they sent cap first (`capBid`), so this
 * normally changes nothing; when it does, it logs, because a caller missed it.
 *
 * Fails OPEN on a lookup error (logged): a database blip must not stop every bid change.
 * The daily sweep (maxBidService.enforceAfterSync) catches anything that slips through.
 */
export async function capBidsForAmazon<T>(
  dbName: string,
  marketplaceId: string,
  adType: MaxBidAdType,
  items: T[],
  opts: {
    bidOf: (item: T) => number | null | undefined;
    withBid: (item: T, bid: number) => T;
    idOf?: (item: T) => string | null | undefined;
    campaignOf?: (item: T) => string | null | undefined;
  },
): Promise<T[]> {
  if (!items.length) return items;
  let max: number | null;
  let kept = new Map<string, number>();
  try {
    const m = await maxBidRepository.get(dbName, marketplaceId);
    max = m[adType];
    kept = await keptAboveMax(dbName, marketplaceId, m);
  } catch (err) {
    logger.warn(`max-bid: lookup failed db=${dbName} mkt=${marketplaceId}, bids sent unchecked: ${String(err)}`);
    max = null;
  }
  // A stock rule's band caps: per SP ad group (amount bands) and per keyword (percent bands).
  // Fails open (none).
  const stock: StockCaps = adType === 'SP'
    ? await stockBidCapRepository.allOrNone(dbName, marketplaceId)
    : { byGroup: new Map(), byKeyword: new Map() };
  const stockSize = stock.byGroup.size + stock.byKeyword.size;
  if (max == null && !stockSize) return items;
  const lowestStock = stockSize ? Math.min(...[...stock.byGroup.values(), ...stock.byKeyword.values()].map((c) => c.max_bid)) : null;
  const over = items.filter((i) => {
    const b = opts.bidOf(i);
    if (b == null) return false;
    return (max != null && Number(b) > max + 1e-9) || (lowestStock != null && Number(b) > lowestStock + 1e-9);
  });
  if (!over.length) return items;

  let skip = (_i: T): boolean => false;
  if (adType !== 'SP' && max != null) {
    try {
      const vcpm = await maxBidRepository.vcpmCampaignIds(dbName, marketplaceId);
      if (vcpm.size) {
        const missing = over.filter((i) => !opts.campaignOf?.(i)).map((i) => String(opts.idOf?.(i) ?? '')).filter(Boolean);
        const looked = await maxBidRepository.campaignOf(dbName, marketplaceId, missing);
        skip = (i) => {
          const c = opts.campaignOf?.(i) ?? looked.get(String(opts.idOf?.(i) ?? ''));
          return c != null && vcpm.has(String(c));
        };
      }
    } catch {
      // Cost type unknown: leave SB/SD bids alone rather than cut a vCPM bid.
      skip = () => true;
    }
  }

  // The ad group of each SP bid, for the stock cap: from the item, else the synced list.
  const field = (i: T, ...names: string[]): string | null => {
    for (const n of names) { const v = (i as Record<string, unknown>)[n]; if (v != null && v !== '') return String(v); }
    return null;
  };
  const idOf = (i: T): string | null => (opts.idOf?.(i) ?? field(i, 'keywordId', 'targetId', 'keyword_id')) || null;
  let groupById = new Map<string, string>();
  if (stock.byGroup.size) {
    const missing = over.filter((i) => !field(i, 'adGroupId', 'ad_group_id')).map(idOf).filter((x): x is string => !!x);
    groupById = await stockBidCapRepository.adGroupOf(dbName, marketplaceId, missing).catch(() => new Map<string, string>());
  }
  const stockCapOf = (i: T): number | null => {
    if (!stockSize) return null;
    const id = idOf(i);
    return stockCapFor(stock, field(i, 'adGroupId', 'ad_group_id') ?? groupById.get(id ?? ''), id);
  };

  const decimals = getBidLimits(marketplaceId).decimals;
  let capped = 0;
  const out = items.map((i) => {
    const b = opts.bidOf(i);
    if (b == null) return i;
    const acct = max != null && !skip(i) ? accountCapFor(max, kept, idOf(i)) : null;
    const s = stockCapOf(i);
    const cap = acct == null ? s : s == null ? acct : Math.min(acct, s);
    if (cap == null || Number(b) <= cap + 1e-9) return i;
    capped++;
    return opts.withBid(i, capBid(Number(b), cap, decimals));
  });
  if (capped) logger.info(`max-bid: held ${capped} ${adType} bid(s) at the max (account ${max ?? 'none'}, stock caps ${stockSize}) db=${dbName} mkt=${marketplaceId}`);
  return out;
}
