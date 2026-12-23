import mysql from 'mysql2/promise';
import { logger } from '../utils/logger';
import { marketplaceDate } from '../utils/marketplaceTimezone';
import { isForeignSalesChannel, foreignSalesChannels } from '../utils/salesChannel';
import { fetchCatalogItems } from '../api/spApi';
import type { SpCredentials } from '../types';
import { toSql, getTableColumns, safeRollback } from '../utils/sql';

export { toSql };

// ─── report_name (lowercase) → table mapping ─────────────────────────────────

export const SP_TABLE_MAP: Record<string, string> = {
  get_flat_file_all_orders_data_by_order_date_general:       'order_report_data',
  get_flat_file_all_orders_data_by_last_update_general:      'get_flat_file_all_orders_data_by_last_update_general',
  get_fba_myi_all_inventory_data:                            'get_fba_myi_all_inventory_data',
  get_fba_myi_unsuppressed_inventory_data:                   'get_fba_myi_unsuppressed_inventory_data',
  get_merchant_listings_all_data:                            'product_report_data',
  get_merchant_listings_data:                                'get_merchant_listings_data',
  get_sales_and_traffic_report:                              'fba_sales_and_traffic_report',
  get_afn_inventory_data:                                    'fba_fulfilled_inventory',
  get_afn_inventory_data_by_country:                         'get_afn_inventory_data_by_country',
  get_reserved_inventory_data:                               'get_reserved_inventory_data',
  get_fba_reimbursements_data:                               'get_fba_reimbursements_data',
  get_fba_storage_fee_charges_data:                          'fba_storage_fees_charges',
  get_fba_estimated_fba_fees_txt_data:                       'fba_fees_report_preview',
  get_fba_fulfillment_customer_returns_data:                 'fba_customer_returns',
  get_fba_fulfillment_customer_shipment_promotion_data:      'fba_promotions_report',
  get_date_range_financial_transaction_data:                 'transaction_report_data',
  get_v2_settlement_report_data_flat_file:                   'settlement_report_data',
  get_ledger_detail_view_data:                               'get_ledger_detail_view_data',
  get_ledger_summary_view_data:                              'get_ledger_summary_view_data',
  get_stranded_inventory_ui_data:                            'fba_stranded_inventory_report',
  get_restock_inventory_recommendations_report:              'fba_restock_data',
  get_excess_inventory_data:                                 'get_excess_inventory_data',
  get_amazon_fulfilled_shipments_data_general:               'get_amazon_fulfilled_shipments_data_general',
  get_fba_fulfillment_inventory_adjustments_data:            'get_fba_fulfillment_inventory_adjustments_data',
  get_fba_fulfillment_inventory_health_data:                 'get_fba_fulfillment_inventory_health_data',
  get_fba_fulfillment_inventory_receipts_data:               'get_fba_fulfillment_inventory_receipts_data',
  get_fba_fulfillment_inventory_summary_data:                'get_fba_fulfillment_inventory_summary_data',
  get_fba_fulfillment_removal_order_detail_data:             'get_fba_fulfillment_removal_order_detail_data',
  get_fba_fulfillment_removal_shipment_detail_data:          'get_fba_fulfillment_removal_shipment_detail_data',
  get_fba_inventory_aged_data:                               'get_fba_inventory_aged_data',
  get_fba_recommended_removal_data:                          'get_fba_recommended_removal_data',
  get_fba_uno_inventory_data:                                'get_fba_uno_inventory_data',
  get_merchant_cancelled_listings_data:                      'get_merchant_cancelled_listings_data',
  get_merchant_listings_inactive_data:                       'get_merchant_listings_inactive_data',
  get_merchant_listings_data_back_compat:                    'get_merchant_listings_data_back_compat',
  get_merchant_listings_defect_data:                         'get_merchant_listings_defect_data',
  get_merchant_listings_data_lite:                           'get_merchant_listings_data_lite',
  get_merchant_listings_data_liter:                          'get_merchant_listings_data_liter',
  get_referral_fee_preview_report:                           'get_referral_fee_preview_report',
  get_open_listings_data:                                    'get_flat_file_open_listings_data',
  get_flat_file_open_listings_data:                          'get_flat_file_open_listings_data',
  get_stranded_inventory_loader_data:                        'get_stranded_inventory_loader_data',
};

