/**
 * event-seeder.repository.ts
 *
 * Data-access layer for the event-seeder pipeline.
 *
 * • Reads `user_data_scheduler` config rows from the *tenant* DB.
 * • Checks which event dates already exist (idempotency guard).
 * • Bulk-inserts PENDING rows into `system_event_processes`.
 * • Re-syncs `users.pending_reports` on the *master* DB so the Python
 *   scheduler's `pending_reports > 0` gate opens on the next cycle.
 *
 * All heavy SQL is here; the service layer only contains business logic.
 */

import { sql } from 'drizzle-orm';
import { db } from '../config/db.js';
import { getTenantPool, evictTenantPool } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';
import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';

/** Returns true for errors that indicate the DB host is unreachable (not a code bug). */
function isInfraError(err: Error): boolean {
  return err.message.includes('ENOTFOUND') || err.message.includes('ECONNREFUSED');
}

// ── Types ─────────────────────────────────────────────────────────────────────

/** One row from user_data_scheduler — the config that drives what events to create. */
export interface SchedulerConfig {
  id:                             number;
  event_process_type:             string | null;
  event_type:                     string | null;   // e.g. 'Advertising Report'
  event_name:                     string | null;   // e.g. 'SP Campaigns'
  event_label:                    string | null;
  previous_days:                  number;          // historical backfill window
  previous_status:                string | null;   // 'active' to enable backfill
  update_daily_days:              number;          // rolling daily update window
  update_daily_status:            string | null;   // 'active' to enable
  request_delay:                  number;
  daily_frequency:                number;
  frequency_status:               string | null;
  daily_frequency_slots:          string | null;
  sync_process:                   string | null;
  is_dependent:                   number | null;
  marketplace:                    string | null;   // marketplace name (e.g. 'usa')
  marketplace_id:                 string | null;   // Amazon marketplace ID
  region:                         string | null;   // AWS region
  profile_id:                     string | null;   // Amazon advertising profile ID
  status:                         number;          // 1 = enabled
  groupby_days:                   number;
  current_day_hr_frequency:       number;
  current_day_delay_hr_frequency: number;
  last_execution_time:            string | null;
}

/**
 * A default row to be inserted into user_data_scheduler when a user first
 * connects an Amazon credential for a marketplace.
 */
export interface DefaultSchedulerConfigRow {
  event_type:           string;
  event_name:           string;
  marketplace_id:       string;
  marketplace?:         string | null;
  region?:              string | null;
  profile_id?:          string | null;
  /** Days to look back for rolling updates (default 3). */
  update_daily_days?:   number;
  /** 'active' to enable rolling window (default 'active'). */
  update_daily_status?: string;
  /** Days for historical backfill (default 0 = disabled). */
  previous_days?:       number;
  /** 'inactive' to disable backfill by default. */
  previous_status?:     string;
}

/** One row to be inserted into system_event_processes. */
export interface SeedEventRow {
  user_data_scheduler_id: number;
  event_date:             string;   // 'YYYY-MM-DD'
  event_name:             string;
  event_type:             string;
  event_details:          string;   // JSON string — Lambda reads this
  priority:               number;
  marketplace:            string;
  marketplace_id:         string;
  region:                 string;
  profile_id:             string;
  status:                 number;   // 1 so scheduler picks it up
}

// ── Repository ────────────────────────────────────────────────────────────────

