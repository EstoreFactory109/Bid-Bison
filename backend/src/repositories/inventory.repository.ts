/**
 * inventory.repository.ts: stock and units-sold readings per ASIN.
 *
 * Moved out of rule-evaluation.worker.ts (inventory guard) so B Mate can read the same
 * numbers without importing a worker module, which would start a BullMQ worker. The SQL
 * and the rules about which source to trust are unchanged.
 */
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { logger } from '../utils/logger.js';
import { computeDaysOfStock, type DailyUnitsRow, type SkuStock } from '../utils/inventory-guard.util.js';
import { LATEST_LISTING_SNAPSHOT_JOIN } from '../utils/product-alert.util.js';
// ymdOf: a DATE column (mysql2 Date) or string as YYYY-MM-DD; undefined when empty or invalid.
import { dateValueToYmd as ymdOf, shiftYmdUtc, todayYmd } from '../utils/time.util.js';
import { chunk as chunked } from '../utils/number.util.js';

const ASIN_QUERY_CHUNK = 500;

/** A stock figure and where it came from, or why there isn't one. */
/** `asOf`: the inventory snapshot's day (YYYY-MM-DD) when known, so an old figure can be flagged. */
/**
 * `receiving`: units of an inbound shipment Amazon is receiving now (MYI
 * `afn_inbound_receiving_quantity`), set only when above 0 and only on a Manage Inventory
 * reading (the AFN report has no such column). NOT part of `qty`: the stock rule may count it
 * to delay a pause, never to resume.
 */
/** `asOfAt`: when that inventory report was saved (Unix seconds, the oldest SKU row of the ASIN), for "stock as of". */
export type StockReading = { qty: number; source: string; asOf?: string | null; asOfAt?: number | null; receiving?: number };

/** `{ asOfAt }` from a row's `as_of_at` (Unix seconds), or nothing when it is not known. */
const asOfAtOf = (raw: unknown): { asOfAt?: number } => {
  const n = Number(raw);
  return raw != null && Number.isFinite(n) && n > 0 ? { asOfAt: n } : {};
};

/** A Manage Inventory (MYI) row older than this many days gives way to the AFN report. */
export const MYI_FRESH_DAYS = 3;

/**
 * Current fulfillable units per ASIN, and which report said so.
 *
 * ORDER MATTERS, and it is the opposite of what it looks like it should be.
 *
 * fba_fulfilled_inventory is read FIRST because it is the report itself: a row
 * there is Amazon's own count, and a 0 in it genuinely means nothing is
 * fulfillable. product_report_data.stock_quantity is a derived copy — the
 * merchant-listings save writes it for seller-fulfilled SKUs, and
 * syncFbaStockAfterReport overlays it for FBA SKUs — and it carries a trap:
 * the column is `int DEFAULT 0`, so an FBA row whose overlay has not run yet
 * reads 0 while the product is fully stocked.
 *
 * Acting on that 0 would pause the ads of a product that has plenty of stock,
 * which is the worst thing this rule could do. So an FBA row is trusted only when
 * its stock_quantity is POSITIVE (the overlay demonstrably ran); an FBA 0 or NULL
 * is reported as unknown, and the caller then leaves the product alone and says
 * why in the log. A merchant-fulfilled 0 is trusted, because for those rows the
 * quantity is written directly from the listings report.
 *
 * Several SKUs of one ASIN are summed, and the sum is only offered when EVERY one
 * of them was trustworthy — half a figure is not a figure.
 *
 * Of the two FBA reports, the Manage Inventory (MYI) one is read first while it is fresh
 * (MYI_FRESH_DAYS): it is the count Seller Central shows for this marketplace. The AFN report's
 * "Quantity Available" ran at twice that for about 100 UK SKUs of That Mouse (Nov 2026, raw
 * report checked: one row per SKU, Amazon's own figure), so the stock rule and B Mate read
 * 88 units where Seller Central showed 46. On US accounts the two agree. AFN stays the
 * fallback when MYI is missing or stale.
 */