// ─── TSV parser ───────────────────────────────────────────────────────────────

export function parseTsv(
  content: string,
): Record<string, string>[] {
  const lines = content.split('\n').filter(l => l.trim() !== '');
  if (lines.length < 2) return [];

  const headers = lines[0].split('\t').map(h => h.trim().replace(/-/g, '_').toLowerCase());
  const results: Record<string, string>[] = [];

  for (let i = 1; i < lines.length; i++) {
    const values = lines[i].split('\t');
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      row[h] = (values[idx] ?? '').trim();
    });
    results.push(row);
  }
  return results;
}

// ─── Generic TSV save ─────────────────────────────────────────────────────────

/** Exported for tests; the public entry point is saveSpApiReport. */
export async function saveTsv(
  conn: mysql.Connection,
  table: string,
  rows: Record<string, string>[],
  eventId: number,
  marketplaceId: string,
  region: string,
): Promise<void> {
  if (!rows.length) return;

  const now = Math.floor(Date.now() / 1000);

  // Orders sold on ANOTHER marketplace's store (a unified account's report carries the
  // whole region: Amazon.ca / .com.mx orders in a US report) are not this marketplace's
  // sales; summed here they added CAD and MXN prices as dollars to Total Sales. They are
  // still used below to clear what an earlier save stored for them.
  const isOrders = table === 'order_report_data';
  const keep = isOrders ? rows.filter(r => !isForeignSalesChannel(r.sales_channel, marketplaceId)) : rows;
  if (keep.length < rows.length) {
    logger.info(`saveTsv: ${rows.length - keep.length} of ${rows.length} order lines left out of marketplace ${marketplaceId}: sold on another Amazon store`);
  }

  const enriched = keep.map(r => {
    const base: Record<string, unknown> = {
      ...r,
      system_event_process_id: eventId,
      marketplace_id:           marketplaceId,
      region,
      created_at:               now,
      updated_at:               now,
    };

    // Merchant listings → product_report_data: the report's `quantity` is the
    // stock for MERCHANT-FULFILLED (MFN) listings only. For FBA listings the
    // merchant quantity is 0 — their stock is authoritative from the FBA inventory
    // report (see syncFbaStockAfterReport), so we insert NULL and let the overlay
    // fill it rather than writing a spurious 0.
    // NB: stock_quantity is set on EVERY row (NULL for FBA) so the key is always
    // present — saveTsv derives its insert columns from the first row's keys, so a
    // conditionally-present key would be dropped for the whole batch.
    if (table === 'product_report_data') {
      const fc = String(base.fulfillment_channel ?? '').toUpperCase();
      const isFba = fc.startsWith('AMAZON');
      const q = base.quantity;
      base.stock_quantity = isFba ? null : (q === undefined || q === '' ? null : q);
    }

    // Derive purchase_date_n (DATE) from purchase_date (raw timestamp string).
    //
    // In the MARKETPLACE's local day, not UTC. Amazon buckets every figure it
    // reports back to a seller — Ordered Product Sales, the Business Report, the
    // sales dashboard — by local day, so a UTC date put every US order placed
    // after 5pm Pacific into the next day. That moved roughly $215 of a month's
    // sales across the window edge for one live account, and shifts sales across
    // the boundary of every date range the dashboard offers.
    // Set on EVERY row, NULL included, for the same reason stock_quantity is
    // above: the insert columns come from the FIRST row's keys, so one order
    // with an unparseable or missing purchase-date would drop purchase_date_n
    // for the whole batch — and a day of orders with no date is a day of sales
    // the dashboard cannot see.
    // FBA returns: the return's day in the marketplace's own time zone (same rule as orders).
    if (table === 'fba_customer_returns' && base.return_date_n === undefined) {
      base.return_date_n = r.return_date ? marketplaceDate(r.return_date, marketplaceId) : null;
    }
    if (table === 'order_report_data' && base.purchase_date_n === undefined) {
      base.purchase_date_n = r.purchase_date
        ? marketplaceDate(r.purchase_date, marketplaceId)
        : null;
    }
    return base;
  }) as Record<string, unknown>[];

  // Only insert columns that actually exist in the table — future-proofs against
  // Amazon adding new fields to a report without us updating the schema first.
  const existingCols = await getTableColumns(conn, table, 'empty');
  const allCols      = enriched.length ? Object.keys(enriched[0]) : [];
  const cols         = allCols.filter(c => existingCols.has(c));

  // A batch of only other stores' orders still runs the deletes below (nothing to insert).
  if (enriched.length && !cols.length) {
    logger.warn(`saveTsv: no matching columns for table ${table} — skipping insert`);
    return;
  }

  // Delete existing rows for same marketplace + date range before inserting.
  // Only reference date columns that actually exist in THIS table — tables differ
  // (e.g. order_report_data has purchase_date but no `date`), and a missing column
  // here threw "Unknown column 'date'" which aborted the entire save (orders never
  // ingested → units_sold / organic_sales blank).
  const dateCols = ['date', 'purchase_date', 'last_update_date'].filter(c => existingCols.has(c));
  const dates = dateCols.length
    ? [...new Set(rows.map(r => r.date ?? r.purchase_date ?? r.last_update_date ?? '').filter(Boolean))]
    : [];
  await conn.beginTransaction();
  try {
    if (dates.length) {
      const cond = dateCols.map(c => `\`${c}\` IN (${dates.map(() => '?').join(',')})`).join(' OR ');
      await conn.execute(
        `DELETE FROM \`${table}\` WHERE marketplace_id = ? AND (${cond})`,
        [marketplaceId, ...dateCols.flatMap(() => dates)],
      );
    }

    // order_report_data — replace by ORDER as well as by timestamp.
    //
    // The delete above matches on the RAW purchase_date string, so it only lands
    // when a re-fetch renders the timestamp byte-for-byte as the first fetch did.
    // order_report_data has no unique key, so whatever that misses is not
    // corrected but DUPLICATED — and this report is now re-fetched by design,
    // because a day's order states keep changing (Pending to Shipped, or to
    // Cancelled with item_price dropping to 0) for days after the purchase date.
    //
    // Keyed on amazon_order_id alone rather than on (amazon_order_id, sku):
    //
    //  - The report is fetched by ORDER DATE and every line of an order shares
    //    that date, so an order that appears at all appears complete. Clearing
    //    the order and re-inserting the batch's lines is therefore a faithful
    //    replace, and it also drops a line Amazon has since removed, which a
    //    per-line key would leave behind for good.
    //  - It can use idx-order_report_data-amazon_order_id. Wrapping sku in
    //    COALESCE — needed, since (x, NULL) IN ((x, '')) never matches — would
    //    have put a function on an indexed column and forced a scan per save.
    //
    // Only orders present in THIS batch are touched, so a date the batch does not
    // cover keeps every row it had.
    if (table === 'order_report_data') {
      const orderIds = [...new Set(
        rows.map(r => r.amazon_order_id).filter((id): id is string => Boolean(id)),
      )];

      // Chunked against MySQL's 65,535-parameter limit; a busy day for a large
      // seller runs to thousands of orders.
      for (let i = 0; i < orderIds.length; i += 1000) {
        const chunk = orderIds.slice(i, i + 1000);
        await conn.execute(
          `DELETE FROM \`order_report_data\`
           WHERE marketplace_id = ?
             AND amazon_order_id IN (${chunk.map(() => '?').join(',')})`,
          [marketplaceId, ...chunk],
        );
      }
    }

    const placeholders = `(${cols.map(() => '?').join(', ')})`;
    const sql = `INSERT IGNORE INTO \`${table}\` (${cols.map(c => `\`${c}\``).join(', ')}) VALUES ${placeholders}`;

    for (const row of enriched) {
      await conn.execute(sql, cols.map(c => toSql(row[c])));
    }

    await conn.commit();
  } catch (err) {
    await safeRollback(conn);
    throw err;
  }
  if (isOrders) await clearForeignOrders(conn, marketplaceId);
}

/** Account + marketplace -> the UTC day the foreign-order cleanup last ran (once a day each). */
const foreignCleanupDay = new Map<string, string>();

/** For the tests: forget which accounts were cleaned today. */
export function resetForeignOrderCleanup(): void {
  foreignCleanupDay.clear();
}

/**
 * Self-healing cleanup of earlier saves, whole table: order lines of another Amazon store
 * stored under this marketplace before saveTsv filtered them (any date, not only this batch's),
 * so history is corrected on the account's next orders save.
 *
 * Outside the save transaction and at most once a day per account and marketplace: the table
 * has no index on marketplace_id / sales_channel, so the DELETE scans it, and inside the
 * transaction its row locks were held through the whole insert, on every orders save (review,
 * Dec 2026). Best effort: a failure is logged and the save stands.
 */
async function clearForeignOrders(conn: mysql.Connection, marketplaceId: string): Promise<void> {
  const db = (conn as { config?: { database?: string } }).config?.database ?? '';
  const key = `${db}|${marketplaceId}`;
  const day = new Date().toISOString().slice(0, 10);
  if (foreignCleanupDay.get(key) === day) return;
  const foreign = foreignSalesChannels(marketplaceId);
  try {
    const [cleared] = await conn.execute<mysql.ResultSetHeader>(
      `DELETE FROM \`order_report_data\`
       WHERE marketplace_id = ? AND sales_channel IN (${foreign.map(() => '?').join(',')})`,
      [marketplaceId, ...foreign],
    );
    foreignCleanupDay.set(key, day);
    if (cleared?.affectedRows) {
      logger.info(`saveTsv: removed ${cleared.affectedRows} stored order lines of other Amazon stores from marketplace ${marketplaceId}`);
    }
  } catch (err) {
    logger.warn(`saveTsv: other-store order cleanup failed for marketplace ${marketplaceId}, retried on the next save: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ─── Sales & Traffic JSON parser ──────────────────────────────────────────────

/**
 * Returns the number of rows stored, so the caller can tell a genuinely empty
 * report from one whose shape it failed to recognise.
 *
 * It used to return void and bail silently on an unrecognised payload, while the
 * caller reported success regardless — so the event was marked DONE with nothing
 * saved. A DONE date is never re-seeded (getExistingEventDates blocks it), which
 * turned one unexpected payload into that day's sales data being lost for good.
 * Reporting 0 lets the event be marked NO_DATA instead, and logs the keys Amazon
 * actually sent so an unrecognised shape is visible rather than silent.
 */
export async function saveSalesTrafficReport(
  conn: mysql.Connection,
  raw: Buffer,
  eventId: number,
  marketplaceId: string,
): Promise<number> {
  const text = raw.toString('utf8');
  let parsed: {
    salesAndTrafficByAsin?: Array<Record<string, unknown>>;
    salesAndTrafficByDate?: Array<Record<string, unknown>>;
  };
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    // Not JSON at all — a gzip that was not decompressed, or an error document.
    // Thrown, not swallowed: the event must be retried, not marked DONE.
    throw new Error(
      `sales & traffic report is not JSON (first 120 chars: ${JSON.stringify(text.slice(0, 120))})`,
    );
  }

  const now = Math.floor(Date.now() / 1000);

  const source =
    parsed.salesAndTrafficByAsin ??
    parsed.salesAndTrafficByDate ??
    [];

  if (!source.length) {
    logger.warn('SP sales+traffic report had no usable rows', {
      action: 'sp_save',
      eventId,
      payloadKeys: Object.keys(parsed ?? {}).join(',') || 'none',
      bytes: raw.length,
    });
    return 0;
  }

  await conn.beginTransaction();
  try {
    await conn.execute(
      'DELETE FROM `fba_sales_and_traffic_report` WHERE system_event_process_id = ?',
      [eventId],
    );

    for (const item of source) {
      const traffic = (item.trafficByAsin ?? item.trafficByDate ?? item) as Record<string, unknown>;
      const sales   = (item.salesByAsin   ?? item.salesByDate   ?? item) as Record<string, unknown>;
      const ops     = sales.orderedProductSales;
      const orderedProductSalesAmount: number =
        ops !== null && typeof ops === 'object' && 'amount' in ops
          ? Number((ops as Record<string, unknown>).amount ?? 0)
          : 0;

      await conn.execute(
        `INSERT IGNORE INTO fba_sales_and_traffic_report
          (system_event_process_id, marketplace_id, date, parent_asin, child_asin,
           title, listing_sku, sessions, session_percentage, page_views,
           page_view_percentage, buy_box_percentage, units_ordered, units_ordered_b2b,
           unit_session_percentage, ordered_product_sales, total_order_items,
           browser_sessions, mobile_app_sessions, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          eventId, marketplaceId,
          toSql(item.date),
          toSql(item.parentAsin), toSql(item.childAsin), toSql(item.title),
          toSql(item.sku),
          toSql(traffic.sessions),          toSql(traffic.sessionPercentage),
          toSql(traffic.pageViews),         toSql(traffic.pageViewPercentage),
          toSql(traffic.buyBoxPercentage),
          toSql(sales.unitsOrdered),        toSql(sales.unitsOrderedB2B),
          toSql(traffic.unitSessionPercentage),
          orderedProductSalesAmount,
          toSql(sales.totalOrderItems),
          toSql(traffic.browserSessions),   toSql(traffic.mobileAppSessions),
          now, now,
        ],
      );
    }
    await conn.commit();
  } catch (err) {
    await safeRollback(conn);
    throw err;
  }

  return source.length;
}

