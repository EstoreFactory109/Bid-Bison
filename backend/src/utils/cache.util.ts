import { redisConnection } from '../queues/redis.js';
import { logger } from './logger.js';

const ADMIN_USERS_LIST_PREFIX = 'admin:users:list:';
const ADMIN_USERS_LIST_TTL    = 120; // seconds

/** Build a stable cache key from request query params. */
export function buildAdminUsersKey(params: Record<string, string | undefined>): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== '')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  return `${ADMIN_USERS_LIST_PREFIX}${parts || 'default'}`;
}

export async function getCached(key: string): Promise<unknown | null> {
  try {
    const val = await redisConnection.get(key);
    return val ? (JSON.parse(val) as unknown) : null;
  } catch {
    return null;
  }
}

export async function setCached(key: string, value: unknown, ttl = ADMIN_USERS_LIST_TTL): Promise<void> {
  try {
    await redisConnection.set(key, JSON.stringify(value), 'EX', ttl);
  } catch (err) {
    logger.warn(`Cache set failed for "${key}": ${err}`);
  }
}

/** Delete all admin user-list cache entries (call after any user mutation). */
export async function invalidateAdminUsersList(): Promise<void> {
  try {
    let cursor = '0';
    do {
      const [next, keys] = await redisConnection.scan(cursor, 'MATCH', `${ADMIN_USERS_LIST_PREFIX}*`, 'COUNT', '100');
      cursor = next;
      if (keys.length > 0) {
        await redisConnection.del(...(keys as [string, ...string[]]));
      }
    } while (cursor !== '0');
  } catch (err) {
    logger.warn(`Cache invalidation failed: ${err}`);
  }
}
