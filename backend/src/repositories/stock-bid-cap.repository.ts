import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';
import type { PctLock } from '../utils/stock-rule.util.js';
import type { OverMaxRow } from './max-bid.repository.js';

/**
 * The bid caps a stock rule's "max bid by days of stock" bands put on Sponsored Products:
 * amount bands per ad group (`stock_bid_caps`), percent bands per keyword/target with the amount
 * locked on entry (`stock_bid_pct_caps`). Both written by the inventory guard. Read by every bid
 * sender through capBidsForAmazon / maxBidResolver, so reads are cached for a minute per tenant
 * and marketplace and the guard's write drops the cache in this process.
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
  /** Set when the cap comes from a percent band (per keyword). */
  bid_pct?: number | null;
}

/** Ad group caps and keyword caps, as every sender reads them. */
export interface StockCaps {
  /** Amount bands, by SP ad group id. */
  byGroup: Map<string, StockCap>;
  /** Percent bands, by keyword/target id. */
  byKeyword: Map<string, StockCap>;
}

export interface StockCapRow {
  asin: string;
  campaign_id: string | null;
  ad_group_id: string;
  max_bid: number;
  days_of_cover: number | null;
}

/** One keyword's locked percent cap, as the guard writes it. */
export interface StockPctCapRow extends StockCapRow, PctLock {
  keyword_id: string;
}

/** A live SP keyword/target and its stored bid. */
export interface SpTargetBid {
  keyword_id: string;
  ad_group_id: string;
  campaign_id: string | null;
  bid: number;
}

const CACHE_MS = 60_000;
const ensured = new Set<string>();
const cache = new Map<string, { at: number; caps: StockCaps }>();
const key = (dbName: string, marketplaceId: string): string => `${dbName}|${marketplaceId}`;

async function ensureTable(dbName: string): Promise<void> {
  if (ensured.has(dbName)) return;
  // Lazily, like account_max_bids: the migration service pulls in every table definition.
  const { maxBidSchemaService } = await import('../services/user-db-migration.service.js');
  await maxBidSchemaService.ensureForTenant(dbName);
  ensured.add(dbName);
}

const roundBid = (n: number): number => Math.round(n * 10000) / 10000;

/** How long a lifted percent lock keeps its base bid for a re-entry. */
export const STOCK_PCT_BASE_KEEP_DAYS = 30;
const noTable = (err: { code?: string }): readonly [RowDataPacket[], null] => {
  if (err?.code === 'ER_NO_SUCH_TABLE') return [[] as RowDataPacket[], null] as const;
  throw err;
};
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));

/** Keeps the lowest cap per id (two products, or two rules, never loosen each other). */
function keepLowest(into: Map<string, StockCap>, id: string, r: RowDataPacket, pct: boolean): void {
  const bid = Number(r['max_bid']);
  if (!id || !(bid > 0)) return;
  const prev = into.get(id);
  if (prev && prev.max_bid <= roundBid(bid)) return;
  into.set(id, {
    max_bid: roundBid(bid),
    asin: String(r['asin'] ?? ''),
    days_of_cover: numOrNull(r['days_of_cover']),
    rule_id: Number(r['rule_id']) || 0,
    ...(pct ? { bid_pct: numOrNull(r['bid_pct']) } : {}),
  });
}

const TARGET_COLUMNS = `keyword_id, COALESCE(keyword, targeting) AS keyword, match_type, targeting_type, campaign_type,
                campaign_id, campaign_name, ad_group_id, ad_group_name, ad_keyword_status, keyword_bid`;

