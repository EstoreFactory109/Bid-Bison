import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';
import type { BidControlRead } from '../utils/sd-bid-control.util.js';

/**
 * Sponsored Display ad groups whose bids Amazon sets (an optimization rule is on), stored on
 * `advertising_campaign_ad_groups` (amazon_controls_bid, goal_cpc, bid_control_checked_at).
 *
 * Every read fails OPEN: a tenant whose columns are not there yet, or a database blip, reads
 * as "nothing flagged", which is exactly how the app behaved before the flag existed.
 */

const CACHE_MS = 60_000;
const SD = 'SPONSORED_DISPLAY';
const cache = new Map<string, { at: number; groups: Map<string, number | null> }>();
const ensured = new Set<string>();
const key = (dbName: string, marketplaceId: string): string => `${dbName}|${marketplaceId}`;

async function ensureColumns(dbName: string): Promise<void> {
  if (ensured.has(dbName)) return;
  // Imported lazily: the migration service pulls in every table definition.
  const { maxBidSchemaService } = await import('../services/user-db-migration.service.js');
  await maxBidSchemaService.ensureForTenant(dbName);
  ensured.add(dbName);
}

function forget(dbName: string, marketplaceId: string): void {
  cache.delete(key(dbName, marketplaceId));
}

export const sdBidControlRepository = {
  /** Flagged SD ad groups of one marketplace: ad group id -> goal CPC (null = not known). */
  async controlledAdGroups(dbName: string, marketplaceId: string): Promise<Map<string, number | null>> {
    const hit = cache.get(key(dbName, marketplaceId));
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.groups;
    const groups = new Map<string, number | null>();
    try {
      const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
        `SELECT ad_group_id, MAX(goal_cpc) AS goal_cpc FROM advertising_campaign_ad_groups
          WHERE marketplace_id = ? AND amazon_controls_bid = 1 AND ad_group_id IS NOT NULL
          GROUP BY ad_group_id`,
        [marketplaceId],
      );
      for (const r of rows as RowDataPacket[]) {
        const g = r['goal_cpc'] == null ? null : Number(r['goal_cpc']);
        groups.set(String(r['ad_group_id']), g != null && Number.isFinite(g) && g > 0 ? g : null);
      }
    } catch (err) {
      // Column not added yet on this tenant, or a blip: nothing flagged (the old behaviour).
      logger.debug(`sd-bid-control: lookup failed db=${dbName} mkt=${marketplaceId}: ${(err as Error).message}`);
      return groups;
    }
    cache.set(key(dbName, marketplaceId), { at: Date.now(), groups });
    return groups;
  },

  /**
   * Adds `amazon_controls_bid` / `goal_cpc` to SD rows (by ad group) for the pages that show
   * bids. Other rows get 0 / null. Rows may span marketplaces: looked up per marketplace.
   */
  async annotate<T extends Record<string, unknown>>(
    dbName: string, rows: T[], fallbackMarketplaceId?: string,
  ): Promise<Array<T & { amazon_controls_bid: 0 | 1; goal_cpc: number | null }>> {
    const isSd = (r: T) => String(r['campaign_type'] ?? '').toUpperCase() === SD;
    const mkts = [...new Set(rows.filter(isSd).map((r) => String(r['marketplace_id'] ?? fallbackMarketplaceId ?? '')).filter(Boolean))];
    const byMkt = new Map<string, Map<string, number | null>>();
    for (const m of mkts) byMkt.set(m, await this.controlledAdGroups(dbName, m));
    return rows.map((r) => {
      const groups = isSd(r) ? byMkt.get(String(r['marketplace_id'] ?? fallbackMarketplaceId ?? '')) : undefined;
      const ag = String(r['ad_group_id'] ?? '');
      const on = !!groups && !!ag && groups.has(ag);
      return { ...r, amazon_controls_bid: on ? 1 : 0, goal_cpc: on ? groups!.get(ag) ?? null : null };
    });
  },

  /**
   * The SD ad groups (of the ids given) to check next: never checked first, then the ones
   * checked longest ago. Fails open to the ids as given.
   */
  async dueForCheck(dbName: string, marketplaceId: string, adGroupIds: string[], limit: number): Promise<string[]> {
    const ids = [...new Set(adGroupIds.filter(Boolean))];
    if (!ids.length || limit <= 0) return [];
    try {
      await ensureColumns(dbName);
      const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
        `SELECT ad_group_id, MIN(COALESCE(bid_control_checked_at, 0)) AS checked
           FROM advertising_campaign_ad_groups
          WHERE marketplace_id = ? AND ad_group_id IN (?)
          GROUP BY ad_group_id`,
        [marketplaceId, ids],
      );
      const checked = new Map<string, number>();
      for (const r of rows as RowDataPacket[]) checked.set(String(r['ad_group_id']), Number(r['checked'] ?? 0));
      return [...ids].sort((a, b) => (checked.get(a) ?? 0) - (checked.get(b) ?? 0)).slice(0, limit);
    } catch (err) {
      logger.warn(`sd-bid-control: check order unreadable db=${dbName}: ${(err as Error).message}`);
      return ids.slice(0, limit);
    }
  },

  /**
   * Saves one ad group's check. `controls` / `none` set the flag; `unknown` and read errors
   * (`null`) keep the previous value and only move the checked time, so the rotation goes on.
   */
  async saveCheck(dbName: string, marketplaceId: string, adGroupId: string, read: BidControlRead | null): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const pool = getTenantPool(dbName);
    if (read?.kind === 'controls') {
      await pool.query(
        `UPDATE advertising_campaign_ad_groups SET amazon_controls_bid = 1, goal_cpc = ?, bid_control_checked_at = ?
          WHERE ad_group_id = ? AND marketplace_id = ?`,
        [read.goalCpc, now, adGroupId, marketplaceId],
      );
    } else if (read?.kind === 'none') {
      await pool.query(
        `UPDATE advertising_campaign_ad_groups SET amazon_controls_bid = 0, goal_cpc = NULL, bid_control_checked_at = ?
          WHERE ad_group_id = ? AND marketplace_id = ?`,
        [now, adGroupId, marketplaceId],
      );
    } else {
      await pool.query(
        `UPDATE advertising_campaign_ad_groups SET bid_control_checked_at = ? WHERE ad_group_id = ? AND marketplace_id = ?`,
        [now, adGroupId, marketplaceId],
      );
    }
    forget(dbName, marketplaceId);
  },

  /**
   * Flags SD ad groups after Amazon refused a bid because an optimization rule is on. The goal
   * stays as it was (unknown unless a check read it). An ad group not synced yet gets a row.
   * Best-effort: never throws.
   */
  async markControlled(dbName: string, marketplaceId: string, adGroups: Array<{ adGroupId: string; campaignId?: string | null }>): Promise<void> {
    const list = [...new Map(adGroups.filter((a) => a.adGroupId).map((a) => [a.adGroupId, a])).values()];
    if (!list.length) return;
    try {
      await ensureColumns(dbName);
      const pool = getTenantPool(dbName);
      const now = Math.floor(Date.now() / 1000);
      const ids = list.map((a) => a.adGroupId);
      const [have] = await pool.query<RowDataPacket[]>(
        `SELECT DISTINCT ad_group_id FROM advertising_campaign_ad_groups WHERE marketplace_id = ? AND ad_group_id IN (?)`,
        [marketplaceId, ids],
      );
      const existing = new Set((have as RowDataPacket[]).map((r) => String(r['ad_group_id'])));
      if (existing.size) {
        await pool.query(
          `UPDATE advertising_campaign_ad_groups SET amazon_controls_bid = 1 WHERE marketplace_id = ? AND ad_group_id IN (?)`,
          [marketplaceId, [...existing]],
        );
      }
      const missing = list.filter((a) => !existing.has(a.adGroupId));
      if (missing.length) {
        await pool.query(
          `INSERT INTO advertising_campaign_ad_groups
             (advertising_type, campaign_id, ad_group_id, marketplace_id, amazon_controls_bid, created_at, updated_at)
           VALUES ?`,
          [missing.map((a) => [SD, a.campaignId ?? null, a.adGroupId, marketplaceId, 1, now, now])],
        );
      }
      forget(dbName, marketplaceId);
      logger.info(`sd-bid-control: ${list.length} SD ad group(s) flagged as Amazon-set bids after a refusal db=${dbName} mkt=${marketplaceId}`);
    } catch (err) {
      logger.warn(`sd-bid-control: flag write failed db=${dbName} mkt=${marketplaceId}: ${(err as Error).message}`);
    }
  },
};

/** Test hook: forget cached lookups. */
export function clearSdBidControlCache(): void {
  cache.clear();
  ensured.clear();
}
