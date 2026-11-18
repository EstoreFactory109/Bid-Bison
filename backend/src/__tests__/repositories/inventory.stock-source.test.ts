/**
 * Which report a product's stock comes from (That Mouse, Nov 2026: the AFN report read 88 where
 * Seller Central and the Manage Inventory report read 44): a fresh Manage Inventory (MYI) row
 * first, then the AFN report, then an older MYI row.
 */
import { describe, expect, it } from 'vitest';
import { loadStockByAsin, MYI_FRESH_DAYS } from '../../repositories/inventory.repository.js';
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
