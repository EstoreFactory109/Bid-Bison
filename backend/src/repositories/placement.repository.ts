import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import type { Placements } from '../utils/placement-cpc.util.js';

/**
 * What the Placement page and the rule engine need to know about a campaign's placement
 * adjustments, in a few queries for many campaigns:
 *  - the three adjustments as campaign-sync last read them from Amazon (null until then: the
 *    columns default to 0, so 0 before a sync would be a guess);
 *  - the highest bid of its enabled keywords and targets (the base bid a placement raises);
 *  - the lowest max bid of the active AI strategies covering it (max_bid / max_afford_bid).
 */
export interface PlacementContext {
  placements: Placements | null;
  base_bid: number | null;
  strategy_max: number | null;
}

/** Campaign ids of a rule's `campaign_list`: an object keyed by id, or an array. */
export function campaignIdsOf(raw: unknown): string[] {
  let v: unknown = raw;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return []; } }
  if (Array.isArray(v)) return v.map((x) => String((x as Record<string, unknown>)?.['campaign_id'] ?? x)).filter(Boolean);
  if (v && typeof v === 'object') return Object.keys(v as Record<string, unknown>).filter(Boolean);
  return [];
}

export const placementRepository = {
  /** Placement adjustments only (for the rule engine), per campaign; null = never read. */
  async placementsOf(dbName: string, marketplaceId: string): Promise<Map<string, Placements>> {
    const out = new Map<string, Placements>();
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT campaign_id, top_of_search_placement, rest_of_search_placement, product_pages_placement
         FROM all_campaign_list WHERE marketplace_id = ? AND placements_synced_at IS NOT NULL`,
      [marketplaceId],
    );
    for (const r of rows as RowDataPacket[]) {
      out.set(String(r['campaign_id']), {
        top: Number(r['top_of_search_placement'] ?? 0), rest: Number(r['rest_of_search_placement'] ?? 0), product: Number(r['product_pages_placement'] ?? 0),
      });
    }
    return out;
  },

  async context(dbName: string, marketplaceId: string, campaignIds: string[]): Promise<Map<string, PlacementContext>> {
    const ids = [...new Set(campaignIds.filter(Boolean))];
    const out = new Map<string, PlacementContext>(ids.map((id) => [id, { placements: null, base_bid: null, strategy_max: null }]));
    if (!ids.length) return out;
    const pool = getTenantPool(dbName);
    const empty = [[] as RowDataPacket[]] as unknown as [RowDataPacket[]];
    const [[camps], [bids], [rules]] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT campaign_id, top_of_search_placement, rest_of_search_placement, product_pages_placement, placements_synced_at
           FROM all_campaign_list WHERE marketplace_id = ? AND campaign_id IN (?)`,
        [marketplaceId, ids],
      ).catch(() => empty),
      pool.query<RowDataPacket[]>(
        `SELECT campaign_id, MAX(keyword_bid) AS bid FROM all_targeting_list
          WHERE marketplace_id = ? AND campaign_id IN (?) AND keyword_bid > 0 AND UPPER(COALESCE(ad_keyword_status, '')) = 'ENABLED'
          GROUP BY campaign_id`,
        [marketplaceId, ids],
      ).catch(() => empty),
      pool.query<RowDataPacket[]>(
        `SELECT r.campaign_list, r.max_bid, r.max_afford_bid
           FROM rule_management r JOIN master_rule_data m ON m.id = r.master_rule_id
          WHERE m.marketplace_id = ? AND m.deleted_at IS NULL AND r.deleted_at IS NULL
            AND UPPER(COALESCE(m.rule_status, '')) = 'ACTIVE' AND m.rule_mode = 'AI_STRATEGY'
            AND (r.max_bid > 0 OR r.max_afford_bid > 0)`,
        [marketplaceId],
      ).catch(() => empty),
    ]);
    for (const r of camps as RowDataPacket[]) {
      const c = out.get(String(r['campaign_id']));
      if (c && r['placements_synced_at'] != null) {
        c.placements = { top: Number(r['top_of_search_placement'] ?? 0), rest: Number(r['rest_of_search_placement'] ?? 0), product: Number(r['product_pages_placement'] ?? 0) };
      }
    }
    for (const r of bids as RowDataPacket[]) {
      const c = out.get(String(r['campaign_id']));
      if (c && r['bid'] != null) c.base_bid = Math.round(Number(r['bid']) * 10000) / 10000;
    }
    for (const r of rules as RowDataPacket[]) {
      const maxes = [r['max_bid'], r['max_afford_bid']].map(Number).filter((n) => Number.isFinite(n) && n > 0);
      if (!maxes.length) continue;
      const m = Math.min(...maxes);
      for (const id of campaignIdsOf(r['campaign_list'])) {
        const c = out.get(id);
        if (c) c.strategy_max = c.strategy_max == null ? m : Math.min(c.strategy_max, m);
      }
    }
    return out;
  },
};
