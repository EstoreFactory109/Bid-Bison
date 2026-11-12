/**
 * Pieces the requester and the downloader share. Each used to be copied into
 * both crons, and the copies had drifted (the downloader guarded a failed
 * throttle deferral, the requester did not).
 */
import mysql from 'mysql2/promise';
import { getMasterPool } from '../db/masterDb';
import {
  getUsersWithPendingReports, updateMasterPendingReports,
  getDistinctPendingProfiles, deferThrottledEvent, setEventPending,
} from '../db/queries';
import { ADVERTISING_REPORT, EventRow, ParsedEventDetails } from '../types';
import { logger } from '../utils/logger';
import { withWorkers } from '../utils/retry';
import { isRateLimited, SpRateLimitedError, MAX_THROTTLE_DEFERRALS } from '../utils/spRateLimiter';

// ─── Event selection ─────────────────────────────────────────────────────────

type EventGetter = (conn: mysql.Connection, eventType: string, limit: number, profileId?: string) => Promise<EventRow[]>;

/**
 * One tick's events of a type. Advertising quotas are per profile, so ADV takes
 * up to `limit` events for EACH profile with pending work; SP takes `limit` in all.
 */
export async function eventsForTick(
  conn: mysql.Connection,
  eventType: string,
  limit: number,
  getEvents: EventGetter,
): Promise<EventRow[]> {
  if (eventType !== ADVERTISING_REPORT) return getEvents(conn, eventType, limit);
  const profiles = await getDistinctPendingProfiles(conn, eventType);
  return (await Promise.all(profiles.map(p => getEvents(conn, eventType, limit, p)))).flat();
}

/** The ADV record type to request/save: the seeder may store is_search_term as 1, '1', true or 'true'. */
export function advRecordType(details: ParsedEventDetails): string {
  const isSearchTerm = details.is_search_term === true || details.is_search_term === 1
    || details.is_search_term === 'true' || details.is_search_term === '1';
  return isSearchTerm ? 'search_term' : details.record_type!;
}

// ─── Error-path writes ───────────────────────────────────────────────────────

/**
 * Run a status write on an error path. A DB error here is logged, not thrown,
 * so one event's failed bookkeeping cannot abort the rest of the seller's events.
 */
export async function guardedWrite(
  what: string,
  write: () => Promise<unknown>,
  meta: { userId: number; eventId: number },
): Promise<void> {
  try {
    await write();
  } catch (err) {
    logger.error(`Could not ${what}`, { ...meta, error: err instanceof Error ? err.message : String(err) });
  }
}

// ─── SP-API throttle deferral ────────────────────────────────────────────────

export interface SpThrottle {
  rl:         SpRateLimitedError | null;
  /** Amazon's own 429 (counted), not our limiter holding the call back. */
  fromAmazon: boolean;
  throttled:  number;
  /** false = past MAX_THROTTLE_DEFERRALS: the caller handles it as an ordinary failure. */
  deferred:   boolean;
}

/**
 * An SP-API throttle is not a failure. Amazon's 429 is counted on the event
 * (`details.throttled`) and the event goes back to PENDING with its details, no
 * retry spent; our own limiter's hold costs nothing (`resetToPending` puts an
 * event the caller set IN_PROGRESS back to PENDING). Returns null when `err` is
 * not a throttle. A failed deferral write is logged, never thrown.
 */
export async function deferSpThrottle(
  conn: mysql.Connection,
  err: unknown,
  eventId: number,
  details: ParsedEventDetails,
  opts: { userId: number; noteContext: string; resetToPending: boolean },
): Promise<SpThrottle | null> {
  if (!isRateLimited(err)) return null;
  const rl         = err instanceof SpRateLimitedError ? err : null;
  const fromAmazon = rl ? rl.fromAmazon : true;
  const throttled  = (Number(details.throttled) || 0) + (fromAmazon ? 1 : 0);
  if (throttled > MAX_THROTTLE_DEFERRALS) return { rl, fromAmazon, throttled, deferred: false };

  try {
    if (fromAmazon) {
      details.throttled = throttled;
      await deferThrottledEvent(conn, eventId, details,
        `throttled by Amazon (429) ${throttled}x${opts.noteContext}, waiting for quota`);
    } else if (opts.resetToPending) {
      await setEventPending(conn, eventId);
    }
  } catch (deferErr) {
    logger.error('Could not defer throttled event', { userId: opts.userId, eventId, error: String(deferErr) });
  }
  return { rl, fromAmazon, throttled, deferred: true };
}

// ─── Per-user dispatch ───────────────────────────────────────────────────────

/**
 * Every user with pending reports, `workers` at a time: run `processUser` on the
 * user's tenant DB and store the pending count it returns on the master row.
 * One user's failure is logged and never stops the others.
 */
export async function runForPendingUsers(opts: {
  name:    'Requester' | 'Downloader';
  action:  'requester' | 'downloader';
  workers: number;
  processUser: (userId: number, dbName: string, dbHost: string, dbUser: string, dbPass: string) => Promise<number>;
}): Promise<void> {
  const { name, action, workers, processUser } = opts;
  logger.info(`${name} cycle started`, { action: `${action}_start` });

  const masterPool = getMasterPool();
  let users: Awaited<ReturnType<typeof getUsersWithPendingReports>>;

  try {
    users = await getUsersWithPendingReports(masterPool);
  } catch (err) {
    logger.error('Failed to fetch users from master DB', {
      action: `${action}_start`, error: String(err),
    });
    return;
  }

  if (!users.length) {
    logger.info('No users with pending reports', { action: `${action}_start` });
    return;
  }

  const masterHost = process.env.DB_HOST     || '';
  const masterUser = process.env.DB_USER     || '';
  const masterPass = process.env.DB_PASSWORD || '';

  logger.info(`${name} dispatching workers`, {
    users: users.length, workers,
  });

  await withWorkers(users, workers, async (user) => {
    const dbHost = user.hostname || masterHost;
    const dbUser = user.username || masterUser;
    const dbPass = user.password || masterPass;

    try {
      const pendingCount = await processUser(
        user.id, user.db_name, dbHost, dbUser, dbPass,
      );
      await updateMasterPendingReports(masterPool, user.id, pendingCount);
    } catch (err) {
      logger.error(`${name} failed for user`, {
        userId: user.id, db: user.db_name, error: String(err),
      });
    }
  });

  logger.info(`${name} cycle complete`, { action: `${action}_done`, users: users.length });
}