export async function loadStockByAsin(
  pool: Pool,
  marketplaceId: string,
  asins: string[],
): Promise<{ stock: Map<string, StockReading>; unknown: Map<string, string> }> {
  const stock = new Map<string, StockReading>();
  const unknown = new Map<string, string>();

  for (const batch of chunked(asins, ASIN_QUERY_CHUNK)) {
    // 1. The FBA Manage Inventory report (MYI), the latest row per SKU: the marketplace's own
    //    fulfillable count, where 0 means 0 (see the note above). Used first while fresh.
    const myi = new Map<string, StockReading>();
    for (const [, r] of await readFbaReport(pool, 'myi', marketplaceId, batch, 'asin')) myi.set(r.asin, r.reading);
    const freshFrom = shiftYmdUtc(todayYmd(), -MYI_FRESH_DAYS);
    for (const [asin, reading] of myi) if (reading.asOf && reading.asOf >= freshFrom) stock.set(asin, reading);

    // 1b. The FBA inventory report (AFN), for products MYI has no fresh row for. Amazon's own
    //     count too, where 0 means 0.
    const afnWanted = batch.filter(a => !stock.has(a));
    for (const [, r] of await readFbaReport(pool, 'afn', marketplaceId, afnWanted, 'asin')) stock.set(r.asin, r.reading);

    // 1c. An older MYI row, for products neither report above covered. Still Amazon's own count,
    //     read before the listings, whose FBA 0 cannot be trusted: That Mouse's AFN report was
    //     once saved without SKUs or quantities, so every product fell through to the listings
    //     and its sold-out products were never paused.
    for (const a of batch) if (!stock.has(a) && myi.has(a)) stock.set(a, myi.get(a)!);

    // 2. Whatever is left: the listings table, one row per SKU, with the channel
    //    so an untrustworthy FBA zero can be told from a real merchant zero.
    const missing = batch.filter(a => !stock.has(a));
    if (!missing.length) continue;

    const [listingRows] = await pool.query<RowDataPacket[]>(
      `SELECT p.asin1 AS asin, p.stock_quantity AS qty, p.fulfillment_channel AS channel
       FROM product_report_data p
       JOIN (
         SELECT seller_sku, MAX(id) AS max_id
         FROM product_report_data
         WHERE marketplace_id = ? AND seller_sku IS NOT NULL AND seller_sku <> ''
         GROUP BY seller_sku
       ) latest ON latest.max_id = p.id
       WHERE p.marketplace_id = ? AND p.asin1 IN (${missing.map(() => '?').join(',')})`,
      [marketplaceId, marketplaceId, ...missing],
    ).catch((err) => {
      logger.warn(`rule-eval: inventory guard stock query (product_report_data) failed: ${err instanceof Error ? err.message : String(err)}`);
      return [[] as RowDataPacket[], null];
    });

    const perAsin = new Map<string, { total: number; trusted: boolean; sawFbaZero: boolean; rows: number }>();
    for (const r of listingRows as RowDataPacket[]) {
      const asin = String(r['asin'] ?? '').toUpperCase();
      if (!asin) continue;
      const raw = r['qty'];
      const qty = raw === null || raw === undefined ? null : Number(raw);
      const isFba = String(r['channel'] ?? '').toUpperCase().startsWith('AMAZON');

      const entry = perAsin.get(asin) ?? { total: 0, trusted: true, sawFbaZero: false, rows: 0 };
      entry.rows++;

      if (qty === null || !Number.isFinite(qty)) {
        entry.trusted = false;
      } else if (isFba && qty <= 0) {
        // The default-0 trap. Not read as "out of stock".
        entry.trusted = false;
        entry.sawFbaZero = true;
      } else {
        entry.total += qty;
      }
      perAsin.set(asin, entry);
    }

    for (const [asin, entry] of perAsin) {
      if (entry.trusted) {
        stock.set(asin, { qty: entry.total, source: 'listings report' });
      } else {
        unknown.set(
          asin,
          entry.sawFbaZero
            ? 'the FBA inventory report has no row for this product, and its listing shows 0, which is also what an un-synced FBA listing shows, so it is not read as out of stock'
            : 'the FBA inventory report has no row for this product and its listing carries no stock figure',
        );
      }
    }

    for (const asin of missing) {
      if (!stock.has(asin) && !unknown.has(asin)) {
        unknown.set(asin, 'neither the FBA inventory report nor the listings report has a row for this product');
      }
    }
  }

  return { stock, unknown };
}

/** The two FBA inventory reports, read the same way (latest row per SKU). */
const FBA_REPORTS = {
  myi: {
    table: 'get_fba_myi_all_inventory_data',
    source: 'FBA Manage Inventory report',
    extra: `, SUM(COALESCE(i.afn_inbound_receiving_quantity, 0)) AS receiving,
              DATE_FORMAT(FROM_UNIXTIME(MIN(i.created_at)), '%Y-%m-%d') AS as_of, MIN(i.created_at) AS as_of_at`,
  },
  afn: {
    table: 'fba_fulfilled_inventory',
    source: 'FBA inventory report',
    extra: `, MIN(LEFT(i.snapshot_date, 10)) AS as_of, MIN(i.created_at) AS as_of_at`,
  },
} as const;

/**
 * Fulfillable units from one FBA inventory report, the latest row per SKU, summed per ASIN
 * (`by` 'asin', keyed by ASIN) or kept per SKU (`by` 'sku', keyed by upper-cased SKU). Amazon's
 * own count, where 0 means 0. A failed read is logged and reads as no rows.
 */
