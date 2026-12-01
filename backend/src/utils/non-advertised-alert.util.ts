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
