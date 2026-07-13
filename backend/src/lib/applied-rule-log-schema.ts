import type { Pool, RowDataPacket } from 'mysql2/promise';
import { logger } from '../utils/logger.js';

// Pools for which the status-column type has been ensured this process. Keyed by
// pool identity (getTenantPool caches one pool per tenant DB), so this runs at
// most once per tenant per process — mirrors the ensureCampaignIdentityIndex
// pattern in campaign-sync.worker.ts.
const ensuredPools = new WeakSet<Pool>();

/**
 * Ensure adv_applied_rule_logs.status is a string column on an existing tenant DB.
 *
 * The workers write 'success' / 'dry_run' / 'failed' into status, but the column
 * was historically typed int(default 0) — MySQL coerced those strings to 0, so the
 * Applied/Test/Failed distinction was lost (the Rule Book / AI Strategies logs
 * showed "0" for every row). The migration runner only ADDs missing columns and
 * never MODIFYs a column's type, so existing tenants need this explicit widen.
 *
 * Idempotent, fully guarded, and memoized per pool. A failure is logged and never
 * aborts the caller, and is left un-memoized so it is retried on the next write.
 * Existing rows (all 0) are left as-is — their original outcome cannot be recovered.
 */
export async function ensureAppliedRuleLogStatusType(pool: Pool): Promise<void> {
  if (ensuredPools.has(pool)) return;
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'adv_applied_rule_logs'
         AND COLUMN_NAME = 'status'`,
    );
    const dataType = rows.length ? String(rows[0]!['DATA_TYPE'] ?? '').toLowerCase() : '';
    // Only alter when the column exists and is still a numeric int type.
    // 'varchar' (already migrated) or '' (table not created yet — a fresh tenant
    // gets VARCHAR from the Drizzle migration) both skip the ALTER.
    if (dataType.includes('int')) {
      await pool.query(
        `ALTER TABLE adv_applied_rule_logs MODIFY COLUMN status VARCHAR(20) DEFAULT NULL`,
      );
      logger.info('applied-rule-log: migrated adv_applied_rule_logs.status int → VARCHAR(20)');
    }
    ensuredPools.add(pool);
  } catch (err) {
    logger.warn(
      `applied-rule-log: ensureAppliedRuleLogStatusType failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    // Intentionally not memoized on failure — retried on the next write.
  }
}