async function readFbaReport(
  pool: Pool,
  report: keyof typeof FBA_REPORTS,
  marketplaceId: string,
  asins: string[],
  by: 'asin' | 'sku',
): Promise<Map<string, { asin: string; sku: string; reading: StockReading }>> {
  const out = new Map<string, { asin: string; sku: string; reading: StockReading }>();
  if (!asins.length) return out;
  const { table, source, extra } = FBA_REPORTS[report];
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT i.asin AS asin, ${by === 'sku' ? 'i.sku' : "''"} AS sku, SUM(i.afn_fulfillable_quantity) AS stock${extra}
       FROM ${table} i
       JOIN (
         SELECT sku, MAX(id) AS max_id
         FROM ${table}
         WHERE marketplace_id = ? AND sku IS NOT NULL AND sku <> ''
         GROUP BY sku
       ) latest ON latest.max_id = i.id
       WHERE i.marketplace_id = ? AND i.asin IN (${asins.map(() => '?').join(',')})
       GROUP BY i.asin${by === 'sku' ? ', i.sku' : ''}`,
    [marketplaceId, marketplaceId, ...asins],
  ).catch((err) => {
    logger.warn(`rule-eval: inventory guard stock query (${table}) failed: ${err instanceof Error ? err.message : String(err)}`);
    return [[] as RowDataPacket[], null];
  });
  for (const r of rows as RowDataPacket[]) {
    const asin = String(r['asin'] ?? '').toUpperCase();
    const sku = String(r['sku'] ?? '').trim();
    if (!asin || (by === 'sku' && !sku) || r['stock'] === null || r['stock'] === undefined) continue;
    const receiving = Number(r['receiving']);
    out.set(by === 'sku' ? sku.toUpperCase() : asin, {
      asin, sku,
      reading: {
        qty: Number(r['stock']), source,
        asOf: report === 'myi' ? (r['as_of'] ? String(r['as_of']) : null) : (ymdOf(r['as_of']) ?? null),
        ...asOfAtOf(r['as_of_at']),
        ...(report === 'myi' && Number.isFinite(receiving) && receiving > 0 ? { receiving } : {}),
      },
    });
  }
  return out;
}

/**
 * Stock of every SKU (offer) of these ASINs, keyed by ASIN.
 *
 * One ASIN can be sold as several offers, e.g. an FBA SKU and a merchant-fulfilled (FBM) SKU.
 * `loadStockByAsin` reads the FBA reports for the whole ASIN, so an FBA SKU at 0 read as the
 * product being out of stock while its FBM offer had 13 to sell, and the stock rule paused the
 * FBM ad (That Mouse UK, Dec 2026). Here each SKU keeps its own figure:
 *   - FBA SKU: the FBA reports in the same order as `loadStockByAsin` (fresh MYI, AFN, older
 *     MYI), else a POSITIVE listing figure (the FBA overlay ran), else unknown (`qty` null);
 *   - FBM SKU: its quantity in the latest listings snapshot when the listing is Active (0 when
 *     it is not Active: it cannot sell); a missing figure is unknown.
 * SKUs are those of the latest listings snapshot, plus any SKU in the FBA reports. A read that
 * fails reads as no SKUs, never as 0.
 */
export async function loadSkuStock(
  pool: Pool,
  marketplaceId: string,
  asins: string[],
): Promise<Map<string, SkuStock[]>> {
  const out = new Map<string, SkuStock[]>();
  const freshFrom = shiftYmdUtc(todayYmd(), -MYI_FRESH_DAYS);

  for (const batch of chunked(asins, ASIN_QUERY_CHUNK)) {
    const [listingRows] = await pool.query<RowDataPacket[]>(
      `SELECT p.asin1 AS asin, p.seller_sku AS sku, p.fulfillment_channel AS channel, p.status AS status,
              COALESCE(p.stock_quantity, p.quantity) AS qty
         FROM product_report_data p
         ${LATEST_LISTING_SNAPSHOT_JOIN}
        WHERE p.marketplace_id = ? AND p.asin1 IN (${batch.map(() => '?').join(',')})`,
      [marketplaceId, marketplaceId, marketplaceId, ...batch],
    ).catch((err) => {
      logger.warn(`rule-eval: inventory guard SKU stock query (product_report_data) failed: ${err instanceof Error ? err.message : String(err)}`);
      return [[] as RowDataPacket[], null];
    });
    const [myi, afn] = await Promise.all([
      readFbaReport(pool, 'myi', marketplaceId, batch, 'sku'),
      readFbaReport(pool, 'afn', marketplaceId, batch, 'sku'),
    ]);

    const skus = new Map<string, SkuStock & { asin: string }>();
    for (const r of listingRows as RowDataPacket[]) {
      const asin = String(r['asin'] ?? '').toUpperCase();
      const sku = String(r['sku'] ?? '').trim();
      if (!asin || !sku) continue;
      const fba = String(r['channel'] ?? '').toUpperCase().startsWith('AMAZON');
      const raw = r['qty'];
      const qty = raw === null || raw === undefined || !Number.isFinite(Number(raw)) ? null : Number(raw);
      const key = sku.toUpperCase();
      const myiRow = myi.get(key)?.reading;
      const fbaReading = (myiRow?.asOf && myiRow.asOf >= freshFrom ? myiRow : undefined) ?? afn.get(key)?.reading ?? myiRow;
      if (fba) {
        skus.set(key, fbaReading
          ? { asin, sku, channel: 'FBA', ...fbaReading }
          : qty !== null && qty > 0
            ? { asin, sku, channel: 'FBA', qty, source: 'listings report' }
            : { asin, sku, channel: 'FBA', qty: null, source: 'no FBA inventory report row, and a listing 0 is not trusted for FBA' });
      } else {
        const active = String(r['status'] ?? '').trim().toLowerCase() === 'active';
        skus.set(key, !active
          ? { asin, sku, channel: 'FBM', qty: 0, source: 'listings report, listing not Active' }
          : qty === null
            ? { asin, sku, channel: 'FBM', qty: null, source: 'its listing carries no quantity' }
            : { asin, sku, channel: 'FBM', qty, source: 'listings report' });
      }
    }
    // FBA SKUs the listings snapshot does not hold (a listing removed, or the snapshot behind).
    for (const [key, r] of [...myi, ...afn]) {
      if (skus.has(key)) continue;
      const myiRow = myi.get(key)?.reading;
      const reading = (myiRow?.asOf && myiRow.asOf >= freshFrom ? myiRow : undefined) ?? afn.get(key)?.reading ?? myiRow ?? r.reading;
      skus.set(key, { asin: r.asin, sku: r.sku, channel: 'FBA', ...reading });
    }

    for (const { asin, ...s } of skus.values()) {
      const list = out.get(asin);
      if (list) list.push(s); else out.set(asin, [s]);
    }
  }
  return out;
}

/**
 * Units ordered per ASIN per day over the window, plus what the table actually held.
 *
 * MAX(units_ordered) per (asin, date), never SUM: fba_sales_and_traffic_report has
 * no unique key on that pair, its saver deletes only by system_event_process_id,
 * and the daily job re-fetches a rolling multi-day window — so the same day really
 * does sit in the table several times. Summing the copies would multiply demand,
 * inflate the sales rate, and delay every pause past the stockout it exists to
 * prevent.
 *
 * MATCHED ON child_asin OR parent_asin. The report is requested at SKU
 * granularity, so a row's child_asin is the specific ASIN — which is what an ad
 * normally advertises. But an ad placed on a PARENT asin has no child row of its
 * own: its demand is the sum of its children, and matching only on child_asin
 * found nothing for it at all. Child rows win where they exist; the parent sum is
 * the fallback, so a variation is never counted twice.
 *
 * FALLS BACK TO order_report_data. The sales & traffic report is the metric the
 * feature was specified against — Amazon's own daily units-ordered rollup — but it
 * is not always there: a tenant can have a full advertising history and an empty
 * fba_sales_and_traffic_report, which leaves the guard unable to judge anything.
 * The all-orders flat file carries asin, quantity and purchase date, so units per
 * ASIN per day is a straight aggregation of it, and it is the same table the
 * dashboard already trusts for total sales and TACoS. Cancelled lines are excluded:
 * a cancelled order consumes no stock, so counting it would overstate demand.
 *
 * One source per ASIN, never merged — child rows, then parent rows, then orders —
 * so nothing is ever counted twice.
 *
 * The returned `diagnostics` exist because "no sales rows" is the single most
 * common reason this rule does nothing, and the causes — an empty table, a window
 * past the end of the data, and an ASIN key that does not match — are
 * indistinguishable from the outside.
 */
/** Sales & traffic this many days behind the window's end is treated as no longer arriving. */
export const SALES_TRAFFIC_STALE_DAYS = 4;

function shiftYmd(ymd: string, days: number): string {
  const d = new Date(`${String(ymd).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Every YYYY-MM-DD from `from` to `to`, inclusive (at most 400 days). */
function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = shiftYmd(d, 1)) out.push(d);
  return out;
}