export const eventSeederRepository = {

  /**
   * Fetch all active (status = 1) scheduler config rows from a tenant DB.
   * Returns an empty array on any error so the seeder can continue for
   * other users without crashing.
   */
  async getActiveConfigs(dbName: string): Promise<SchedulerConfig[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool
      .query<RowDataPacket[]>('SELECT * FROM user_data_scheduler WHERE status = 1')
      .catch(() => [[] as RowDataPacket[], null]);
    return rows as SchedulerConfig[];
  },

  /**
   * Given a scheduler config ID and a list of candidate dates, return the
   * subset of dates already covered by an existing event row.
   *
   * activeOnly = false (SP-API): blocks any non-permanently-failed row.
   *   Permanently-failed rows ARE re-seeded so transient errors don't block
   *   data forever.
   *
   * activeOnly = true (ADV): blocks in-flight rows (PENDING/IN_PROGRESS) and
   *   NO_DATA rows (Amazon said no data — re-seeding would just loop), plus
   *   permanently-failed rows (retry_count >= 3), so DONE dates get re-seeded
   *   daily for attribution window updates while unsupported/empty days stay
   *   blocked.
   *
   * Returns a Set<string> of 'YYYY-MM-DD' strings.
   */
  async getExistingEventDates(
    dbName: string,
    schedulerConfigId: number,
    dates: string[],
    // For advertising reports we only block dates that are actively in-flight
    // (PENDING / IN_PROGRESS) so DONE dates get re-seeded with fresh Amazon data.
    // For SP-API reports we keep the original strict behaviour.
    activeOnly = false,
  ): Promise<Set<string>> {
    if (!dates.length) return new Set();
    const pool = getTenantPool(dbName);
    const ph = dates.map(() => '?').join(',');

    // NO_DATA is also blocked for ADV: Amazon marks unsupported ad types (e.g. SD on
    // SP-only profiles) as NO_DATA in Phase 1. Without this, those dates would be
    // re-seeded every night and loop forever.
    const statusFilter = activeOnly
      ? `AND (event_status IN ('PENDING','IN_PROGRESS','NO_DATA') OR (event_status = 'FAILED' AND retry_count >= 3))`
      : `AND NOT (event_status = 'FAILED' AND retry_count >= 3)`;

    const [rows] = await pool
      .query<RowDataPacket[]>(
        `SELECT DATE_FORMAT(event_date, '%Y-%m-%d') AS d
         FROM   system_event_processes
         WHERE  user_data_scheduler_id = ?
           AND  event_date IN (${ph})
           ${statusFilter}`,
        [schedulerConfigId, ...dates],
      )
      .catch(() => [[] as RowDataPacket[], null]);

    return new Set((rows as RowDataPacket[]).map((r) => String(r['d'] ?? r['event_date']).slice(0, 10)));
  },

  /**
   * Bulk-insert PENDING event rows.
   * created_at / updated_at are stored as BigInt Unix timestamps (matching
   * the system_event_processes migration).
   *
   * Returns the number of rows actually written.
   * Fails gracefully — logs the error and returns 0.
   */
  async bulkInsertEvents(dbName: string, rows: SeedEventRow[]): Promise<number> {
    if (!rows.length) return 0;
    const pool = getTenantPool(dbName);
    const now  = Math.floor(Date.now() / 1000);

    // Flatten all row values into a single array for a multi-row INSERT
    const flat = rows.flatMap((r) => [
      r.user_data_scheduler_id,
      r.event_date,
      r.event_name,
      r.event_type,
      'PENDING',        // event_status
      r.event_details,
      r.priority,
      0,                // retry_count
      r.marketplace,
      r.marketplace_id,
      r.region,
      r.profile_id,
      r.status,         // 1 → scheduler picks it up
      now,              // created_at  (bigint unix)
      now,              // updated_at  (bigint unix)
    ]);

    const ph = rows.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',');

    const [result] = await pool
      .query<ResultSetHeader>(
        `INSERT INTO system_event_processes
           (user_data_scheduler_id, event_date, event_name, event_type,
            event_status, event_details, priority, retry_count,
            marketplace, marketplace_id, region, profile_id,
            status, created_at, updated_at)
         VALUES ${ph}`,
        flat,
      )
      .catch(async (err: Error) => {
        if (isInfraError(err)) {
          // Evict the dead pool so stale connections are released, then re-throw
          // so seedForUser()'s for-loop exits immediately instead of repeating
          // this error once per config row (which would produce 20+ ERROR logs
          // for a single unreachable tenant DB).
          await evictTenantPool(dbName);
          throw err;
        }
        logger.error('eventSeederRepository.bulkInsertEvents failed', {
          dbName,
          error: err.message,
        });
        return [{ affectedRows: 0 } as ResultSetHeader, null] as const;
      });

    return (result as ResultSetHeader)?.affectedRows ?? 0;
  },

  /**
   * Insert default `user_data_scheduler` config rows for a freshly-connected
   * Amazon marketplace credential.
   *
   * Idempotent — skips rows where the same (event_type, event_name, marketplace_id)
   * triple already exists, so calling this on re-connect never duplicates rows.
   *
   * @returns Number of rows actually inserted.
   */
  async insertDefaultSchedulerConfigs(
    dbName:  string,
    configs: DefaultSchedulerConfigRow[],
  ): Promise<number> {
    if (!configs.length) return 0;
    const pool = getTenantPool(dbName);
    const now  = Math.floor(Date.now() / 1000);

    // Fetch already-existing rows for this marketplace in one query.
    // Include profile_id so two Advertising-API profiles on the same marketplace
    // each get their own scheduler config rows (and their own 30-day backfill).
    const marketplaceId = configs[0]!.marketplace_id;
    const [existingRows] = await pool
      .query<RowDataPacket[]>(
        `SELECT event_type, event_name, profile_id FROM user_data_scheduler WHERE marketplace_id = ?`,
        [marketplaceId],
      )
      .catch(() => [[] as RowDataPacket[], null]);

    const existingSet = new Set(
      (existingRows as RowDataPacket[]).map(
        (r) => `${String(r['event_type'])}:${String(r['event_name'])}:${String(r['profile_id'] ?? '')}`,
      ),
    );

    const toInsert = configs.filter(
      (c) => !existingSet.has(`${c.event_type}:${c.event_name}:${String(c.profile_id ?? '')}`),
    );
    if (!toInsert.length) return 0;

    const ph   = toInsert.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',');
    const flat = toInsert.flatMap((c) => [
      null,                              // event_process_type
      c.event_type,
      c.event_name,
      null,                              // event_label
      c.previous_days        ?? 0,
      c.previous_status      ?? 'inactive',
      c.update_daily_days    ?? 3,
      c.update_daily_status  ?? 'active',
      c.marketplace          ?? null,
      c.marketplace_id,
      c.region               ?? null,
      c.profile_id           ?? null,
      now,                               // created_at
      now,                               // updated_at
    ]);

    const [result] = await pool
      .query<ResultSetHeader>(
        `INSERT INTO user_data_scheduler
           (event_process_type, event_type, event_name, event_label,
            previous_days, previous_status, update_daily_days, update_daily_status,
            marketplace, marketplace_id, region, profile_id,
            created_at, updated_at)
         VALUES ${ph}`,
        flat,
      )
      .catch((err: Error) => {
        logger.error('eventSeederRepository.insertDefaultSchedulerConfigs failed', {
          dbName,
          error: err.message,
        });
        return [{ affectedRows: 0 } as ResultSetHeader, null] as const;
      });

    return (result as ResultSetHeader)?.affectedRows ?? 0;
  },

  /**
   * Return a set of normalised (lowercase, underscores stripped) ad-type
   * strings for every campaign type found in `all_campaign_list` for the
   * given marketplace, e.g. {'sponsoredproducts','sponsoredbrands'}.
   *
   * Normalisation means both 'SPONSORED_DISPLAY' and 'sponsoredDisplay'
   * become 'sponsoreddisplay', so the comparison is format-agnostic.
   *
   * Returns an empty Set when the table has no rows yet (first onboarding
   * before the campaign-list sync has run).  Callers treat an empty result
   * as "allow all ad types" so the initial backfill is not blocked.
   */
  async getActiveCampaignAdTypes(
    dbName:        string,
    marketplaceId: string,
  ): Promise<Set<string>> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool
      .query<RowDataPacket[]>(
        `SELECT DISTINCT LOWER(REPLACE(ad_type, '_', '')) AS t
         FROM all_campaign_list
         WHERE marketplace_id = ?`,
        [marketplaceId],
      )
      .catch(() => [[] as RowDataPacket[], null]);
    return new Set((rows as RowDataPacket[]).map((r) => String(r['t'] ?? '')));
  },

  /**
   * Flip `previous_status` from 'active' → 'inactive' for all scheduler
   * configs in this tenant DB.
   *
   * Called after every `seedForUser` run so the 30-day historical backfill
   * only fires once (at onboarding).  Subsequent nightly runs use only the
   * `update_daily_days` rolling window.  Safe to call repeatedly — already-
   * inactive rows are untouched.
   */
  async deactivatePreviousStatus(dbName: string): Promise<void> {
    const pool = getTenantPool(dbName);
    const now  = Math.floor(Date.now() / 1000);
    await pool
      .query(
        `UPDATE user_data_scheduler
         SET    previous_status = 'inactive',
                updated_at      = ?
         WHERE  previous_status = 'active'`,
        [now],
      )
      .catch((err: Error) =>
        logger.warn('eventSeederRepository.deactivatePreviousStatus failed', {
          dbName, error: err.message,
        }),
      );
  },

  /**
   * Set `previous_status = 'active'` for every scheduler config row belonging
   * to the given marketplace / profile so the 30-day historical backfill fires
   * again on the NEXT `seedForUser` call.
   *
   * Called whenever a user connects (or re-connects) an Amazon credential so
   * every connect — not just the very first — triggers a 30-day backfill.
   *
   * For Advertising-API: pass a non-null `profileId` to scope the update to
   * that profile's rows only.
   * For SP-API: pass `profileId = null` to update rows where profile_id IS NULL.
   */
  async reactivateBackfillForProfile(
    dbName:        string,
    marketplaceId: string,
    profileId?:    string | null,
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    const now  = Math.floor(Date.now() / 1000);

    if (profileId) {
      await pool
        .query(
          `UPDATE user_data_scheduler
           SET    previous_status = 'active',
                  previous_days   = 30,
                  updated_at      = ?
           WHERE  marketplace_id = ?
             AND  profile_id = ?`,
          [now, marketplaceId, profileId],
        )
        .catch((err: Error) =>
          logger.warn('eventSeederRepository.reactivateBackfillForProfile failed', {
            dbName, marketplaceId, profileId, error: err.message,
          }),
        );
    } else {
      await pool
        .query(
          `UPDATE user_data_scheduler
           SET    previous_status = 'active',
                  previous_days   = 30,
                  updated_at      = ?
           WHERE  marketplace_id = ?
             AND  (profile_id IS NULL OR profile_id = '')`,
          [now, marketplaceId],
        )
        .catch((err: Error) =>
          logger.warn('eventSeederRepository.reactivateBackfillForProfile failed', {
            dbName, marketplaceId, error: err.message,
          }),
        );
    }
  },

  /**
   * Re-sync `users.pending_reports` on the master DB to the actual count of
   * PENDING + IN_PROGRESS events in the tenant DB.
   *
   * The Python scheduler's gate is `WHERE pending_reports > 0`, so this must
   * be called after every seeding pass that creates new events.
   * Non-fatal — Lambda sync is the authoritative fallback.
   */
  async syncPendingReportsCount(userId: string | number, dbName: string): Promise<void> {
    try {
      const pool = getTenantPool(dbName);
      const [rows] = await pool
        .query<RowDataPacket[]>(
          `SELECT COUNT(id) AS cnt
           FROM   system_event_processes
           WHERE  event_status IN ('PENDING', 'IN_PROGRESS')`,
        )
        .catch(() => [[] as RowDataPacket[], null]);

      const count = Number((rows as RowDataPacket[])[0]?.['cnt'] ?? 0);
      const now   = Math.floor(Date.now() / 1000);

      await db
        .execute(
          sql`UPDATE users
              SET pending_reports = ${count},
                  updated_at      = ${now}
              WHERE id = ${Number(userId)}`,
        )
        .catch(() => null);
    } catch {
      // Non-critical
    }
  },
};
