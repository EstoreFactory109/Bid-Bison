/**
 * sales-heatmap.service.ts : the day-parting page's "when do sales happen" highlight.
 * `GET /day-parting/sales-heatmap?marketplace_id=&campaign_ids=&days=`.
 *
 * Three sources, best first; the first with enough orders wins and is named in the answer:
 *   1. `ads`             : Amazon Marketing Stream, the chosen campaigns' own ad sales per hour
 *                          (7-day attribution). Only accounts on the stream, after 14 days of it.
 *   2. `orders_products` : the store's orders per hour, only the products those campaigns
 *                          advertise (sp_advertised_product_report).
 *   3. `orders_store`    : every order in the marketplace per hour.
 * Order times come from order_report_data.purchase_date (Amazon's timestamp, to the second).
 * Everything is bucketed in the marketplace's local time, the zone the schedule runs in.
 *
 * Read-only. The order sources follow the dashboard's Total Sales rules: cancelled orders and
 * lines left out, a line counted once however often it was re-fetched.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { userRepository } from '../repositories/user.repository.js';
import { TIMEZONE_BY_MARKETPLACE, currencySymbolFor } from '../utils/marketplace.data.js';
import { buildHeatmap, orderHourIso, type HeatPoint, type Heatmap } from '../utils/sales-heatmap.util.js';
import { logger } from '../utils/logger.js';

export type HeatSource = 'ads' | 'orders_products' | 'orders_store';

export interface SalesHeatmap extends Heatmap {
  source: HeatSource;
  timezone: string;
  currency: string;
  days: number;
  start_date: string;
  end_date: string;
  /** Distinct products the orders were limited to (orders_products only). */
  products: number;
}

export const DEFAULT_DAYS = 60;
export const MAX_DAYS = 90;
/** Stream data needed before the ads source is trusted. */
export const ADS_MIN_DAYS = 14;
const CACHE_MS = 30 * 60_000;
const cache = new Map<string, { at: number; value: SalesHeatmap }>();

const ymd = (d: Date): string => d.toISOString().slice(0, 10);

async function orderPoints(dbName: string, mkt: string, from: string, to: string, asins: string[] | null): Promise<HeatPoint[]> {
  const asinSql = asins ? 'AND asin IN (?)' : '';
  const params: unknown[] = [mkt, from, to];
  if (asins) params.push(asins);
  // Inner query: one row per order line per hour (duplicate re-fetches collapse), cancellations
  // dropped. Outer: per UTC hour as Amazon wrote it, with its offset kept for the conversion.
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT h, off, COUNT(DISTINCT amazon_order_id) AS orders, SUM(item_price) AS sales
       FROM (
         SELECT LEFT(purchase_date, 13) AS h, RIGHT(purchase_date, 6) AS off, amazon_order_id, sku,
                MAX(item_price) AS item_price
           FROM order_report_data
          WHERE marketplace_id = ? AND purchase_date_n BETWEEN ? AND ?
            AND COALESCE(order_status, '') NOT LIKE 'Cancel%'
            AND COALESCE(item_status, '')  NOT LIKE 'Cancel%'
            ${asinSql}
          GROUP BY h, off, amazon_order_id, sku
       ) l
      GROUP BY h, off`,
    params,
  );
  const out: HeatPoint[] = [];
  for (const r of rows) {
    const at = orderHourIso(String(r['h'] ?? ''), String(r['off'] ?? ''));
    if (at) out.push({ at, sales: Number(r['sales'] ?? 0), orders: Number(r['orders'] ?? 0) });
  }
  return out;
}

async function advertisedAsins(dbName: string, mkt: string, campaignIds: string[], from: string): Promise<string[]> {
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT DISTINCT advertised_asin AS asin FROM sp_advertised_product_report
      WHERE marketplace_id = ? AND campaign_id IN (?) AND report_date >= ?
        AND advertised_asin IS NOT NULL AND advertised_asin <> ''`,
    [mkt, campaignIds, from],
  ).catch(() => [[] as RowDataPacket[]] as const);
  return (rows as RowDataPacket[]).map((r) => String(r['asin']));
}

