import { describe, expect, it } from 'vitest';
import { nonAdvertisedRecords, OUT_OF_STOCK_STATUS_SQL } from '../../utils/product-alert.util.js';

describe('Non-Advertised alert rows (the pop-up list in the alert shape)', () => {
  it('keeps the listing details and takes product, stock and picture from the pop-up', () => {
    const listing = new Map<string, Record<string, unknown>>([
      ['B0A', { asin1: 'b0a', seller_sku: 'OLD', item_name: 'Old title', price: 12.5, status: 'Active', stock_quantity: 0, image_url: 'old.jpg' }],
    ]);
    const [row] = nonAdvertisedRecords(
      [{ asin: 'B0A', sku: 'SKU-A', title: 'Title A', image: null, stock: 7, is_new: true, launched_at: '2026-11-20' }],
      listing,
    );
    expect(row).toMatchObject({
      asin1: 'B0A', seller_sku: 'SKU-A', item_name: 'Title A', image_url: 'old.jpg',
      price: 12.5, status: 'Active', stock_quantity: 7, is_new: true, launched_at: '2026-11-20',
    });
  });

  it('still lists a product whose listing row could not be found', () => {
    const rows = nonAdvertisedRecords([{ asin: 'B0B', sku: null, title: null, image: null, stock: 3, sb_running: true }], new Map());
    expect(rows).toEqual([{ asin1: 'B0B', seller_sku: null, item_name: null, image_url: null, stock_quantity: 3, sb_running: true }]);
  });
});

describe('Out of Stock status rule', () => {
  it('counts Active listings and Inactive FBA listings, nothing else', () => {
    expect(OUT_OF_STOCK_STATUS_SQL).toContain(`LOWER(TRIM(p.status)) = 'active'`);
    expect(OUT_OF_STOCK_STATUS_SQL).toContain(`LOWER(TRIM(p.status)) = 'inactive' AND UPPER(COALESCE(p.fulfillment_channel, '')) LIKE 'AMAZON%'`);
    expect(OUT_OF_STOCK_STATUS_SQL).not.toMatch(/incomplete/i);
  });
});
