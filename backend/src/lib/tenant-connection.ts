import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from './tenant-db.js';
import { logger } from '../utils/logger.js';

/**
 * Which Amazon credentials a tenant currently has linked.
 *
 * `both` is the state the onboarding gate and every lifecycle email treat as
 * "connected": one API alone yields neither a dashboard nor a usable rule
 * engine, so a half-connected account is still a sales lead.
 */
export type TenantConnectionState = {
  spApi: boolean;
  advertisingApi: boolean;
  both: boolean;
};

/**
 * Reads the tenant's live credential set.
 *
 * Returns null — never a "disconnected" state — when the tenant DB cannot be
 * read. The daily ops digest turns a false negative into a wasted sales call
 * ("they never connected") so the two cases must stay distinguishable; callers
 * that only care about the happy path can collapse null themselves.
 */
export async function getTenantConnectionState(
  dbName: string | null | undefined,
): Promise<TenantConnectionState | null> {
  if (!dbName) return { spApi: false, advertisingApi: false, both: false };
  try {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT DISTINCT credential_type FROM user_credentials WHERE status = 1',
    );
    const types = new Set((rows as RowDataPacket[]).map((r) => String(r['credential_type'])));
    const spApi = types.has('SP-API');
    const advertisingApi = types.has('Advertising-API');
    return { spApi, advertisingApi, both: spApi && advertisingApi };
  } catch (err) {
    logger.warn(
      `tenant-connection: credential lookup failed for ${dbName}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}
