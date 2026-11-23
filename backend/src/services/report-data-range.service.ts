/**
 * report-data-range.service.ts — the first and the last day the account has advertising
 * report data, so date pickers refuse days outside them: before the first nothing exists, and
 * after the last the reports have not landed yet (yesterday usually arrives during the day),
 * so a range ending there would read as low spend and sales against the Ads console.
 * Cached 10 minutes per tenant.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { requireTenantDbName } from '../repositories/tenant-lookup.repository.js';
import { TtlCache, noteIncomplete } from '../utils/memory-cache.util.js';
import { logger } from '../utils/logger.js';
import { REPORT_DAY_RANGE_BY_MARKETPLACE_SQL } from '../utils/report-day-sql.util.js';
import { addDays } from '../utils/time.util.js';

export interface ReportDataRange {
  /** Oldest report day across every marketplace, or null when there is no data yet. */
  from: string | null;
  /** Oldest report day per marketplace id. */
  by_marketplace: Record<string, string>;
  /** Last day whose reports have landed for every ad type still running, or null without data. */
  through: string | null;
  /** That last day per marketplace id. */
  through_by_marketplace: Record<string, string>;
}

/** An ad type (or marketplace) whose newest day is this far behind the others has stopped, not lagging. */
const STOPPED_AFTER_DAYS = 3;

const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/**
 * The newest day every still-active source has reached: the oldest of the newest days,
 * leaving out sources more than STOPPED_AFTER_DAYS behind the newest (an ad type the seller
 * stopped running must not hold the range back for ever).
 */
export function settledThrough(newestDays: string[]): string | null {
  const days = newestDays.filter(isDay).sort();
  if (!days.length) return null;
  const floor = addDays(days[days.length - 1]!, -STOPPED_AFTER_DAYS);
  return days.find((d) => d >= floor) ?? null;
}

const cache = new TtlCache<ReportDataRange>({ ttlMs: 10 * 60_000, maxEntries: 2000 });

/** Oldest day and settled newest day per marketplace and overall, from the per-table rows. */
export function dataRanges(rows: Record<string, unknown>[]): ReportDataRange {
  const by: Record<string, string> = {};
  const newest: Record<string, string[]> = {};
  for (const r of rows) {
    const mkt = String(r['marketplace_id'] ?? '');
    if (!mkt) continue;
    const d = r['d'];
    if (isDay(d) && (!by[mkt] || d < by[mkt])) by[mkt] = d;
    const t = r['t'];
    if (isDay(t)) (newest[mkt] ??= []).push(t);
  }
  const throughBy: Record<string, string> = {};
  for (const [mkt, days] of Object.entries(newest)) {
    const t = settledThrough(days);
    if (t) throughBy[mkt] = t;
  }
  const all = Object.values(by).sort();
  return {
    from: all[0] ?? null,
    by_marketplace: by,
    through: settledThrough(Object.values(throughBy)),
    through_by_marketplace: throughBy,
  };
}

export const reportDataRangeService = {
  async forUser(userId: string): Promise<ReportDataRange> {
    const dbName = await requireTenantDbName(userId);
    return cache.getOrLoad(dbName, async () => {
      try {
        const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(REPORT_DAY_RANGE_BY_MARKETPLACE_SQL);
        return dataRanges(rows);
      } catch (err) {
        // A report table not created yet (new tenant) or a DB hiccup: no lower limit, and not cached.
        logger.warn(`reportDataRange: could not read ${dbName}: ${err instanceof Error ? err.message : String(err)}`);
        noteIncomplete();
        return { from: null, by_marketplace: {}, through: null, through_by_marketplace: {} };
      }
    });
  },
};
