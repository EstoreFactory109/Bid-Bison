import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { placementGroupOfLabel, type PlacementGroup, type PlacementSpend, type Placements } from '../utils/placement-cpc.util.js';
import type { PlacementStats } from '../utils/placement-tuner.util.js';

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

  /**
   * Clicks, spend, sales and orders per campaign and placement group (Top of search, Rest of
   * search, Product pages, Off Amazon) from the SP placement report over [start, end]. Sales and
   * orders are the 14-day figures, as the AI's bid rules read them. Empty campaigns list = all.
   */
  async statsByPlacement(
    dbName: string, marketplaceId: string, start: string, end: string, campaignIds: string[] = [],
  ): Promise<Map<string, Partial<Record<PlacementGroup, PlacementStats>>>> {
    const ids = [...new Set(campaignIds.filter(Boolean))];
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT campaign_id, placement_classification, IFNULL(SUM(clicks), 0) AS clicks, IFNULL(SUM(cost), 0) AS spend,
              IFNULL(SUM(sales14d), 0) AS sales, IFNULL(SUM(purchases14d), 0) AS orders
         FROM sp_campaign_placement_report
        WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?${ids.length ? ' AND campaign_id IN (?)' : ''}
        GROUP BY campaign_id, placement_classification`,
      ids.length ? [marketplaceId, start, end, ids] : [marketplaceId, start, end],
    );
    const out = new Map<string, Partial<Record<PlacementGroup, PlacementStats>>>();
    for (const r of rows as RowDataPacket[]) {
      const g = placementGroupOfLabel(r['placement_classification']);
      const id = String(r['campaign_id'] ?? '');
      if (!g || !id) continue;
      const byGroup = out.get(id) ?? {};
      const t = byGroup[g] ?? { clicks: 0, spend: 0, sales: 0, orders: 0 };
      t.clicks += Number(r['clicks']) || 0; t.spend += Number(r['spend']) || 0;
      t.sales += Number(r['sales']) || 0; t.orders += Number(r['orders']) || 0;
      byGroup[g] = t;
      out.set(id, byGroup);
    }
    return out;
  },

  /** Spend per placement group per campaign (for the AI's bid hold, placementHoldPct). */
  async spendByPlacement(dbName: string, marketplaceId: string, start: string, end: string): Promise<Map<string, PlacementSpend>> {
    const out = new Map<string, PlacementSpend>();
    for (const [id, byGroup] of await this.statsByPlacement(dbName, marketplaceId, start, end)) {
      const spend: PlacementSpend = {};
      for (const [g, t] of Object.entries(byGroup) as Array<[PlacementGroup, PlacementStats]>) spend[g] = t.spend;
      out.set(id, spend);
    }
    return out;
  },

  /** Name, state and type of each campaign (all_campaign_list, as the daily sync keeps it). */
  async campaignMeta(dbName: string, marketplaceId: string, campaignIds: string[]): Promise<Map<string, { name: string | null; state: string; adType: string }>> {
    const out = new Map<string, { name: string | null; state: string; adType: string }>();
    const ids = [...new Set(campaignIds.filter(Boolean))];
    if (!ids.length) return out;
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name, state, ad_type FROM all_campaign_list WHERE marketplace_id = ? AND campaign_id IN (?)`,
      [marketplaceId, ids],
    );
    for (const r of rows as RowDataPacket[]) {
      out.set(String(r['campaign_id']), {
        name: r['campaign_name'] != null ? String(r['campaign_name']) : null,
        state: String(r['state'] ?? '').toUpperCase(), adType: String(r['ad_type'] ?? ''),
      });
    }
    return out;
  },

  /** Unix seconds of the newest Top of Search change per campaign since `sinceSec` (History, any source). */
  async lastTopChanges(dbName: string, marketplaceId: string, campaignIds: string[], sinceSec: number): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const ids = [...new Set(campaignIds.filter(Boolean))];
    if (!ids.length) return out;
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT entity_id, MAX(created_at) AS at FROM change_events
        WHERE marketplace_id = ? AND entity_type = 'campaign' AND field = 'placement_top'
          AND entity_id IN (?) AND created_at >= ?
        GROUP BY entity_id`,
      [marketplaceId, ids, sinceSec],
    );
    for (const r of rows as RowDataPacket[]) out.set(String(r['entity_id']), Number(r['at']) || 0);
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