/**
 * Ad sales per UTC hour from the stream's conversion table only, summed over the campaigns in
 * SQL. The traffic table (spend, clicks) is left out on purpose: it holds a row per campaign
 * per hour (1.4M rows on a 584-campaign account) and reading it took 8+ seconds, for a
 * tooltip line. Conversion rows exist only for hours with a sale, so the stream counts as
 * long enough when the window holds ADS_MIN_DAYS days with rows.
 */
async function adsPoints(dbName: string, campaignIds: string[], days: number): Promise<HeatPoint[]> {
  if (!campaignIds.length) return [];
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT DATE_FORMAT(time_window_start, '%Y-%m-%d %H:00:00') AS h,
            SUM(attributed_sales_7d) AS sales, SUM(attributed_conversions_7d) AS orders
       FROM ams_sp_conversion_hourly
      WHERE campaign_id IN (?) AND time_window_start >= DATE_SUB(UTC_DATE(), INTERVAL ? DAY)
        AND time_window_start < UTC_DATE()
      GROUP BY h`,
    [campaignIds, days],
  ).catch(() => [[] as RowDataPacket[]] as const);
  const list = rows as RowDataPacket[];
  const dayCount = new Set(list.map((r) => String(r['h']).slice(0, 10))).size;
  if (dayCount < ADS_MIN_DAYS) return [];
  return list.map((r) => ({ at: String(r['h']), sales: Number(r['sales'] ?? 0), orders: Number(r['orders'] ?? 0) }));
}

export const salesHeatmapService = {
  async heatmap(
    userId: string,
    opts: { marketplaceId: string; campaignIds?: string[]; days?: number },
  ): Promise<SalesHeatmap> {
    const user = await userRepository.findById(userId);
    if (!user?.db_name) throw new Error('User database not configured. Please re-login.');
    const dbName = user.db_name;
    const mkt = opts.marketplaceId;
    const campaignIds = [...new Set((opts.campaignIds ?? []).map(String).filter(Boolean))].sort();
    const days = Math.min(MAX_DAYS, Math.max(14, Math.floor(Number(opts.days) || DEFAULT_DAYS)));

    const key = `${dbName}|${mkt}|${days}|${campaignIds.join(',')}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

    const timezone = TIMEZONE_BY_MARKETPLACE[mkt] ?? 'UTC';
    // Whole days only: today is still filling up and would make its hours look quiet.
    const end = new Date(Date.now() - 86_400_000);
    const start = new Date(end.getTime() - (days - 1) * 86_400_000);
    const from = ymd(start);
    const to = ymd(end);

    const finish = (source: HeatSource, map: Heatmap, products = 0): SalesHeatmap => {
      const value: SalesHeatmap = {
        ...map, source, timezone, currency: currencySymbolFor(mkt), days, start_date: from, end_date: to, products,
      };
      cache.set(key, { at: Date.now(), value });
      return value;
    };

    if (campaignIds.length) {
      const ads = buildHeatmap(await adsPoints(dbName, campaignIds, days), timezone);
      if (ads.enough) return finish('ads', ads);

      const asins = await advertisedAsins(dbName, mkt, campaignIds, from);
      if (asins.length) {
        const own = buildHeatmap(await orderPoints(dbName, mkt, from, to, asins), timezone);
        if (own.enough) return finish('orders_products', own, asins.length);
      }
    }

    let store: Heatmap;
    try {
      store = buildHeatmap(await orderPoints(dbName, mkt, from, to, null), timezone);
    } catch (err) {
      logger.warn(`sales-heatmap: orders unreadable db=${dbName} mkt=${mkt}: ${(err as Error).message}`);
      store = buildHeatmap([], timezone);
    }
    return finish('orders_store', store);
  },
};
