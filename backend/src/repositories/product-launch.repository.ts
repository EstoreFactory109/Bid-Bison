import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { isNewLaunch, launchDates } from '../utils/product-launch.util.js';

export interface LaunchInfo { launched_at: string; is_new: boolean }

const marks = (n: number) => new Array(Math.max(n, 1)).fill('?').join(',');

export const productLaunchRepository = {
  /**
   * Launch day and "new" flag per ASIN (utils/product-launch.util.ts), for the given ASINs or
   * the whole marketplace. Never throws: a product with no readable date is simply not new.
   */
  async launchInfo(dbName: string, marketplaceId: string, asins?: string[]): Promise<Map<string, LaunchInfo>> {
    const list = asins ? [...new Set(asins.map((a) => String(a).toUpperCase()).filter(Boolean))] : null;
    if (list && !list.length) return new Map();
    const pool = getTenantPool(dbName);
    // A plain column match, not UPPER(col): the tenant tables are utf8mb4_unicode_ci, so it
    // matches the same rows whatever their case, and product_report_data can read just those
    // ASINs through an asin1 index. MySQL picks the marketplace_id index by itself for a
    // 20-ASIN page and reads the whole marketplace (94k rows, 0.17 s on account 192, against
    // 0.01 s), hence the hint; a missing index only makes MySQL ignore it.
    const asinFilter = (col: string) => (list ? ` AND ${col} IN (${marks(list.length)})` : '');
    const asinIndexHint = list
      ? '/*+ INDEX(product_report_data `idx-product_report_data-marketplace_asin1`, `idx-product_report_data-asin1`) */ '
      : '';
    const [[opens], [orders]] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT ${asinIndexHint}UPPER(asin1) AS asin, open_date FROM product_report_data
          WHERE marketplace_id = ? AND open_date IS NOT NULL AND open_date <> ''${asinFilter('asin1')}
          GROUP BY UPPER(asin1), open_date`,
        [marketplaceId, ...(list ?? [])],
      ),
      // Formatted in SQL: a DATE read through mysql2 is local midnight, a day early in UTC.
      pool.query<RowDataPacket[]>(
        `SELECT UPPER(asin) AS asin, DATE_FORMAT(MIN(purchase_date_n), '%Y-%m-%d') AS first_day FROM order_report_data
          WHERE marketplace_id = ? AND purchase_date_n IS NOT NULL${asinFilter('asin')}
          GROUP BY UPPER(asin)`,
        [marketplaceId, ...(list ?? [])],
      ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]),
    ]).catch(() => [[[] as RowDataPacket[]], [[] as RowDataPacket[]]] as unknown as [[RowDataPacket[]], [RowDataPacket[]]]);
    const first = new Map((orders as RowDataPacket[]).filter((r) => r['first_day']).map((r) => [String(r['asin']), String(r['first_day'])]));
    const days = launchDates((opens as RowDataPacket[]).map((r) => ({ asin: String(r['asin']), open_date: r['open_date'] })), first);
    const today = new Date().toISOString().slice(0, 10);
    return new Map([...days].map(([asin, day]) => [asin, { launched_at: day, is_new: isNewLaunch(day, today) }]));
  },
};
