import type { ResultSetHeader } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { userRepository } from '../repositories/user.repository.js';
import { logger } from '../utils/logger.js';

/**
 * Trims adv_applied_rule_logs, the one tenant table that grows without bound.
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
        const n = await this.purgeForTenant(tenant.db_name, days);
        totalDeleted += n;
        swept += 1;
        if (n > 0) {
          logger.info(`log-retention: removed ${n} rule logs older than ${days}d from ${tenant.db_name}`);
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
