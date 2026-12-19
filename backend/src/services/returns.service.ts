/**
 * FBA customer returns for B Mate (Aakaar list #63 / #64): which products come back most, how
 * often against what was sold, and why. Reads the tenant table fba_customer_returns that the
 * ts_pipeline fills from Amazon's returns report (one request per day, by return date).
 */
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { periodDays, type Period } from '../utils/period-compare.util.js';
import { summarizeReturns, type ReturnRow, type ReturnsSummary } from '../utils/returns.util.js';

export const RETURNS_EVENT = 'get_fba_fulfillment_customer_returns_data';
const MAX_PRODUCTS = 25;

export interface ReturnsCoverage {
  /** Days of the period the returns report was read for (a day with no returns is a read day with no rows). */
  days_read: number;
  days_in_period: number;
  data_through: string | null;
  note: string | null;
}

export type ReturnsResult =
  | { available: false; reason: string }
  | { available: true; period: Period; coverage: ReturnsCoverage; summary: ReturnsSummary; caveat: string };

const CAVEAT = 'Returns are counted on the day Amazon received them, against the units sold in the same period, so the rate is an approximation: a return usually belongs to an earlier sale.';

async function coverageOf(dbName: string, marketplaceId: string, per: Period): Promise<ReturnsCoverage> {
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT COUNT(DISTINCT event_date) AS days_read, DATE_FORMAT(MAX(event_date), '%Y-%m-%d') AS through
       FROM system_event_processes
      WHERE event_name = ? AND marketplace_id = ? AND event_status IN ('DONE', 'NO_DATA') AND event_date BETWEEN ? AND ?`,
    [RETURNS_EVENT, marketplaceId, per.from, per.to],
  );
  const r = rows[0] ?? {};
  const days_read = Number(r['days_read'] ?? 0);
  const days_in_period = periodDays(per);
  let note: string | null = null;
  if (days_read === 0) note = 'The returns report has not been read for this period yet, so no figure here means "no returns".';
  else if (days_read < days_in_period) note = `The returns report was read for ${days_read} of the ${days_in_period} days, so the counts can be low.`;
  return { days_read, days_in_period, data_through: r['through'] ? String(r['through']) : null, note };
}

export const returnsService = {
  /** Return counts, rates and reasons for a period; `asin` narrows it to one product. */
  async report(dbName: string, marketplaceId: string, per: Period, opts: { asin?: string; limit?: number } = {}): Promise<ReturnsResult> {
    const pool = getTenantPool(dbName);
    try {
      await pool.query('SELECT 1 FROM fba_customer_returns LIMIT 1');
    } catch {
      return { available: false, reason: 'Returns are not stored for this account yet (the report has not been set up for it).' };
    }
    const asin = opts.asin ? opts.asin.trim().toUpperCase() : '';
    const [rows, sold, coverage] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT UPPER(asin) AS asin, MAX(product_name) AS title, COALESCE(reason, '') AS reason,
                COALESCE(detailed_disposition, '') AS disposition, SUM(quantity) AS units
           FROM fba_customer_returns
          WHERE marketplace_id = ? AND return_date_n BETWEEN ? AND ? ${asin ? 'AND UPPER(asin) = ?' : ''}
          GROUP BY UPPER(asin), COALESCE(reason, ''), COALESCE(detailed_disposition, '')`,
        asin ? [marketplaceId, per.from, per.to, asin] : [marketplaceId, per.from, per.to],
      ).then((r) => r[0] as RowDataPacket[]),
      advertisingRepository.getOrderSalesByAsin(dbName, marketplaceId, per.from, per.to).catch(() => null),
      coverageOf(dbName, marketplaceId, per),
    ]);
    const returnRows: ReturnRow[] = rows.map((r) => ({
      asin: String(r['asin'] ?? ''), sku: null, title: r['title'] ? String(r['title']) : null,
      quantity: Number(r['units'] ?? 0), reason: String(r['reason'] ?? ''), disposition: String(r['disposition'] ?? ''),
    }));
    const unitsSold = sold ? new Map(sold.map((s) => [s.asin, s.units])) : null;
    // One product asked for: its sold count is that product's, not the account's.
    const soldFor = asin && unitsSold ? new Map([[asin, unitsSold.get(asin) ?? 0]]) : unitsSold;
    const summary = summarizeReturns(returnRows, soldFor, Math.min(opts.limit ?? 15, MAX_PRODUCTS));
    return { available: true, period: per, coverage, summary, caveat: CAVEAT };
  },
};
