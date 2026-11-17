/**
 * Product List / Product Ads paging (advertisingRepository.listProductList / listProductAds):
 * the total rides on each row as a window column and is taken off the row, a page past the
 * end falls back to the count query, and every variant binds exactly one value per `?`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));

import { getTenantPool } from '../../lib/tenant-db.js';
import { advertisingRepository as repo } from '../../repositories/advertising.repository.js';

const DB = 'esf_db_abcdef0123_ann';
const MKT = 'ATVPDKIKX0DER';
const RANGE = { marketplace_id: MKT, start_date: '2026-10-01', end_date: '2026-10-31' };

const query = vi.fn();
beforeEach(() => {
  query.mockReset();
  vi.mocked(getTenantPool).mockReturnValue({ query } as never);
});

const placeholders = (sql: string): number => (sql.match(/\?/g) ?? []).length;

describe('listProductAds', () => {
  it('reads the total from the page and takes the column off the rows', async () => {
    query.mockResolvedValueOnce([[{ ad_id: '1', spend: 5, total_rows: 42 }, { ad_id: '2', spend: 4, total_rows: 42 }], null]);
    const out = await repo.listProductAds(DB, RANGE, 20, 0);
    expect(out.total).toBe(42);
    expect(out.rows).toEqual([{ ad_id: '1', spend: 5 }, { ad_id: '2', spend: 4 }]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('counts with the count query for a page past the end', async () => {
    query.mockResolvedValueOnce([[], null]).mockResolvedValueOnce([[{ total: 7 }], null]);
    const out = await repo.listProductAds(DB, RANGE, 20, 40);
    expect(out).toEqual({ rows: [], total: 7 });
    expect(String(query.mock.calls[1]![0])).toContain('COUNT(DISTINCT ad_id)');
  });

  it('an empty first page is a total of 0 without a second query', async () => {
    query.mockResolvedValueOnce([[], null]);
    expect(await repo.listProductAds(DB, RANGE, 20, 0)).toEqual({ rows: [], total: 0 });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('counts groups surviving HAVING, COUNT(*) both in the window and the fallback', async () => {
    query.mockResolvedValueOnce([[], null]).mockResolvedValueOnce([[{ total: 3 }], null]);
    await repo.listProductAds(DB, { ...RANGE, metric_filter: [{ attribute: 'clicks', operator: '>=', value: 5 }] }, 20, 20);
    expect(String(query.mock.calls[0]![0])).toContain('COUNT(*) OVER () AS total_rows');
    expect(String(query.mock.calls[1]![0])).toMatch(/SELECT COUNT\(\*\) AS total FROM \(/);
  });

  it.each([
    ['plain', {}],
    ['search', { search: 'case' }],
    ['sort by price', { order_column: 'price' }],
    ['search and sort by name', { search: 'case', order_column: 'item_name', campaign_id: 'c1' }],
    ['every filter', { profile_id: 'p', campaign_id: 'c', asin: 'B0', ad_group_name: 'a', campaign_name: 'c', campaign_status: 'ENABLED' }],
  ])('binds one value per placeholder: %s', async (_name, extra) => {
    query.mockResolvedValueOnce([[], null]).mockResolvedValueOnce([[{ total: 0 }], null]);
    await repo.listProductAds(DB, { ...RANGE, ...extra }, 20, 20);
    for (const [sql, params] of query.mock.calls) expect(placeholders(String(sql))).toBe((params as unknown[]).length);
    // The search join's marketplace binds first, the page's LIMIT / OFFSET before the lookup's marketplace.
    const params = query.mock.calls[0]![1] as unknown[];
    expect(params.slice(-3)).toEqual([20, 20, MKT]);
  });
});

describe('listProductList', () => {
  it('reads the total from the page and takes the column off the rows', async () => {
    query.mockResolvedValueOnce([[{ asin1: 'B01', total_rows: 3 }], null]);
    expect(await repo.listProductList(DB, RANGE, 20, 0)).toEqual({ rows: [{ asin1: 'B01' }], total: 3 });
  });

  it('counts with the count query for a page past the end', async () => {
    query.mockResolvedValueOnce([[], null]).mockResolvedValueOnce([[{ total: 9 }], null]);
    expect(await repo.listProductList(DB, { ...RANGE, asin: 'B0', sku: 's', state: 'ENABLED' }, 20, 40)).toEqual({ rows: [], total: 9 });
    expect(String(query.mock.calls[1]![0])).toContain('COUNT(DISTINCT sp.advertised_asin)');
    for (const [sql, params] of query.mock.calls) expect(placeholders(String(sql))).toBe((params as unknown[]).length);
  });

  it('a failed query reads as no rows', async () => {
    query.mockRejectedValueOnce(new Error('boom'));
    expect(await repo.listProductList(DB, RANGE, 20, 0)).toEqual({ rows: [], total: 0 });
  });
});
