import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';
import type { OverMaxRow } from './max-bid.repository.js';

/**
 * The bid caps a stock rule's "max bid by days of stock" bands put on Sponsored Products ad
 * groups (`stock_bid_caps`, written by the inventory guard). Read by every bid sender through
 * capBidsForAmazon / maxBidResolver, so reads are cached for a minute per tenant and
 * marketplace and the guard's write drops the cache in this process.
 *
 * Fails OPEN everywhere a bid is being sent: a lookup error means no stock cap, never a
 * blocked bid change (the next guard run lowers anything that slipped through).
 */

/** A cap row counts only while the guard has re-written it this recently. */
export const STOCK_CAP_FRESH_DAYS = 3;

export interface StockCap {
  max_bid: number;
  asin: string;
  days_of_cover: number | null;
  rule_id: number;
}

export interface StockCapRow {
  asin: string;
  campaign_id: string | null;
  ad_group_id: string;
  max_bid: number;
  days_of_cover: number | null;
}

const CACHE_MS = 60_000;
const ensured = new Set<string>();
const cache = new Map<string, { at: number; caps: Map<string, StockCap> }>();
const key = (dbName: string, marketplaceId: string): string => `${dbName}|${marketplaceId}`;

async function ensureTable(dbName: string): Promise<void> {
  if (ensured.has(dbName)) return;
  // Lazily, like account_max_bids: the migration service pulls in every table definition.
  const { maxBidSchemaService } = await import('../services/user-db-migration.service.js');
  await maxBidSchemaService.ensureForTenant(dbName);
  ensured.add(dbName);
}

const roundBid = (n: number): number => Math.round(n * 10000) / 10000;