export async function loadDailyUnitsByAsin(
  pool: Pool,
  marketplaceId: string,
  asins: string[],
  start: string,
  end: string,
): Promise<{
  units: Map<string, DailyUnitsRow[]>;
  sources: Map<string, string>;
  /**
   * The days in the window each source actually holds rows for (any product). A day missing
   * here is a gap (a report that failed or has not arrived), not a day with no sales: it must
   * not be counted as zero, or demand is understated and nothing is ever paused.
   */
  coveredDates: { salesTraffic: Set<string>; orders: Set<string> };
  diagnostics: {
    rowsInWindow: number; latestDate: string | null;
    matchedByChild: number; matchedByParent: number; matchedByOrders: number;
    ordersLatestDate: string | null;
  };
}> {
  const byChild = new Map<string, Map<string, number>>();
  const byParent = new Map<string, Map<string, number>>();
  const byOrders = new Map<string, Map<string, number>>();
  let rowsInWindow = 0;

  const add = (into: Map<string, Map<string, number>>, asin: string, date: string, units: number, sum: boolean) => {
    if (!asin || !date) return;
    let dates = into.get(asin);
    if (!dates) { dates = new Map(); into.set(asin, dates); }
    const seen = dates.get(date);
    // Child rows are de-duplicated (keep the largest); parent rows are summed,
    // because several children legitimately contribute to one parent-day.
    if (seen === undefined) dates.set(date, units);
    else dates.set(date, sum ? seen + units : Math.max(seen, units));
  };

  // How current the sales & traffic table is. When it has stopped arriving (Amazon refusing
  // the report, e.g. the Brand Analytics role missing, 403 every day) its last weeks would
  // read as zero sales and overstate days of stock, so every ASIN uses the orders report.
  const [freshRows] = await pool.query<RowDataPacket[]>(
    `SELECT MAX(date) AS latest FROM fba_sales_and_traffic_report WHERE marketplace_id = ?`,
    [marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null]);
  const latestDate = ymdOf((freshRows as RowDataPacket[])[0]?.['latest']) ?? null;
  const salesTrafficStale = latestDate != null && latestDate < shiftYmd(end, -SALES_TRAFFIC_STALE_DAYS);

  for (const batch of salesTrafficStale ? [] : chunked(asins, ASIN_QUERY_CHUNK)) {
    const holes = batch.map(() => '?').join(',');
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT child_asin, parent_asin,
              DATE_FORMAT(date, '%Y-%m-%d') AS d,
              MAX(units_ordered) AS units
       FROM fba_sales_and_traffic_report
       WHERE marketplace_id = ? AND date BETWEEN ? AND ?
         AND (child_asin IN (${holes}) OR parent_asin IN (${holes}))
       GROUP BY child_asin, parent_asin, date`,
      [marketplaceId, start, end, ...batch, ...batch],
    ).catch((err) => {
      logger.warn(`rule-eval: inventory guard sales query failed: ${err instanceof Error ? err.message : String(err)}`);
      return [[] as RowDataPacket[], null];
    });

    const wanted = new Set(batch);
    for (const r of rows as RowDataPacket[]) {
      rowsInWindow++;
      const date = String(r['d'] ?? '');
      const units = Number(r['units'] ?? 0);
      const child = String(r['child_asin'] ?? '').trim().toUpperCase();
      const parent = String(r['parent_asin'] ?? '').trim().toUpperCase();

      if (child && wanted.has(child)) add(byChild, child, date, units, false);
      // A row counts towards its parent only when the parent is the ASIN being
      // watched AND is not the child itself (single-variation products repeat it).
      if (parent && wanted.has(parent) && parent !== child) add(byParent, parent, date, units, true);
    }
  }

  // Only the ASINs the sales & traffic report could not account for are looked up
  // in the orders report, so an account with a healthy report pays nothing for the
  // fallback existing.
  const stillMissing = asins.filter(a => !byChild.get(a)?.size && !byParent.get(a)?.size);
  if (stillMissing.length) {
    for (const batch of chunked(stillMissing, ASIN_QUERY_CHUNK)) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT asin,
                DATE_FORMAT(purchase_date_n, '%Y-%m-%d') AS d,
                SUM(quantity) AS units
         FROM order_report_data
         WHERE marketplace_id = ? AND purchase_date_n BETWEEN ? AND ?
           AND asin IN (${batch.map(() => '?').join(',')})
           AND COALESCE(order_status, '') NOT LIKE 'Cancel%'
         GROUP BY asin, purchase_date_n`,
        [marketplaceId, start, end, ...batch],
      ).catch((err) => {
        logger.warn(`rule-eval: inventory guard orders-fallback query failed: ${err instanceof Error ? err.message : String(err)}`);
        return [[] as RowDataPacket[], null];
      });

      for (const r of rows as RowDataPacket[]) {
        const asin = String(r['asin'] ?? '').trim().toUpperCase();
        const date = String(r['d'] ?? '');
        if (!asin || !date) continue;
        // Already one row per (asin, date) from the GROUP BY, so it is set, not summed.
        let dates = byOrders.get(asin);
        if (!dates) { dates = new Map(); byOrders.set(asin, dates); }
        dates.set(date, Number(r['units'] ?? 0));
      }
    }
  }

  const units = new Map<string, DailyUnitsRow[]>();
  const sources = new Map<string, string>();
  let matchedByChild = 0;
  let matchedByParent = 0;
  let matchedByOrders = 0;

  const take = (asin: string, dates: Map<string, number>, source: string) => {
    units.set(asin, [...dates].map(([date, u]) => ({ date, units: u })));
    sources.set(asin, source);
  };

  for (const asin of asins) {
    const child = byChild.get(asin);
    if (child?.size) { matchedByChild++; take(asin, child, 'sales & traffic report'); continue; }

    const parent = byParent.get(asin);
    if (parent?.size) { matchedByParent++; take(asin, parent, 'sales & traffic report (parent ASIN)'); continue; }

    const orders = byOrders.get(asin);
    if (orders?.size) { matchedByOrders++; take(asin, orders, 'orders report'); }
  }

  // `latestDate` (read above) is how current the table is, independent of the window: this
  // is what tells a lagging report pipeline from an ASIN key that simply does not match.
  const [orderFresh] = await pool.query<RowDataPacket[]>(
    `SELECT MAX(purchase_date_n) AS latest FROM order_report_data WHERE marketplace_id = ?`,
    [marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null]);
  const ordersLatestDate = ymdOf((orderFresh as RowDataPacket[])[0]?.['latest']) ?? null;

  const coveredDates = { salesTraffic: new Set<string>(), orders: new Set<string>() };
  const [stDays] = await pool.query<RowDataPacket[]>(
    `SELECT DISTINCT DATE_FORMAT(date, '%Y-%m-%d') AS d FROM fba_sales_and_traffic_report
      WHERE marketplace_id = ? AND date BETWEEN ? AND ?`,
    [marketplaceId, start, end],
  ).catch(() => [[] as RowDataPacket[], null]);
  for (const r of stDays as RowDataPacket[]) if (r['d']) coveredDates.salesTraffic.add(String(r['d']));
  const [orderDays] = await pool.query<RowDataPacket[]>(
    `SELECT DISTINCT DATE_FORMAT(purchase_date_n, '%Y-%m-%d') AS d FROM order_report_data
      WHERE marketplace_id = ? AND purchase_date_n BETWEEN ? AND ?`,
    [marketplaceId, start, end],
  ).catch(() => [[] as RowDataPacket[], null]);
  for (const r of orderDays as RowDataPacket[]) if (r['d']) coveredDates.orders.add(String(r['d']));
  // A day with no order at all is a real zero, not a gap: the orders report for it comes back
  // empty (NO_DATA). Days whose report was fetched count as covered, so a slow seller's quiet
  // days are not dropped (that made 1 sale in 3 days of 14 read as 1 a day, and paused it).
  const [fetchedDays] = await pool.query<RowDataPacket[]>(
    `SELECT DISTINCT DATE_FORMAT(event_date, '%Y-%m-%d') AS d FROM system_event_processes
      WHERE marketplace_id = ? AND LOWER(event_name) = 'get_flat_file_all_orders_data_by_order_date_general'
        AND event_status IN ('DONE', 'NO_DATA') AND event_date BETWEEN ? AND ?`,
    [marketplaceId, start, end],
  ).catch(() => [[] as RowDataPacket[], null]);
  for (const r of fetchedDays as RowDataPacket[]) if (r['d']) coveredDates.orders.add(String(r['d']));
  if (!(fetchedDays as RowDataPacket[]).length) {
    // No fetch records (older accounts): every day from the window's first order to the
    // latest order the table holds is covered.
    const days = [...coveredDates.orders].sort();
    const last = ordersLatestDate && ordersLatestDate < end ? ordersLatestDate : end;
    if (days.length) for (const d of datesBetween(days[0]!, last)) coveredDates.orders.add(d);
  }

  return {
    units,
    sources,
    coveredDates,
    diagnostics: { rowsInWindow, latestDate, matchedByChild, matchedByParent, matchedByOrders, ordersLatestDate },
  };
}

