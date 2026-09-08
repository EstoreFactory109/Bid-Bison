import type { Pool, RowDataPacket } from 'mysql2/promise';
import { logger } from '../utils/logger.js';

// Pools for which the log schema has been ensured this process. Keyed by pool
// identity (getTenantPool caches one pool per tenant DB), so this runs at most
// once per tenant per process — mirrors the ensureCampaignIdentityIndex pattern
// in campaign-sync.worker.ts.
const ensuredPools = new WeakSet<Pool>();

/**
 * Bring an existing tenant's adv_applied_rule_logs up to what the writers expect,
 * immediately before the first write of the process.
 *
 * Two fixes, both of which the migration runner cannot make on its own:
 *
 *  1. `status` was historically typed int(default 0). The workers write
 *     'success' / 'dry_run' / 'failed' / 'skipped', which MySQL coerced to 0 — so
 *     the Applied/Test/Failed distinction was lost and the Rule Book log showed
 *     "0" for every row. The runner only ADDs missing columns, never MODIFYs a
 *     type, so the widen has to happen here.
 *
 *  2. `asin` is a newer column, needed by the inventory-guard rule (which acts on
 *     a product, not a keyword or target). The runner DOES add missing columns,
 *     but only when a tenant's migration set actually runs — and that happens at
 *     signup, not on deploy. Without this an existing tenant would reject EVERY
 *     insert from writeLog, silently losing the logs of every rule, not just the
 *     inventory guard's.
 *
 * Doing it here rather than in a startup backfill is what removes the race: the
 * check sits in front of the write itself, so no schedule can fire ahead of it.
 *
 * Idempotent, fully guarded and memoized per pool. A failure is logged and never
 * aborts the caller, and is deliberately left un-memoized so the next write
 * retries it.
 */
export async function ensureAppliedRuleLogSchema(pool: Pool): Promise<void> {
  if (ensuredPools.has(pool)) return;
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'adv_applied_rule_logs'
         AND COLUMN_NAME IN ('status', 'asin')`,
    );

    const byName = new Map(
      rows.map(r => [String(r['COLUMN_NAME']), String(r['DATA_TYPE'] ?? '').toLowerCase()]),
    );

    // An empty result means the table itself does not exist yet: a fresh tenant
    // gets both the VARCHAR status and the asin column straight from the Drizzle
    // migration, so there is nothing to repair.
    if (!byName.size) { ensuredPools.add(pool); return; }

    // Only alter when the column is still a numeric int type. 'varchar' (already
    // migrated) skips the ALTER.
    if ((byName.get('status') ?? '').includes('int')) {
      await pool.query(
        `ALTER TABLE adv_applied_rule_logs MODIFY COLUMN status VARCHAR(20) DEFAULT NULL`,
      );
      logger.info('applied-rule-log: migrated adv_applied_rule_logs.status int → VARCHAR(20)');
    }

    if (!byName.has('asin')) {
      await pool.query(
        `ALTER TABLE adv_applied_rule_logs ADD COLUMN asin VARCHAR(50) DEFAULT NULL`,
      );
      logger.info('applied-rule-log: added adv_applied_rule_logs.asin');
    }

    ensuredPools.add(pool);
  } catch (err) {
    logger.warn(
      `applied-rule-log: ensureAppliedRuleLogSchema failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    // Intentionally not memoized on failure — retried on the next write.
  }
}