export const stockBidCapRepository = {
  /**
   * The cap on each SP ad group: the lowest fresh cap any stock rule put on it (two products in
   * one ad group, or two rules, never loosen each other).
   */
  async caps(dbName: string, marketplaceId: string): Promise<Map<string, StockCap>> {
    const hit = cache.get(key(dbName, marketplaceId));
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.caps;
    // No table yet = no stock rule with bands has run here: no caps (the guard creates it).
    // Not created from here, because this runs on every bid batch sent.
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT ad_group_id, asin, max_bid, days_of_cover, rule_id FROM stock_bid_caps
        WHERE marketplace_id = ? AND updated_at >= UNIX_TIMESTAMP() - ?`,
      [marketplaceId, STOCK_CAP_FRESH_DAYS * 86_400],
    ).catch((err: { code?: string }) => {
      if (err?.code === 'ER_NO_SUCH_TABLE') return [[] as RowDataPacket[], null] as const;
      throw err;
    });
    const caps = new Map<string, StockCap>();
    for (const r of (rows ?? []) as RowDataPacket[]) {
      const id = String(r['ad_group_id'] ?? '');
      const bid = Number(r['max_bid']);
      if (!id || !(bid > 0)) continue;
      const prev = caps.get(id);
      if (prev && prev.max_bid <= roundBid(bid)) continue;
      caps.set(id, {
        max_bid: roundBid(bid),
        asin: String(r['asin'] ?? ''),
        days_of_cover: r['days_of_cover'] == null ? null : Number(r['days_of_cover']),
        rule_id: Number(r['rule_id']) || 0,
      });
    }
    cache.set(key(dbName, marketplaceId), { at: Date.now(), caps });
    return caps;
  },

  /** Same, never throwing: no caps on a lookup error (logged). */
  async capsOrNone(dbName: string, marketplaceId: string): Promise<Map<string, StockCap>> {
    try {
      return await this.caps(dbName, marketplaceId);
    } catch (err) {
      logger.warn(`stock-cap: lookup failed db=${dbName} mkt=${marketplaceId}, no stock caps applied: ${String(err)}`);
      return new Map();
    }
  },

  /**
   * One guard run's result for one rule: the products it judged get exactly `rows` (none = the
   * cap lifts). Products it did not judge this run (stock unknown, already run today) keep theirs.
   */
  async replaceForRule(dbName: string, marketplaceId: string, ruleId: number, judgedAsins: string[], rows: StockCapRow[]): Promise<void> {
    if (!judgedAsins.length && !rows.length) return;
    await ensureTable(dbName);
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    for (let i = 0; i < judgedAsins.length; i += 500) {
      const part = judgedAsins.slice(i, i + 500);
      await pool.query(
        `DELETE FROM stock_bid_caps WHERE marketplace_id = ? AND rule_id = ? AND asin IN (${part.map(() => '?').join(',')})`,
        [marketplaceId, ruleId, ...part],
      );
    }
    for (let i = 0; i < rows.length; i += 400) {
      const part = rows.slice(i, i + 400);
      await pool.query(
        `INSERT INTO stock_bid_caps (marketplace_id, rule_id, asin, campaign_id, ad_group_id, max_bid, days_of_cover, updated_at)
         VALUES ${part.map(() => '(?,?,?,?,?,?,?,?)').join(',')}
         ON DUPLICATE KEY UPDATE max_bid = VALUES(max_bid), days_of_cover = VALUES(days_of_cover),
                                 campaign_id = VALUES(campaign_id), updated_at = VALUES(updated_at)`,
        part.flatMap((r) => [marketplaceId, ruleId, r.asin, r.campaign_id, r.ad_group_id, r.max_bid,
          r.days_of_cover != null && Number.isFinite(r.days_of_cover) ? r.days_of_cover : null, now]),
      );
    }
    cache.delete(key(dbName, marketplaceId));
  },

  /** Every capped rule's active caps, for the Stock Rules list: rule id -> rows. */
  async activeByRule(dbName: string, marketplaceId: string): Promise<Map<number, Array<StockCapRow & { campaign_name: string | null }>>> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT s.rule_id, s.asin, s.campaign_id, s.ad_group_id, s.max_bid, s.days_of_cover,
              (SELECT MAX(c.campaign_name) FROM all_campaign_list c WHERE c.marketplace_id = s.marketplace_id AND c.campaign_id = s.campaign_id) AS campaign_name
         FROM stock_bid_caps s
        WHERE s.marketplace_id = ? AND s.updated_at >= UNIX_TIMESTAMP() - ?
        ORDER BY s.rule_id, s.asin`,
      [marketplaceId, STOCK_CAP_FRESH_DAYS * 86_400],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const out = new Map<number, Array<StockCapRow & { campaign_name: string | null }>>();
    for (const r of rows as RowDataPacket[]) {
      const id = Number(r['rule_id']);
      const list = out.get(id) ?? [];
      list.push({
        asin: String(r['asin']), campaign_id: r['campaign_id'] == null ? null : String(r['campaign_id']),
        ad_group_id: String(r['ad_group_id']), max_bid: roundBid(Number(r['max_bid'])),
        days_of_cover: r['days_of_cover'] == null ? null : Number(r['days_of_cover']),
        campaign_name: r['campaign_name'] == null ? null : String(r['campaign_name']),
      });
      out.set(id, list);
    }
    return out;
  },

  /** Live SP keywords/targets in capped ad groups whose stored bid is above the cap. */
  async overCap(dbName: string, marketplaceId: string, caps: Map<string, StockCap>, limit = 20000): Promise<Array<OverMaxRow & { cap: StockCap }>> {
    const groups = [...caps.keys()];
    if (!groups.length) return [];
    const out: Array<OverMaxRow & { cap: StockCap }> = [];
    for (let i = 0; i < groups.length && out.length < limit; i += 500) {
      const part = groups.slice(i, i + 500);
      const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
        `SELECT keyword_id, COALESCE(keyword, targeting) AS keyword, match_type, targeting_type, campaign_type,
                campaign_id, campaign_name, ad_group_id, ad_group_name, ad_keyword_status, keyword_bid
           FROM all_targeting_list
          WHERE marketplace_id = ? AND campaign_type = 'SPONSORED_PRODUCTS'
            AND ad_group_id IN (${part.map(() => '?').join(',')})
            AND keyword_id IS NOT NULL AND keyword_id <> '' AND keyword_bid > 0
            AND UPPER(COALESCE(ad_keyword_status, '')) NOT IN ('ARCHIVED', 'DELETED')
            AND UPPER(COALESCE(campaign_status, '')) NOT IN ('ARCHIVED', 'DELETED')`,
        [marketplaceId, ...part],
      );
      const seen = new Set<string>();
      for (const r of rows as RowDataPacket[]) {
        const id = String(r['keyword_id']);
        const cap = caps.get(String(r['ad_group_id'] ?? ''));
        const bid = roundBid(Number(r['keyword_bid']));
        if (!cap || seen.has(id) || !(bid > cap.max_bid + 1e-9)) continue;
        seen.add(id);
        out.push({
          keyword_id: id,
          keyword: r['keyword'] == null ? null : String(r['keyword']),
          match_type: r['match_type'] == null ? null : String(r['match_type']),
          targeting_type: r['targeting_type'] == null ? null : String(r['targeting_type']),
          ad_type: 'SP', campaign_type: 'SPONSORED_PRODUCTS',
          campaign_id: r['campaign_id'] == null ? null : String(r['campaign_id']),
          campaign_name: r['campaign_name'] == null ? null : String(r['campaign_name']),
          ad_group_id: String(r['ad_group_id']),
          ad_group_name: r['ad_group_name'] == null ? null : String(r['ad_group_name']),
          state: r['ad_keyword_status'] == null ? null : String(r['ad_keyword_status']).toUpperCase(),
          bid, max_bid: cap.max_bid, cap,
        });
      }
    }
    return out.slice(0, limit);
  },

  /** The ad group of each keyword/target id, for a bid sent without one. */
  async adGroupOf(dbName: string, marketplaceId: string, ids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const uniq = [...new Set(ids.filter(Boolean))];
    if (!uniq.length) return out;
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT keyword_id, ad_group_id FROM all_targeting_list WHERE marketplace_id = ? AND keyword_id IN (?)`,
      [marketplaceId, uniq],
    );
    for (const r of rows as RowDataPacket[]) if (r['ad_group_id']) out.set(String(r['keyword_id']), String(r['ad_group_id']));
    return out;
  },
};

/** Test hook: forget cached caps. */
export function clearStockCapCache(): void {
  cache.clear();
  ensured.clear();
}