/**
 * Days on which an ASIN had nothing fulfillable, from the accumulated inventory
 * snapshots — the only table in the tenant DB that keeps a stock history (its
 * saver never deletes, because the generic TSV path only prunes by the date
 * columns this table does not have).
 *
 * `LEFT(snapshot_date, 10)` because the column is a VARCHAR holding whatever the
 * flat file carried: plain 'YYYY-MM-DD' for some marketplaces, a full ISO
 * timestamp for others.
 */
export async function loadOutOfStockDates(
  pool: Pool,
  marketplaceId: string,
  asins: string[],
  start: string,
  end: string,
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();

  for (const batch of chunked(asins, ASIN_QUERY_CHUNK)) {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT asin, LEFT(snapshot_date, 10) AS d,
              MAX(afn_fulfillable_quantity) AS qty
       FROM fba_fulfilled_inventory
       WHERE marketplace_id = ? AND snapshot_date IS NOT NULL
         AND LEFT(snapshot_date, 10) BETWEEN ? AND ?
         AND asin IN (${batch.map(() => '?').join(',')})
       GROUP BY asin, LEFT(snapshot_date, 10)
       HAVING MAX(afn_fulfillable_quantity) <= 0`,
      [marketplaceId, start, end, ...batch],
    ).catch((err) => {
      // Without this the guard simply counts those zero-sale days as demand,
      // which understates the sales rate and delays a pause. Degraded, not wrong.
      logger.warn(`rule-eval: inventory guard out-of-stock-history query failed: ${err instanceof Error ? err.message : String(err)}`);
      return [[] as RowDataPacket[], null];
    });

    // The same from the MYI report, one snapshot per download day (it has no snapshot_date).
    const [myi] = await pool.query<RowDataPacket[]>(
      `SELECT asin, DATE(FROM_UNIXTIME(created_at)) AS d, MAX(afn_fulfillable_quantity) AS qty
       FROM get_fba_myi_all_inventory_data
       WHERE marketplace_id = ? AND created_at IS NOT NULL
         AND DATE(FROM_UNIXTIME(created_at)) BETWEEN ? AND ?
         AND asin IN (${batch.map(() => '?').join(',')})
       GROUP BY asin, DATE(FROM_UNIXTIME(created_at))
       HAVING MAX(afn_fulfillable_quantity) <= 0`,
      [marketplaceId, start, end, ...batch],
    ).catch(() => [[] as RowDataPacket[], null]);

    for (const r of [...(rows as RowDataPacket[]), ...(myi as RowDataPacket[])]) {
      const asin = String(r['asin'] ?? '').toUpperCase();
      const date = ymdOf(r['d']) ?? '';
      if (!asin || !date) continue;
      const set = out.get(asin);
      if (set) set.add(date); else out.set(asin, new Set([date]));
    }
  }

  return out;
}

/**
 * The first day each product shows up at all since `since` (an ad, an order or a sales &
 * traffic row). A product launched inside the sales window has no demand before that day;
 * counting those days as zero sales spread a week of sales over two weeks and halved its rate.
 */
export async function loadFirstSeenDates(
  pool: Pool,
  marketplaceId: string,
  asins: string[],
  since: string,
): Promise<Map<string, string>> {
  const first = new Map<string, string>();
  const keep = (asin: unknown, d: unknown) => {
    const a = String(asin ?? '').trim().toUpperCase();
    const day = ymdOf(d);
    if (!a || !day) return;
    const cur = first.get(a);
    if (!cur || day < cur) first.set(a, day);
  };
  for (const batch of chunked(asins, ASIN_QUERY_CHUNK)) {
    const holes = batch.map(() => '?').join(',');
    const queries: Array<[string, unknown[]]> = [
      [`SELECT advertised_asin AS a, MIN(report_date) AS d FROM sp_advertised_product_report
         WHERE marketplace_id = ? AND report_date >= ? AND advertised_asin IN (${holes}) GROUP BY advertised_asin`, [marketplaceId, since, ...batch]],
      [`SELECT asin AS a, MIN(purchase_date_n) AS d FROM order_report_data
         WHERE marketplace_id = ? AND purchase_date_n >= ? AND asin IN (${holes}) GROUP BY asin`, [marketplaceId, since, ...batch]],
      [`SELECT child_asin AS a, MIN(date) AS d FROM fba_sales_and_traffic_report
         WHERE marketplace_id = ? AND date >= ? AND child_asin IN (${holes}) GROUP BY child_asin`, [marketplaceId, since, ...batch]],
    ];
    for (const [sql, params] of queries) {
      const [rows] = await pool.query<RowDataPacket[]>(sql, params).catch(() => [[] as RowDataPacket[], null]);
      for (const r of rows as RowDataPacket[]) keep(r['a'], r['d']);
    }
  }
  return first;
}

/**
 * The stock rule's inputs, how current they are: one sentence when the sales or stock data
 * has stopped arriving, else null. For the Stock Rules list, which said nothing while the
 * rule worked from week-old reports.
 */
export async function stockDataWarning(pool: Pool, marketplaceId: string, today = new Date().toISOString().slice(0, 10)): Promise<string | null> {
  const one = async (sql: string): Promise<string | null> => {
    const [rows] = await pool.query<RowDataPacket[]>(sql, [marketplaceId]).catch(() => [[] as RowDataPacket[], null]);
    return ymdOf((rows as RowDataPacket[])[0]?.['d']) ?? null;
  };
  const [st, orders, afn, myi] = await Promise.all([
    one(`SELECT MAX(date) AS d FROM fba_sales_and_traffic_report WHERE marketplace_id = ?`),
    one(`SELECT MAX(purchase_date_n) AS d FROM order_report_data WHERE marketplace_id = ?`),
    one(`SELECT MAX(LEFT(snapshot_date, 10)) AS d FROM fba_fulfilled_inventory WHERE marketplace_id = ?`),
    one(`SELECT DATE(FROM_UNIXTIME(MAX(created_at))) AS d FROM get_fba_myi_all_inventory_data WHERE marketplace_id = ?`),
  ]);
  // Either FBA report counts: the stock reader takes whichever has the product.
  const stock = [afn, myi].filter((d): d is string => !!d).sort().pop() ?? null;
  const age = (d: string | null) => (d ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 86_400_000) : null);
  const salesAge = Math.min(...[age(st), age(orders)].filter((a): a is number => a !== null), Infinity);
  const stockAge = age(stock);
  const parts: string[] = [];
  if (!Number.isFinite(salesAge)) parts.push('no sales data has arrived from Amazon');
  else if (salesAge > 4) parts.push(`the newest sales data is ${salesAge} days old`);
  if (stockAge === null) parts.push('no FBA stock report has arrived');
  else if (stockAge > 3) parts.push(`the newest FBA stock figures are ${stockAge} days old`);
  return parts.length ? `Stock rules may act late: ${parts.join(' and ')}.` : null;
}


/**
 * Average selling price of one unit per ASIN between two days (orders report, cancelled lines
 * left out, duplicate lines collapsed as getOrderSales does). The AI's allowed cost per order
 * is this price x the target ACoS. ASINs with no sale are absent. Fails open: empty on error.
 */
export async function loadAveragePriceByAsin(pool: Pool, marketplaceId: string, asins: string[], start: string, end: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const part of chunked([...new Set(asins.filter(Boolean))], 500)) {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT asin, SUM(item_price) AS sales, SUM(quantity) AS units
         FROM (SELECT amazon_order_id, sku, MAX(asin) AS asin, MAX(item_price) AS item_price, MAX(quantity) AS quantity
                 FROM order_report_data
                WHERE marketplace_id = ? AND purchase_date_n BETWEEN ? AND ? AND asin IN (${part.map(() => '?').join(',')})
                  AND COALESCE(order_status, '') NOT LIKE 'Cancel%' AND COALESCE(item_status, '') NOT LIKE 'Cancel%'
                GROUP BY amazon_order_id, sku) _lines
        GROUP BY asin`,
      [marketplaceId, start, end, ...part],
    ).catch((err: Error) => {
      logger.warn(`inventory: average price read failed mkt=${marketplaceId}: ${err.message}`);
      return [[] as RowDataPacket[], null] as const;
    });
    for (const r of (rows ?? []) as RowDataPacket[]) {
      const units = Number(r['units']) || 0;
      const sales = Number(r['sales']) || 0;
      if (units > 0 && sales > 0) out.set(String(r['asin']).toUpperCase(), Math.round((sales / units) * 100) / 100);
    }
  }
  return out;
}

