/**
 * Which report a product's stock comes from (That Mouse, Nov 2026: the AFN report read 88 where
 * Seller Central and the Manage Inventory report read 44): a fresh Manage Inventory (MYI) row
 * first, then the AFN report, then an older MYI row.
 */
import { describe, expect, it } from 'vitest';
import { loadSkuStock, loadStockByAsin, MYI_FRESH_DAYS } from '../../repositories/inventory.repository.js';
import { shiftYmdUtc, todayYmd } from '../../utils/time.util.js';

const today = todayYmd();
const stale = shiftYmdUtc(today, -(MYI_FRESH_DAYS + 2));

function poolWith(myi: Array<Record<string, unknown>>, afn: Array<Record<string, unknown>>) {
  const asked: string[][] = [];
  return {
    asked,
    pool: {
      query: async (sql: string, params: unknown[]) => {
        if (sql.includes('get_fba_myi_all_inventory_data')) return [myi];
        if (sql.includes('fba_fulfilled_inventory')) { asked.push((params as string[]).slice(2)); return [afn]; }
        return [[]];
      },
    } as never,
  };
}

describe('stock source order', () => {
  it('a fresh Manage Inventory figure wins over the AFN report', async () => {
    const { pool, asked } = poolWith([{ asin: 'B0FZLWRNBN', stock: 44, as_of: today }], [{ asin: 'B0FZLWRNBN', stock: 88, as_of: today }]);
    const { stock } = await loadStockByAsin(pool, 'A1F83G8C2ARO7P', ['B0FZLWRNBN']);
    expect(stock.get('B0FZLWRNBN')).toEqual({ qty: 44, source: 'FBA Manage Inventory report', asOf: today });
    expect(asked).toEqual([]); // AFN not even read
  });

  it('a stale Manage Inventory figure gives way to the AFN report', async () => {
    const { pool } = poolWith([{ asin: 'B0FZLWRNBN', stock: 10, as_of: stale }], [{ asin: 'B0FZLWRNBN', stock: 30, as_of: today }]);
    const { stock } = await loadStockByAsin(pool, 'A1F83G8C2ARO7P', ['B0FZLWRNBN']);
    expect(stock.get('B0FZLWRNBN')?.qty).toBe(30);
    expect(stock.get('B0FZLWRNBN')?.source).toBe('FBA inventory report');
  });

  it('with no AFN row, an older Manage Inventory figure is still used before the listings', async () => {
    const { pool } = poolWith([{ asin: 'B0FZLWRNBN', stock: 10, as_of: stale }], []);
    const { stock } = await loadStockByAsin(pool, 'A1F83G8C2ARO7P', ['B0FZLWRNBN']);
    expect(stock.get('B0FZLWRNBN')).toEqual({ qty: 10, source: 'FBA Manage Inventory report', asOf: stale });
  });
});

describe('stock per SKU (That Mouse UK, Dec 2026: FBA SKU at 0 beside an FBM SKU with 13)', () => {
  const A = 'B0FZLSQK14';
  const listings = [
    { asin: A, sku: 'TMF-KR-SCARLETEXBOX', channel: 'AMAZON_EU', status: 'Inactive', qty: 0 },
    { asin: A, sku: 'FBM-TMF-KR-SCARLETEXBOX', channel: 'DEFAULT', status: 'Active', qty: 13 },
    { asin: A, sku: 'FBM-OLD', channel: 'DEFAULT', status: 'Inactive', qty: 4 },
    { asin: A, sku: 'FBA-NEW', channel: 'AMAZON_EU', status: 'Active', qty: null },
  ];
  const pool = {
    query: async (sql: string) => {
      if (sql.includes('get_fba_myi_all_inventory_data')) return [[{ asin: A, sku: 'TMF-KR-SCARLETEXBOX', stock: 0, receiving: 0, as_of: today }]];
      if (sql.includes('fba_fulfilled_inventory')) return [[{ asin: A, sku: 'FBA-GONE', stock: 7, as_of: today }]];
      if (sql.includes('FROM product_report_data p')) return [listings];
      return [[]];
    },
  } as never;

  it('reads each SKU from its own source', async () => {
    const skus = (await loadSkuStock(pool, 'A1F83G8C2ARO7P', [A])).get(A) ?? [];
    const by = new Map(skus.map((s) => [s.sku, s]));
    expect(by.get('TMF-KR-SCARLETEXBOX')).toMatchObject({ channel: 'FBA', qty: 0, source: 'FBA Manage Inventory report' });
    expect(by.get('FBM-TMF-KR-SCARLETEXBOX')).toMatchObject({ channel: 'FBM', qty: 13, source: 'listings report' });
    // A merchant listing that is not Active cannot sell: 0, not its stale quantity.
    expect(by.get('FBM-OLD')).toMatchObject({ channel: 'FBM', qty: 0 });
    // An FBA listing with no report row: unknown, never 0.
    expect(by.get('FBA-NEW')).toMatchObject({ channel: 'FBA', qty: null });
    // An FBA SKU only the inventory report knows.
    expect(by.get('FBA-GONE')).toMatchObject({ channel: 'FBA', qty: 7, source: 'FBA inventory report' });
  });
});