// ─── Public entry point ───────────────────────────────────────────────────────

export async function saveSpApiReport(
  conn: mysql.Connection,
  reportName: string,
  raw: Buffer,
  eventId: number,
  marketplaceId: string,
  region: string,
): Promise<boolean> {
  const key   = reportName.toLowerCase();
  const table = SP_TABLE_MAP[key];

  if (!table) {
    logger.warn('No table mapping for SP API report', { action: 'sp_save', reportName });
    return false;
  }

  if (key === 'get_sales_and_traffic_report') {
    const stored = await saveSalesTrafficReport(conn, raw, eventId, marketplaceId);
    if (!stored) {
      // false → the caller marks the event NO_DATA rather than DONE. DONE would
      // block this date from ever being seeded again, losing the day silently.
      logger.info('SP sales+traffic report stored no rows (NO_DATA)', { action: 'sp_save', eventId });
      return false;
    }
    logger.info('SP sales+traffic report saved', { action: 'sp_save', eventId, rows: stored });
    return true;
  }

  const content = raw.toString('utf8');
  const rows    = parseTsv(content);

  if (!rows.length) {
    logger.info('SP report returned no rows (NO_DATA)', { action: 'sp_save', reportName, eventId });
    return false;
  }

  await saveTsv(conn, table, table === 'fba_fulfilled_inventory' ? afnInventoryRows(rows) : rows, eventId, marketplaceId, region);

  // FBA is the authoritative stock source for FBA listings (their merchant
  // `quantity` is 0). Re-apply fulfillable units onto product_report_data after
  // EITHER the FBA inventory report (fresh data) OR the merchant-listings report
  // (which just inserted new product rows that default FBA stock to 0). Running it
  // on both eliminates any ordering gap between the two reports. Best-effort: a
  // failure here must never fail the report save itself.
  if (table === 'get_fba_myi_all_inventory_data' || table === 'product_report_data') {
    try {
      const affected = await syncFbaStockAfterReport(conn, marketplaceId);
      logger.info('FBA stock propagated to product_report_data', { action: 'sp_save', marketplaceId, rows: affected });
    } catch (err) {
      logger.warn('FBA stock propagation failed', { action: 'sp_save', marketplaceId, err: String(err) });
    }
  }

  logger.info('SP API report saved', { action: 'sp_save', table, rows: rows.length, eventId });
  return true;
}