/**
 * The ASINs this rule watches.
 *
 * Three cases, in order of precedence:
 *
 *   an explicit ASIN list  — exactly those products;
 *   selected campaigns     — the products advertised in them;
 *   neither                — every advertised product in the marketplace.
 *
 * None of it is windowed by report_date. An ad that is paused — by this rule or by
 * the seller — stops appearing in the reports, so a window would drop exactly the
 * products the guard still has to watch; and on an account whose report sync is
 * behind, a window silently reduces the rule to doing nothing at all. What makes a
 * wide catalogue safe is the live-state check before any pause: an ad id that no
 * longer exists, or is already off, is simply absent from Amazon's answer and is
 * never touched.
 *
 * In all three, the scope only chooses WHICH PRODUCTS are watched. Once a product
 * is in scope, `loadProductAds` below finds every ad for it, in any campaign and
 * of either ad type — a product that has run out of stock should not keep being
 * advertised somewhere the rule was not pointed, since paying for clicks that
 * cannot convert is the whole thing being prevented.
 */
export async function resolveGuardAsins(
  pool: Pool,
  marketplaceId: string,
  campaignIds: string[],
  explicitAsins: string[],
): Promise<string[]> {
  if (explicitAsins.length) return explicitAsins;

  const params: unknown[] = [marketplaceId];
  let campaignFilter = '';
  if (campaignIds.length) {
    campaignFilter = ` AND campaign_id IN (${campaignIds.map(() => '?').join(',')})`;
    params.push(...campaignIds);
  }

  // Unscoped means the whole marketplace, which for THIS rule is the sensible
  // default rather than a dangerous one. Every other scope treats an empty
  // campaign list as a fault (shouldSkipUnscoped) because a bid rule that escapes
  // its campaigns re-bids an entire account. A stock rule cannot: it only ever
  // acts on a product that has actually run low, and running out of stock is not
  // something that happens only inside the campaigns someone remembered to tick.
  //
  // Both reports are read, so a product advertised only through Sponsored Display
  // is watched too — the ads exist and are spending either way.
  const [spRows] = await pool.query<RowDataPacket[]>(
    `SELECT DISTINCT advertised_asin AS asin
     FROM sp_advertised_product_report
     WHERE marketplace_id = ?
       AND advertised_asin IS NOT NULL AND advertised_asin <> ''${campaignFilter}`,
    params,
  ).catch((err) => {
    logger.error(`rule-eval: inventory guard SP ASIN-scope query failed: ${err instanceof Error ? err.message : String(err)}`);
    return [[] as RowDataPacket[], null];
  });

  const sdAsin = `COALESCE(NULLIF(asin, ''), NULLIF(promoted_asin, '0'))`;
  const [sdRows] = await pool.query<RowDataPacket[]>(
    `SELECT DISTINCT ${sdAsin} AS asin
     FROM sd_product_ads_report
     WHERE marketplace_id = ?
       AND ${sdAsin} IS NOT NULL AND ${sdAsin} <> ''${campaignFilter}`,
    params,
  ).catch((err) => {
    // Degrades to the Sponsored Products catalogue rather than abandoning the run.
    logger.warn(`rule-eval: inventory guard SD ASIN-scope query failed, SD-only products will not be watched: ${err instanceof Error ? err.message : String(err)}`);
    return [[] as RowDataPacket[], null];
  });

  return [...new Set(
    [...(spRows as RowDataPacket[]), ...(sdRows as RowDataPacket[])]
      .map(r => String(r['asin'] ?? '').trim().toUpperCase())
      .filter(Boolean),
  )];
}

