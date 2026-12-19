/**
 * Which users eStore Factory (SellerQI) fetches orders / listings for, so a shared report file will come: data-only accounts
 * (users.data_only = 1) and accounts it serves (users.esf_served_at set, not deleted). Only their orders / listings events
 * wait for a file (sharedHolds); every other account asks Amazon at once, as before. Being linked alone (sf_user_id) is not
 * enough: SellerQI fetches nothing for a moved customer until they say yes to the dashboard, so their events would wait
 * 12 hours for a file that never comes.
 * Read only while a hold is switched on, refreshed every 5 minutes; a failed read means "not linked" (no wait).
 */
import type mysql from 'mysql2/promise';
import { getMasterPool } from '../db/masterDb';
import { sharedHolds } from './sharedOrders';
import { logger } from './logger';

const TTL_MS = 5 * 60_000;
let cache: { at: number; ids: Set<number> } | null = null;

export function resetEsfLinkedCache(): void {
  cache = null;
}

export async function isEsfLinked(userId: number, pool: () => mysql.Pool = getMasterPool, now = Date.now()): Promise<boolean> {
  if (!sharedHolds().length) return false;
  if (!cache || now - cache.at >= TTL_MS) {
    try {
      const [rows] = await pool().execute<mysql.RowDataPacket[]>(
        `SELECT id FROM users
          WHERE COALESCE(data_only, 0) = 1
             OR (COALESCE(esf_served_at, 0) > 0 AND COALESCE(deleted_at, 0) = 0)`,
      );
      cache = { at: now, ids: new Set(rows.map((r) => Number(r.id))) };
    } catch (err) {
      logger.warn('Could not read eStore Factory links; no shared-file wait', { action: 'esf_linked', error: String(err) });
      cache = { at: now, ids: new Set() };
    }
  }
  return cache.ids.has(userId);
}
