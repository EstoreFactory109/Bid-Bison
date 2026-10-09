import type { ResultSetHeader } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { userRepository } from '../repositories/user.repository.js';
import { changeHistoryService } from './change-history.service.js';
import { logger } from '../utils/logger.js';

/**
 * The nightly tenant retention sweep. Two things per tenant, in one pass over the tenant
 * list so the connection churn is paid once:
 *
 *   1. adv_applied_rule_logs — rows deleted past LOG_RETENTION_DAYS (the original job,
 *      described below).
 *   2. autopilot_plans — the two large JSON blobs stripped past
 *      AUTOPILOT_BLOB_RETENTION_DAYS, rows kept. See purgeAutopilotBlobs.
 *   3. automation_change_summary — the weekly change-history rollup, run FIRST, because it
 *      summarises exactly the rows step 1 is about to delete.
 *
 * ── adv_applied_rule_logs, the table this service was written for ──
 *
 * The one tenant table that grew without bound.
 *
 * Every rule run appends a row per entity it touched, so a single bid rule on a large
 * account writes ~9,000 rows a day. The tenant this was written against reached 592,963
 * rows in 59 days, 96% of them from one rule — and with no index the log modal degraded
 * into an 87-second full scan that the proxy cut off as a failure.
 *
 * Indexes fixed the read. They do not fix the growth: nothing has ever deleted from this
 * table, so it only gets bigger, and every index on it gets bigger too. This is the other
 * half.
 *
 * WHY 60 DAYS
 * The logs answer "what did my rules do recently" — the Rule Book's log modal and the
 * action-log summary, both of which are read within days of a run, not months. Sixty days
 * is comfortably past any review window while keeping a typical tenant in the tens of
 * thousands of rows rather than the millions.
 */

/** Retention window. Rows dated before this many days ago are removed. */
export const LOG_RETENTION_DAYS = 60;

/**
 * How long an Autopilot plan keeps its full snapshot and raw model reply.
 *
 * Longer than the rule-log window because a plan is occasionally re-read to understand a
 * change weeks later, and because the row itself survives — only the bulky JSON is dropped.
 */
export const AUTOPILOT_BLOB_RETENTION_DAYS = 90;
export const AMS_RETENTION_DAYS = 90;

/**
 * Rows deleted per statement.
 *
 * Deleting 500k rows in one statement builds one enormous transaction and holds locks for
 * its duration, on a table the rule workers are still writing to. Chunking keeps each
 * transaction short and lets other writers through between them; the loop simply repeats
 * until a pass deletes less than a full chunk.
 */
const DELETE_CHUNK = 5_000;

/** Safety stop, so a mis-sized chunk or a clock problem cannot spin forever. */
const MAX_CHUNKS_PER_TENANT = 200;