/** Live SP keywords/targets with a bid, by ad group or by keyword id (chunked). */
async function liveSpTargets(dbName: string, marketplaceId: string, by: 'ad_group_id' | 'keyword_id', ids: string[]): Promise<RowDataPacket[]> {
  const out: RowDataPacket[] = [];
  const uniq = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < uniq.length; i += 500) {
    const part = uniq.slice(i, i + 500);
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT ${TARGET_COLUMNS}
         FROM all_targeting_list
        WHERE marketplace_id = ? AND campaign_type = 'SPONSORED_PRODUCTS'
          AND ${by} IN (${part.map(() => '?').join(',')})
          AND keyword_id IS NOT NULL AND keyword_id <> '' AND keyword_bid > 0
          AND UPPER(COALESCE(ad_keyword_status, '')) NOT IN ('ARCHIVED', 'DELETED')
          AND UPPER(COALESCE(campaign_status, '')) NOT IN ('ARCHIVED', 'DELETED')`,
      [marketplaceId, ...part],
    );
    out.push(...(rows as RowDataPacket[]));
  }
  return out;
}

async function deleteJudged(dbName: string, table: 'stock_bid_caps' | 'stock_bid_pct_caps', marketplaceId: string, ruleId: number, asins: string[]): Promise<void> {
  const pool = getTenantPool(dbName);
  for (let i = 0; i < asins.length; i += 500) {
    const part = asins.slice(i, i + 500);
    await pool.query(
      `DELETE FROM ${table} WHERE marketplace_id = ? AND rule_id = ? AND asin IN (${part.map(() => '?').join(',')})`,
      [marketplaceId, ruleId, ...part],
    );
  }
}

const cover = (d: number | null): number | null => (d != null && Number.isFinite(d) ? d : null);

export const stockBidCapRepository = {
  /**
   * Every fresh cap: the lowest any stock rule put on each SP ad group (amount bands) and on
   * each keyword/target (percent bands).
   */
  async all(dbName: string, marketplaceId: string): Promise<StockCaps> {
    const hit = cache.get(key(dbName, marketplaceId));
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.caps;
    // No table yet = no stock rule with bands has run here: no caps (the guard creates it).
    // Not created from here, because this runs on every bid batch sent.
    const fresh = STOCK_CAP_FRESH_DAYS * 86_400;
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT ad_group_id, asin, max_bid, days_of_cover, rule_id FROM stock_bid_caps
        WHERE marketplace_id = ? AND updated_at >= UNIX_TIMESTAMP() - ?`,
      [marketplaceId, fresh],
    ).catch(noTable);
    const [pctRows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT keyword_id, asin, max_bid, bid_pct, days_of_cover, rule_id FROM stock_bid_pct_caps
        WHERE marketplace_id = ? AND updated_at >= UNIX_TIMESTAMP() - ? AND lifted_at IS NULL`,
      [marketplaceId, fresh],
    ).catch(noTable);
    const caps: StockCaps = { byGroup: new Map(), byKeyword: new Map() };
    for (const r of (rows ?? []) as RowDataPacket[]) keepLowest(caps.byGroup, String(r['ad_group_id'] ?? ''), r, false);
    for (const r of (pctRows ?? []) as RowDataPacket[]) keepLowest(caps.byKeyword, String(r['keyword_id'] ?? ''), r, true);
    cache.set(key(dbName, marketplaceId), { at: Date.now(), caps });
    return caps;
  },

  /** The amount-band cap on each SP ad group. */
  async caps(dbName: string, marketplaceId: string): Promise<Map<string, StockCap>> {
    return (await this.all(dbName, marketplaceId)).byGroup;
  },

  /** Same as `all`, never throwing: no caps on a lookup error (logged). */
  async allOrNone(dbName: string, marketplaceId: string): Promise<StockCaps> {
    try {
      return await this.all(dbName, marketplaceId);
    } catch (err) {
      // A table made before a column was added (stock_bid_pct_caps.lifted_at): add it, read once more.
      if ((err as { code?: string })?.code === 'ER_BAD_FIELD_ERROR') {
        try {
          await ensureTable(dbName);
          return await this.all(dbName, marketplaceId);
        } catch (retryErr) {
          err = retryErr;
        }
      }
      logger.warn(`stock-cap: lookup failed db=${dbName} mkt=${marketplaceId}, no stock caps applied: ${String(err)}`);
      return { byGroup: new Map(), byKeyword: new Map() };
    }
  },

  /**
   * One guard run's result for one rule: the products it judged get exactly `rows` (amount
   * bands) and `pctRows` (percent bands); none = the cap lifts. Products it did not judge this
   * run (stock unknown, already run today) keep theirs.
   */
  async replaceForRule(
    dbName: string, marketplaceId: string, ruleId: number, judgedAsins: string[], rows: StockCapRow[], pctRows: StockPctCapRow[] = [],
  ): Promise<void> {
    if (!judgedAsins.length && !rows.length && !pctRows.length) return;
    await ensureTable(dbName);
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    await deleteJudged(dbName, 'stock_bid_caps', marketplaceId, ruleId, judgedAsins);
    // Percent locks are lifted, not deleted: their base bid is kept for a later re-entry
    // (lifted_at). The rows re-written below are switched back on.
    for (let i = 0; i < judgedAsins.length; i += 500) {
      const part = judgedAsins.slice(i, i + 500);
      await pool.query(
        `UPDATE stock_bid_pct_caps SET lifted_at = ?
          WHERE marketplace_id = ? AND rule_id = ? AND lifted_at IS NULL AND asin IN (${part.map(() => '?').join(',')})`,
        [now, marketplaceId, ruleId, ...part],
      );
    }
    await pool.query(
      `DELETE FROM stock_bid_pct_caps WHERE marketplace_id = ? AND rule_id = ? AND lifted_at IS NOT NULL AND lifted_at < ?`,
      [marketplaceId, ruleId, now - STOCK_PCT_BASE_KEEP_DAYS * 86_400],
    );
    for (let i = 0; i < rows.length; i += 400) {
      const part = rows.slice(i, i + 400);
      await pool.query(
        `INSERT INTO stock_bid_caps (marketplace_id, rule_id, asin, campaign_id, ad_group_id, max_bid, days_of_cover, updated_at)
         VALUES ${part.map(() => '(?,?,?,?,?,?,?,?)').join(',')}
         ON DUPLICATE KEY UPDATE max_bid = VALUES(max_bid), days_of_cover = VALUES(days_of_cover),
                                 campaign_id = VALUES(campaign_id), updated_at = VALUES(updated_at)`,
        part.flatMap((r) => [marketplaceId, ruleId, r.asin, r.campaign_id, r.ad_group_id, r.max_bid, cover(r.days_of_cover), now]),
      );
    }
    for (let i = 0; i < pctRows.length; i += 300) {
      const part = pctRows.slice(i, i + 300);
      await pool.query(
        `INSERT INTO stock_bid_pct_caps (marketplace_id, rule_id, asin, campaign_id, ad_group_id, keyword_id,
                                         band_min_days, bid_pct, base_bid, max_bid, days_of_cover, locked_at, updated_at)
         VALUES ${part.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',')}
         ON DUPLICATE KEY UPDATE band_min_days = VALUES(band_min_days), bid_pct = VALUES(bid_pct), base_bid = VALUES(base_bid),
                                 max_bid = VALUES(max_bid), days_of_cover = VALUES(days_of_cover), campaign_id = VALUES(campaign_id),
                                 ad_group_id = VALUES(ad_group_id), locked_at = VALUES(locked_at), updated_at = VALUES(updated_at),
                                 lifted_at = NULL`,
        part.flatMap((r) => [marketplaceId, ruleId, r.asin, r.campaign_id, r.ad_group_id, r.keyword_id,
          r.band_min_days, r.bid_pct, r.base_bid, r.max_bid, cover(r.days_of_cover), r.locked_at, now]),
      );
    }
    cache.delete(key(dbName, marketplaceId));
  },

  /**
   * The percent locks one rule holds for these products, fresh or not and lifted or not (a lock
   * outlives a few missed runs and a spell out of the band, so the base bid is never lost):
   * `${asin}|${keyword_id}` -> lock. Empty when the table does not exist yet.
   */
  async pctLocks(dbName: string, marketplaceId: string, ruleId: number, asins: string[]): Promise<Map<string, PctLock>> {
    const out = new Map<string, PctLock>();
    for (let i = 0; i < asins.length; i += 500) {
      const part = asins.slice(i, i + 500);
      const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
        `SELECT asin, keyword_id, band_min_days, bid_pct, base_bid, max_bid, locked_at FROM stock_bid_pct_caps
          WHERE marketplace_id = ? AND rule_id = ? AND asin IN (${part.map(() => '?').join(',')})`,
        [marketplaceId, ruleId, ...part],
      ).catch(noTable);
      for (const r of (rows ?? []) as RowDataPacket[]) {
        out.set(`${String(r['asin'])}|${String(r['keyword_id'])}`, {
          band_min_days: Number(r['band_min_days']), bid_pct: Number(r['bid_pct']),
          base_bid: roundBid(Number(r['base_bid'])), max_bid: roundBid(Number(r['max_bid'])), locked_at: Number(r['locked_at']) || 0,
        });
      }
    }
    return out;
  },

  /** Live SP keywords/targets in these ad groups with their stored bid, for the percent bands. */
  async spTargetsInAdGroups(dbName: string, marketplaceId: string, adGroupIds: string[]): Promise<SpTargetBid[]> {
    const rows = await liveSpTargets(dbName, marketplaceId, 'ad_group_id', adGroupIds);
    const seen = new Set<string>();
    const out: SpTargetBid[] = [];
    for (const r of rows) {
      const id = String(r['keyword_id']);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ keyword_id: id, ad_group_id: String(r['ad_group_id']), campaign_id: r['campaign_id'] == null ? null : String(r['campaign_id']), bid: roundBid(Number(r['keyword_bid'])) });
    }
    return out;
  },

  /**
   * Every capped rule's active caps, for the Stock Rules list: rule id -> rows. Percent caps are
   * one row per product and ad group (the lowest keyword cap, `bid_pct`, `keywords`).
   */
  async activeByRule(dbName: string, marketplaceId: string): Promise<Map<number, Array<StockCapRow & { campaign_name: string | null; bid_pct?: number | null; keywords?: number }>>> {
    const fresh = STOCK_CAP_FRESH_DAYS * 86_400;
    const campaignName = (t: string): string =>
      `(SELECT MAX(c.campaign_name) FROM all_campaign_list c WHERE c.marketplace_id = ${t}.marketplace_id AND c.campaign_id = ${t}.campaign_id) AS campaign_name`;
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT s.rule_id, s.asin, s.campaign_id, s.ad_group_id, s.max_bid, s.days_of_cover, ${campaignName('s')}
         FROM stock_bid_caps s
        WHERE s.marketplace_id = ? AND s.updated_at >= UNIX_TIMESTAMP() - ?
        ORDER BY s.rule_id, s.asin`,
      [marketplaceId, fresh],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const [pctRows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT g.*, ${campaignName('g')}
         FROM (SELECT marketplace_id, rule_id, asin, MAX(campaign_id) AS campaign_id, ad_group_id, MIN(max_bid) AS max_bid,
                      MAX(bid_pct) AS bid_pct, MAX(days_of_cover) AS days_of_cover, COUNT(*) AS keywords
                 FROM stock_bid_pct_caps
                WHERE marketplace_id = ? AND updated_at >= UNIX_TIMESTAMP() - ? AND lifted_at IS NULL
                GROUP BY marketplace_id, rule_id, asin, ad_group_id) g
        ORDER BY g.rule_id, g.asin`,
      [marketplaceId, fresh],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const out = new Map<number, Array<StockCapRow & { campaign_name: string | null; bid_pct?: number | null; keywords?: number }>>();
    const add = (r: RowDataPacket, pct: boolean): void => {
      const id = Number(r['rule_id']);
      const list = out.get(id) ?? [];
      list.push({
        asin: String(r['asin']), campaign_id: r['campaign_id'] == null ? null : String(r['campaign_id']),
        ad_group_id: String(r['ad_group_id']), max_bid: roundBid(Number(r['max_bid'])),
        days_of_cover: numOrNull(r['days_of_cover']),
        campaign_name: r['campaign_name'] == null ? null : String(r['campaign_name']),
        ...(pct ? { bid_pct: numOrNull(r['bid_pct']), keywords: Number(r['keywords']) || 0 } : {}),
      });
      out.set(id, list);
    };
    for (const r of rows as RowDataPacket[]) add(r, false);
    for (const r of pctRows as RowDataPacket[]) add(r, true);
    return out;
  },

  /**
   * Live SP keywords/targets whose stored bid is above their stock cap: the ad group's (amount
   * band) or their own (percent band), the lower of the two.
   */
  async overCap(dbName: string, marketplaceId: string, caps: StockCaps | Map<string, StockCap>, limit = 20000): Promise<Array<OverMaxRow & { cap: StockCap }>> {
    const all: StockCaps = caps instanceof Map ? { byGroup: caps, byKeyword: new Map() } : caps;
    if (!all.byGroup.size && !all.byKeyword.size) return [];
    const rows = [
      ...await liveSpTargets(dbName, marketplaceId, 'ad_group_id', [...all.byGroup.keys()]),
      ...await liveSpTargets(dbName, marketplaceId, 'keyword_id', [...all.byKeyword.keys()]),
    ];
    const out: Array<OverMaxRow & { cap: StockCap }> = [];
    const seen = new Set<string>();
    for (const r of rows) {
      if (out.length >= limit) break;
      const id = String(r['keyword_id']);
      const g = all.byGroup.get(String(r['ad_group_id'] ?? ''));
      const k = all.byKeyword.get(id);
      const cap = g && k ? (k.max_bid < g.max_bid ? k : g) : (g ?? k);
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
    return out;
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

/** The stock cap on one SP bid: the lower of its ad group's and its own. Null = none. */
export function stockCapFor(caps: StockCaps, adGroupId: string | null | undefined, keywordId: string | null | undefined): number | null {
  const g = adGroupId ? caps.byGroup.get(String(adGroupId))?.max_bid ?? null : null;
  const k = keywordId ? caps.byKeyword.get(String(keywordId))?.max_bid ?? null : null;
  return g == null ? k : k == null ? g : Math.min(g, k);
}

/** Test hook: forget cached caps. */
export function clearStockCapCache(): void {
  cache.clear();
  ensured.clear();
}
