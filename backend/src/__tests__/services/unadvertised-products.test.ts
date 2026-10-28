import { describe, expect, it, vi } from 'vitest';

vi.mock('../../repositories/user.repository.js', () => ({ userRepository: {} }));
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../lib/amazon-advertising.client.js', () => ({ AmazonAdvertisingClient: vi.fn() }));

import { advertisedAsins, unadvertised } from '../../services/unadvertised-products.service.js';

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
