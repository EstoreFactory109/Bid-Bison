/**
 * Recommendation & Alerts product lists (written by workers/recommendation.worker.ts).
 *
 * Out of Stock: a zero-stock listing (alias `p`) counts when it is Active, or Inactive and
 * fulfilled by Amazon (FBA): Amazon marks an FBA listing "Inactive (Out of Stock)" at 0 stock.
 * Incomplete listings and Inactive merchant-fulfilled ones (closed by the seller) are not
 * stock-outs. Fixed SQL, no input.
 */
export const OUT_OF_STOCK_STATUS_SQL =
  `(LOWER(TRIM(p.status)) = 'active' OR (LOWER(TRIM(p.status)) = 'inactive' AND UPPER(COALESCE(p.fulfillment_channel, '')) LIKE 'AMAZON%'))`;

// Out of Stock reads only listings with a status (see runOutOfStockAlert); rows with no
// status (catalog-only placeholders) are "unknown, don't classify", as in `ineligible_ads`.
//
// Counted per LISTING (seller SKU) from the LATEST merchant-listings snapshot only —
// the same unit Seller Central's Manage Inventory counts. product_report_data has no
// unique key: every GET_MERCHANT_LISTINGS_ALL_DATA fetch appends a full new copy of the
// catalogue (tagged with its system_event_process_id) and nothing ever removes the old
// copies. The previous "MAX(id) per ASIN across all rows" picked each ASIN's newest row
// from ANY snapshot, so a listing that was closed or deleted in Seller Central (absent
// from every report since) kept being reported on the strength of its last stale row,
// and an ASIN with several SKUs was represented by whichever SKU happened to be inserted
// last rather than by each listing. That over-counted Out of Stock against Seller
// Central (102 vs 89 on a live account).
//
// The latest snapshot is the one whose rows were saved last (highest row id among rows
// that came from a report, i.e. have an event id and a listing status) — event ids are
// assigned when an event is seeded, not when its report lands, so MAX(event id) could
// pick an older download. stock_quantity is the MFN `quantity`, or for FBA SKUs the
// fulfillable units overlaid from the FBA inventory report (NULL when unknown, which is
// never treated as zero).
/**
 * The event id of a marketplace's latest listings snapshot. One `?` marketplace parameter.
 * Walks the primary key back from the newest row, so it stops at once even on a tenant with
 * millions of listing rows (MAX(event id) over the marketplace read them all).
 */
export const LATEST_LISTING_EVENT_SQL = `(
        SELECT s.system_event_process_id
        FROM product_report_data s
        WHERE s.marketplace_id = ?
          AND s.system_event_process_id IS NOT NULL
          AND s.status IS NOT NULL AND s.status <> ''
        ORDER BY s.id DESC
        LIMIT 1
      )`;

/** Two `?` marketplace parameters, in order. */
export const LATEST_LISTING_SNAPSHOT_JOIN = `
  INNER JOIN (
    SELECT seller_sku, MAX(id) AS max_id
    FROM product_report_data
    WHERE marketplace_id = ?
      AND seller_sku IS NOT NULL AND seller_sku <> ''
      AND system_event_process_id = ${LATEST_LISTING_EVENT_SQL}
    GROUP BY seller_sku
  ) _snap ON p.id = _snap.max_id
`;

/**
 * The Recommendation & Alerts "Non-Advertised" list is the Dashboard pop-up's list
 * (services/unadvertised-products.service.ts, scope `any`: an active listing with stock and
 * no product ad at all). The alert rows keep the product-alert shape the page's columns read
 * (asin1, seller_sku, item_name, price, status...), so each product is joined to its newest
 * Active listing row. Pure, for the tests.
 */

import type { UnadvertisedProduct } from '../services/unadvertised-products.service.js';

export function nonAdvertisedRecords(
  products: UnadvertisedProduct[],
  listingByAsin: Map<string, Record<string, unknown>>,
): Record<string, unknown>[] {
  return products.map((p) => {
    const listing = listingByAsin.get(p.asin.toUpperCase()) ?? {};
    return {
      ...listing,
      asin1: p.asin,
      seller_sku: p.sku ?? listing['seller_sku'] ?? null,
      item_name: p.title ?? listing['item_name'] ?? null,
      image_url: p.image ?? listing['image_url'] ?? null,
      // The pop-up's stock figure (loadStockByAsin), not the listing row's.
      stock_quantity: p.stock,
      ...(p.is_new ? { is_new: true, launched_at: p.launched_at ?? null } : {}),
      ...(p.sb_running ? { sb_running: true } : {}),
    };
  });
}
