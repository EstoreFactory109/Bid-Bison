/**
 * report-data-range.service.ts — the first day the account has advertising report data, so
 * date pickers can refuse days before it (nothing exists there; an empty page would read as
 * "no sales"). Cached 10 minutes per tenant.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { requireTenantDbName } from '../repositories/tenant-lookup.repository.js';
import { TtlCache, noteIncomplete } from '../utils/memory-cache.util.js';
import { logger } from '../utils/logger.js';
import { OLDEST_REPORT_DAY_BY_MARKETPLACE_SQL } from '../utils/report-day-sql.util.js';

export interface ReportDataRange {
  /** Oldest report day across every marketplace, or null when there is no data yet. */
  from: string | null;
  /** Oldest report day per marketplace id. */
  by_marketplace: Record<string, string>;
}

const cache = new TtlCache<ReportDataRange>({ ttlMs: 10 * 60_000, maxEntries: 2000 });

/** Smallest day per marketplace from the per-table rows; '' and null days are ignored. */
export function oldestDays(rows: Record<string, unknown>[]): ReportDataRange {
  const by: Record<string, string> = {};
  for (const r of rows) {
    const mkt = String(r['marketplace_id'] ?? '');
    const d = String(r['d'] ?? '');
    if (!mkt || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    if (!by[mkt] || d < by[mkt]) by[mkt] = d;
  }
  const all = Object.values(by).sort();
  return { from: all[0] ?? null, by_marketplace: by };
}

export const reportDataRangeService = {
  async forUser(userId: string): Promise<ReportDataRange> {
    const dbName = await requireTenantDbName(userId);
    return cache.getOrLoad(dbName, async () => {
      try {
        const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(OLDEST_REPORT_DAY_BY_MARKETPLACE_SQL);
        return oldestDays(rows);
      } catch (err) {
        // A report table not created yet (new tenant) or a DB hiccup: no lower limit, and not cached.
        logger.warn(`reportDataRange: could not read ${dbName}: ${err instanceof Error ? err.message : String(err)}`);
        noteIncomplete();
        return { from: null, by_marketplace: {} };
      }
    });
  },
};