export const logRetentionService = {
  /**
   * Deletes expired rule logs for one tenant, in chunks.
   *
   * `date` is the rule's own run date (a DATE column), not created_at: created_at is the
   * write time and can drift from the run it belongs to, while `date` is what the UI
   * filters and groups by. Using it means a retention boundary the user can predict from
   * what they see on screen.
   */
  async purgeForTenant(dbName: string, days = LOG_RETENTION_DAYS): Promise<number> {
    const pool = getTenantPool(dbName);
    let deleted = 0;

    for (let i = 0; i < MAX_CHUNKS_PER_TENANT; i++) {
      const [res] = await pool.query<ResultSetHeader>(
        `DELETE FROM adv_applied_rule_logs
          WHERE date < DATE_SUB(CURDATE(), INTERVAL ? DAY)
          LIMIT ?`,
        [days, DELETE_CHUNK],
      );

      const n = Number(res?.affectedRows ?? 0);
      deleted += n;
      // A short pass means the tail is reached; anything less than a full chunk cannot
      // be followed by more rows matching the same predicate.
      if (n < DELETE_CHUNK) break;
    }

    return deleted;
  },

  /**
   * Nightly sweep across every active tenant.
   *
   * One tenant's failure is logged and skipped rather than aborting the run: a tenant
   * whose database is unreachable tonight must not stop the other two hundred from being
   * trimmed. Nothing here is urgent enough to retry hard — a missed night simply deletes
   * a little more the next.
   */
  /**
   * Strips the two large JSON blobs from old Autopilot plans.
   *
   * `autopilot_plans.snapshot` holds every campaign's metrics for that run — a few hundred
   * kilobytes on a mid-size account, megabytes on a large one — and `raw_plan` the model's
   * full reply. One row per marketplace per week, forever, and nothing else deletes from
   * this table.
   *
   * The ROWS are kept: status, source, rejections, token counts and the master ids revert
   * needs are all small, and the plan history is the audit trail that answers "why did my
   * bids change". Only the two blobs go, and only once they are far past any window in
   * which someone would re-open the plan to review it. `validated_plan` stays for the same
   * reason — it is what the history screen renders, and it is a fraction of the size.
   */
  async purgeAutopilotBlobs(dbName: string, days = AUTOPILOT_BLOB_RETENTION_DAYS): Promise<number> {
    const pool = getTenantPool(dbName);
    const cutoff = Math.floor(Date.now() / 1000) - days * 86_400;

    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE autopilot_plans
          SET snapshot = NULL, raw_plan = NULL
        WHERE created_at < ?
          AND (snapshot IS NOT NULL OR raw_plan IS NOT NULL)
        LIMIT ?`,
      [cutoff, DELETE_CHUNK],
    ).catch(() => {
      // A tenant that predates Autopilot has no such table. That is expected, not a fault,
      // and must not abort the rule-log purge this sweep also performs.
      return [{ affectedRows: 0 } as ResultSetHeader, null] as [ResultSetHeader, null];
    });

    return Number(res?.affectedRows ?? 0);
  },

  /**
   * Trims the hourly Marketing Stream tables. The day-parting planner reads 28 days; 90 leaves
   * room for a pilot's comparison against daily reports. Tenants without the tables are skipped.
   */
  async purgeAmsHourly(dbName: string, days = AMS_RETENTION_DAYS): Promise<number> {
    const pool = getTenantPool(dbName);
    let deleted = 0;
    for (const table of ['ams_sp_traffic_hourly', 'ams_sp_conversion_hourly']) {
      for (let i = 0; i < MAX_CHUNKS_PER_TENANT; i++) {
        const [res] = await pool.query<ResultSetHeader>(
          `DELETE FROM ${table} WHERE time_window_start < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) LIMIT ?`,
          [days, DELETE_CHUNK],
        ).catch(() => [{ affectedRows: 0 } as ResultSetHeader, null] as [ResultSetHeader, null]);
        const n = Number(res?.affectedRows ?? 0);
        deleted += n;
        if (n < DELETE_CHUNK) break;
      }
    }
    return deleted;
  },

  async run(days = LOG_RETENTION_DAYS): Promise<void> {
    const tenants = await userRepository.findActiveWithDb().catch((err: unknown) => {
      logger.error(`log-retention: could not list tenants — ${(err as Error).message}`);
      return [] as Awaited<ReturnType<typeof userRepository.findActiveWithDb>>;
    });
    if (!tenants.length) return;

    let totalDeleted = 0;
    let swept = 0;
    let failed = 0;

    for (const tenant of tenants) {
      if (!tenant.db_name) continue;
      try {
        // BEFORE the purge, never after. The weekly summaries exist precisely to outlive
        // these rows, and rolling up after the delete would hand the rollup a window whose
        // oldest week had just been removed — the one week it was there to preserve.
        await changeHistoryService.rollupForTenant(tenant.db_name).catch((err: unknown) => {
          logger.warn(`log-retention: change-history rollup failed for ${tenant.db_name} — ${(err as Error).message}`);
          return 0;
        });

        const n = await this.purgeForTenant(tenant.db_name, days);
        totalDeleted += n;
        swept += 1;
        if (n > 0) {
          logger.info(`log-retention: removed ${n} rule logs older than ${days}d from ${tenant.db_name}`);
        }

        const amsRows = await this.purgeAmsHourly(tenant.db_name);
        if (amsRows > 0) {
          logger.info(`log-retention: removed ${amsRows} Marketing Stream rows from ${tenant.db_name}`);
        }

        const blobs = await this.purgeAutopilotBlobs(tenant.db_name);
        if (blobs > 0) {
          logger.info(`log-retention: stripped ${blobs} old Autopilot snapshot blob(s) from ${tenant.db_name}`);
        }
      } catch (err) {
        failed += 1;
        logger.warn(`log-retention: failed for ${tenant.db_name} — ${(err as Error).message}`);
      }
    }

    logger.info(
      `log-retention: swept ${swept}/${tenants.length} tenants, removed ${totalDeleted} rows` +
      (failed ? `, ${failed} failed` : ''),
    );
  },
};