/**
 * Days of stock left per ASIN, read the way the stock rule reads them: fulfillable units over the
 * 30-day sales rate of the days that have data. Infinity = stock with no measurable sales; 0 = no
 * fulfillable stock; null = no reading (never to be read as out of stock). Used by the monthly
 * budget pacer to move money away from products that cannot sell.
 */
export async function loadStockDaysByAsin(
  pool: Pool,
  marketplaceId: string,
  asins: string[],
  start: string,
  end: string,
  /** Stock already read with loadStockByAsin for these ASINs (saves reading it twice). */
  preloaded?: Map<string, StockReading>,
): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  if (!asins.length) return out;
  const [stock, units, oos] = await Promise.all([
    preloaded ? { stock: preloaded } : loadStockByAsin(pool, marketplaceId, asins),
    loadDailyUnitsByAsin(pool, marketplaceId, asins, start, end),
    loadOutOfStockDates(pool, marketplaceId, asins, start, end),
  ]);
  for (const asin of asins) {
    const s = stock.stock.get(asin);
    if (!s) { out.set(asin, null); continue; }
    const d = computeDaysOfStock({
      stockQty: s.qty, stockSource: s.source, dailyUnits: units.units.get(asin) ?? [],
      salesSource: units.sources.get(asin), outOfStockDates: oos.get(asin), windowDays: 30,
    });
    // A product with stock and no sale at all in the window (new, or slow) has nothing to
    // measure: unlimited cover, not "unknown". Some sales on too few days stay unknown.
    const noSales = !(units.units.get(asin) ?? []).some((r) => Number(r.units) > 0);
    const noDemand = !d.ok && d.reason === 'insufficient_history' && s.qty > 0 && noSales;
    out.set(asin, d.ok ? (d.infinite ? Infinity : d.daysRemaining) : noDemand ? Infinity : s.qty <= 0 ? 0 : null);
  }
  return out;
}