// ─── AFN inventory report ─────────────────────────────────────────────────────

/**
 * GET_AFN_INVENTORY_DATA comes as seller-sku / fulfillment-channel-sku / asin /
 * condition-type / Warehouse-Condition-code / Quantity Available, one row per SKU and
 * warehouse condition. fba_fulfilled_inventory has sku / fnsku / afn_*_quantity, so not
 * one of those columns matched and every row was saved with only its ASIN (That Mouse:
 * 65,779 rows, all quantity 0, no SKU), which left the stock rule blind.
 *
 * One row per SKU: SELLABLE units are the fulfillable stock, everything else unsellable.
 * The stock reader takes each SKU's newest row, so a SKU split over two rows would read
 * whichever came last, possibly 0 for a product in stock. Exported for the tests.
 */
export function afnInventoryRows(rows: Record<string, string>[], today = new Date().toISOString().slice(0, 10)): Record<string, string>[] {
  const bySku = new Map<string, { sku: string; fnsku: string; asin: string; condition: string; sellable: number; unsellable: number }>();
  for (const r of rows) {
    const sku = (r['seller_sku'] ?? r['sku'] ?? '').trim();
    if (!sku) continue;
    const qty = Number(r['quantity available'] ?? r['quantity_available'] ?? r['afn_fulfillable_quantity'] ?? 0) || 0;
    const wh = (r['warehouse_condition_code'] ?? 'SELLABLE').trim().toUpperCase();
    const e = bySku.get(sku) ?? {
      sku, fnsku: (r['fulfillment_channel_sku'] ?? '').trim(), asin: (r['asin'] ?? '').trim(),
      condition: (r['condition_type'] ?? '').trim(), sellable: 0, unsellable: 0,
    };
    if (wh === 'SELLABLE' || wh === '') e.sellable += qty; else e.unsellable += qty;
    bySku.set(sku, e);
  }
  return [...bySku.values()].map((e) => ({
    sku: e.sku,
    fnsku: e.fnsku,
    asin: e.asin,
    condition: e.condition,
    afn_fulfillable_quantity: String(e.sellable),
    afn_unsellable_quantity: String(e.unsellable),
    afn_total_quantity: String(e.sellable + e.unsellable),
    snapshot_date: today,
  }));
}

