/**
 * Which users are linked to eStore Factory (users.sf_user_id set). Only those accounts can receive a shared report file,
 * so only their orders / listings events wait for one (sharedHolds); every other account asks Amazon at once, as before.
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
        "SELECT id FROM users WHERE sf_user_id IS NOT NULL AND sf_user_id <> ''",
      );
      cache = { at: now, ids: new Set(rows.map((r) => Number(r.id))) };
    } catch (err) {
      logger.warn('Could not read eStore Factory links; no shared-file wait', { action: 'esf_linked', error: String(err) });
      cache = { at: now, ids: new Set() };
    }
  }
  return cache.ids.has(userId);
}
