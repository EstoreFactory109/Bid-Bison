import { describe, expect, it, vi } from 'vitest';

vi.mock('../../repositories/user.repository.js', () => ({ userRepository: {} }));
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../lib/amazon-advertising.client.js', () => ({ AmazonAdvertisingClient: vi.fn() }));

import { advertisedAsins, oldestStockAsOf, pauseLevelOf, unadvertised, withCover } from '../../services/unadvertised-products.service.js';

describe('products with stock and no campaign', () => {
  const ads = [
    { asin: 'B0A', state: 'ENABLED', campaignId: 'c1', adGroupId: 'g1' },
    { sku: 'SKU-B', state: 'ENABLED', campaignId: 'c1', adGroupId: 'g1' },     // SKU only: resolved
    { asin: 'B0C', state: 'PAUSED', campaignId: 'c1', adGroupId: 'g1' },      // ad paused
    { asin: 'B0D', state: 'ENABLED', campaignId: 'c2', adGroupId: 'g2' },     // campaign paused
    { asin: 'B0E', state: 'ENABLED', campaignId: 'c3', adGroupId: 'g3' },     // ad group archived
    { asin: 'B0F', state: 'ENABLED', campaignId: 'new', adGroupId: 'new' },   // not synced yet: running
  ];
  const advertised = advertisedAsins(
    ads,
    new Map([['c1', 'ENABLED'], ['c2', 'PAUSED'], ['c3', 'ENABLED']]),
    new Map([['g1', 'ENABLED'], ['g3', 'ARCHIVED']]),
    new Map([['SKU-B', 'B0B']]),
  );

  it('counts only enabled ads in running campaigns and ad groups', () => {
    expect([...advertised].sort()).toEqual(['B0A', 'B0B', 'B0F']);
  });

  it('lists in-stock products that are not advertised, most stock first', () => {
    const list = ['B0A', 'B0B', 'B0C', 'B0D', 'B0G'].map((asin) => ({ asin, sku: null, title: null, image: null }));
    const stock = new Map([['B0A', 5], ['B0C', 3], ['B0D', 20], ['B0G', 0]]);
    expect(unadvertised(list, stock, advertised).map((p) => [p.asin, p.stock])).toEqual([['B0D', 20], ['B0C', 3]]);
  });
});

describe('days of cover and stock rules on the stock-but-no-campaign list', () => {
  const p = (asin: string) => ({ asin, sku: null, title: null, image: null, stock: 5 });
  const rules = [
    { products: 'all' as const, pauseBelow: 5 },
    { products: new Set(['B0X']), pauseBelow: 14 },
  ];

  it('takes the strictest pause level of the rules watching a product', () => {
    expect(pauseLevelOf('B0X', rules)).toBe(14);
    expect(pauseLevelOf('B0Y', rules)).toBe(5);
    expect(pauseLevelOf('B0Y', [])).toBeNull();
  });

  it('leaves out products under a pause level, marks low stock, keeps unknown cover', () => {
    const cover = new Map<string, number | null>([['B0X', 10], ['B0Y', 6], ['B0Z', Infinity], ['B0W', null]]);
    const readings = new Map([['B0Y', { qty: 5, source: 'FBA inventory report', asOfAt: 1_800_000_000 }]]);
    const out = withCover([p('B0X'), p('B0Y'), p('B0Z'), p('B0W')], cover, readings, rules);
    expect(out.leftOut).toBe(1);
    expect(out.products.map((x) => [x.asin, x.days_of_cover, !!x.low_stock, !!x.no_recent_sales])).toEqual([
      ['B0Y', 6, true, false], ['B0Z', null, false, true], ['B0W', null, false, false],
    ]);
    expect(out.products[0]!.stock_as_of).toBe(new Date(1_800_000_000_000).toISOString());
    expect(oldestStockAsOf(out.products)).toBe(new Date(1_800_000_000_000).toISOString());
  });
});