// ─── FBA Stock Sync ───────────────────────────────────────────────────────────

/**
 * Copy each SKU's latest FBA fulfillable quantity into product_report_data so the
 * product-list page reflects real FBA stock. Matched on seller_sku within one
 * marketplace, using the most recent inventory snapshot per SKU (MAX(id)). Only
 * stock fields are touched — user-entered/enrichment columns (cogs, gst_slab,
 * price, image_url, …) and merchant-fulfilled SKUs (absent from this report) are
 * left untouched. Returns the number of product_report_data rows updated.
 */
export async function syncFbaStockAfterReport(
  conn: mysql.Connection,
  marketplaceId: string,
): Promise<number> {
  const [res] = await conn.execute<mysql.ResultSetHeader>(
    `UPDATE product_report_data p
     JOIN (
       SELECT fi.sku, fi.afn_fulfillable_quantity AS qty
       FROM get_fba_myi_all_inventory_data fi
       JOIN (
         SELECT sku, MAX(id) AS max_id
         FROM get_fba_myi_all_inventory_data
         WHERE marketplace_id = ? AND sku IS NOT NULL AND sku != ''
         GROUP BY sku
       ) latest ON latest.sku = fi.sku AND latest.max_id = fi.id
     ) src ON src.sku = p.seller_sku
     SET p.stock_quantity     = src.qty,
         p.stock_availability = (src.qty > 0),
         p.updated_at         = UNIX_TIMESTAMP()
     WHERE p.marketplace_id = ?`,
    [marketplaceId, marketplaceId],
  );
  return (res as mysql.ResultSetHeader).affectedRows;
}

// ─── Catalog Image Sync ───────────────────────────────────────────────────────

/**
 * After saving get_merchant_listings_all_data, enrich product_report_data rows that
 * are still missing an image or a title by querying the Amazon Catalog Items API
 * (images + summaries), filling image_url, item_name and brand_name.
 */
export async function syncProductImagesAfterReport(
  conn: mysql.Connection,
  creds: SpCredentials,
  marketplaceId: string,
): Promise<void> {
  // Cover advertised ASINs AND every catalog product (product_report_data) that isn't
  // yet "complete" — i.e. lacks a row with a non-empty image_url AND item_name AND a
  // resolved parent_asin. Campaign creation lists not-yet-advertised products, whose
  // images/titles would otherwise never be fetched (the merchant-listings report
  // carries no image URLs, and image-only rows have no title). Capped per run so a
  // large catalog can't stall the cron; the remainder is picked up next cycle since
  // complete ASINs are excluded.
  //
  // parent_asin was added after every existing row was already "complete" on
  // image/title alone, so requiring it here re-queues the whole existing catalog for
  // one extra pass — self-throttled by IMAGE_SYNC_CAP, so it backfills gradually over
  // several cron cycles rather than all at once.
  //
  // parent_asin IS NOT NULL (not "<> ''") is deliberate: standalone/non-variation ASINs
  // have no parent, so once Amazon has confirmed that we persist an empty string, not
  // NULL, as a "checked, no parent" sentinel (see the save loop below) — otherwise every
  // standalone ASIN in the catalog would be re-queried on every single cron run forever.
  // Rows added by later listings reports carry no picture, while an older row of the same ASIN
  // does: the ASIN counts as complete below and is never fetched again, so every page reading
  // the newest (active) rows showed a blank (Jack, Nov 2026: 51 of 201 products). Copy it over.
  await conn.execute(
    `UPDATE product_report_data p
       JOIN (SELECT asin1, MAX(image_url) AS image_url
               FROM product_report_data
              WHERE marketplace_id = ? AND image_url IS NOT NULL AND image_url <> ''
              GROUP BY asin1) s ON s.asin1 = p.asin1
        SET p.image_url = s.image_url
      WHERE p.marketplace_id = ? AND (p.image_url IS NULL OR p.image_url = '')`,
    [marketplaceId, marketplaceId],
  ).catch((err) => logger.warn('Copying product images to newer listing rows failed', { marketplaceId, err: String(err) }));

  const IMAGE_SYNC_CAP = 2000;
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT a.asin
     FROM (
       SELECT DISTINCT advertised_asin AS asin FROM sp_advertised_product_report WHERE marketplace_id = ?
       UNION
       SELECT DISTINCT asin1 AS asin FROM product_report_data WHERE marketplace_id = ?
     ) a
     LEFT JOIN product_report_data p
       ON p.asin1 = a.asin AND p.marketplace_id = ?
      AND p.image_url IS NOT NULL AND p.image_url <> ''
      AND p.item_name IS NOT NULL AND p.item_name <> ''
      AND p.parent_asin IS NOT NULL
     WHERE a.asin IS NOT NULL AND a.asin <> '' AND p.asin1 IS NULL
     LIMIT ${IMAGE_SYNC_CAP}`,
    [marketplaceId, marketplaceId, marketplaceId],
  ).catch(() => [[] as mysql.RowDataPacket[], null]);

  const asins = (rows as mysql.RowDataPacket[]).map(r => String(r['asin'])).filter(Boolean);
  if (!asins.length) return;

  const now = Math.floor(Date.now() / 1000);
  const BATCH = 20;
  let updated = 0;

  for (let i = 0; i < asins.length; i += BATCH) {
    const batch = asins.slice(i, i + BATCH);
    try {
      const items = await fetchCatalogItems(creds, marketplaceId, batch);
      for (const [asin, data] of Object.entries(items)) {
        // Fill blanks only — never clobber a good image/title/brand/parent already
        // present (e.g. the merchant-listings title). image_url is only set when
        // Amazon returns one. parent_asin: once relationships were actually checked,
        // write the resolved parent ASIN, or '' if Amazon confirmed there isn't one —
        // either way this stops the ASIN from being re-queried on future runs.
        const parentAsinValue = data.relationshipsChecked ? (data.parentAsin ?? '') : null;
        const [result] = await conn.execute<mysql.ResultSetHeader>(
          `UPDATE product_report_data
              SET image_url   = COALESCE(NULLIF(image_url, ''),  ?),
                  item_name   = COALESCE(NULLIF(item_name, ''),  ?),
                  brand_name  = COALESCE(NULLIF(brand_name, ''), ?),
                  parent_asin = COALESCE(parent_asin, ?),
                  updated_at  = ?
            WHERE asin1 = ? AND marketplace_id = ?`,
          [data.imageUrl ?? null, data.itemName ?? null, data.brandName ?? null, parentAsinValue, now, asin, marketplaceId],
        );
        // If no row existed, insert a minimal one carrying image + title + brand + parent.
        if ((result as mysql.ResultSetHeader).affectedRows === 0) {
          await conn.execute(
            `INSERT IGNORE INTO product_report_data (asin1, marketplace_id, image_url, item_name, brand_name, parent_asin, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [asin, marketplaceId, data.imageUrl ?? null, data.itemName ?? null, data.brandName ?? null, parentAsinValue, now, now],
          ).catch(() => {});
        }
        updated++;
      }
    } catch (err) {
      logger.warn('Catalog item batch failed', { marketplaceId, batch: batch.length, err });
    }
  }

  if (updated > 0) {
    logger.info('Product catalog data synced via Catalog API', { action: 'catalog_image_sync', marketplaceId, updated, total: asins.length });
  }
}
