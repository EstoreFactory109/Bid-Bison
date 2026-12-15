/**
 * unadvertisedProductsService.compute with a mocked tenant DB and Ads client (Jack, Nov 2026):
 * products a stock rule paused are not listed, a product a Sponsored Brands campaign still
 * shows is listed with `sb_running`, and the picture comes from any row of the ASIN.
 */
import { describe, expect, it, vi } from 'vitest';

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const sqls: string[] = [];
const query = vi.fn(async (sql: string) => {
  const s = norm(sql);
  sqls.push(s);
  if (s.includes('FROM product_report_data') && s.includes('HAVING')) {
    return [[
      { asin: 'B0NOAD', sku: 'S1', title: 'No ad', image: 'https://img/1.jpg' },
      { asin: 'B0STOCK', sku: 'S2', title: 'Paused by stock rule', image: null },
      { asin: 'B0SB', sku: 'S3', title: 'Brands only', image: null },
      { asin: 'B0RUN', sku: 'S4', title: 'Running', image: null },
    ]];
  }
  if (s.includes('FROM adv_inventory_guard_state')) return [[{ asin: 'B0STOCK' }]];
  if (s.includes('FROM all_campaign_list')) return [[{ campaign_id: 'cSb', state: 'ENABLED' }, { campaign_id: 'cSp', state: 'ENABLED' }]];
  return [[]];
});
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query }) }));
vi.mock('../../repositories/user.repository.js', () => ({ userRepository: {} }));
vi.mock('../../repositories/product-launch.repository.js', () => ({ productLaunchRepository: { launchInfo: async () => new Map() } }));
const cover = new Map<string, number | null>();
const stockRules: Array<{ id: number; name: string; rule_status: string; subs: unknown[] }> = [];
vi.mock('../../repositories/inventory.repository.js', () => ({
  loadStockByAsin: async () => ({
    stock: new Map(['B0NOAD', 'B0STOCK', 'B0SB', 'B0RUN'].map((a) => [a, { qty: 10, source: 'FBA Manage Inventory report', asOfAt: 1_800_000_000 }])),
    unknown: new Map(),
  }),
  loadStockDaysByAsin: async () => cover,
}));
vi.mock('../../repositories/stock-rule-products.repository.js', () => ({
  stockRuleProducts: async (_p: unknown, _m: string, subs: Array<Record<string, unknown>>) =>
    (subs[0]?.['asin_included'] ? new Set(String(subs[0]['asin_included']).split(',')) : 'all'),
}));
vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: { listStockRulesWithSubs: async () => stockRules },
}));
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class {
    listAllSpProductAds = async () => [{ adId: 'a1', asin: 'B0RUN', state: 'ENABLED', campaignId: 'cSp', adGroupId: 'g1' }];
    listSdProductAds = async () => [];
    listSbAds = async () => [{ adId: 'b1', state: 'ENABLED', campaignId: 'cSb', adGroupId: 'gb', creative: { asins: ['B0SB'] } }];
  },
}));

const { unadvertisedProductsService } = await import('../../services/unadvertised-products.service.js');

describe('stock but no campaign: stock rule pauses, Sponsored Brands, pictures', () => {
  it('leaves out stock-rule pauses and running ads, marks Sponsored Brands, keeps the picture', async () => {
    const res = await unadvertisedProductsService.compute('esf_db_test', 'A1F83G8C2ARO7P', 'running');
    expect(res.products.map((p) => [p.asin, p.sb_running ?? false])).toEqual([['B0NOAD', false], ['B0SB', true]]);
    expect(res.products[0]!.image).toBe('https://img/1.jpg');
    // The picture is taken from every row of the ASIN, active-ness only decides which ASINs.
    const listing = sqls.find((s) => s.includes('HAVING'))!;
    expect(listing).toContain("MAX(NULLIF(image_url, '')) AS image");
    expect(listing).not.toMatch(/WHERE[^G]*status/);
  });

  it('the popup question (`any`): any ad of any state counts, so only products with no ad at all are listed', async () => {
    sqls.length = 0;
    unadvertisedProductsService.forget('esf_db_test', 'A1F83G8C2ARO7P');
    const res = await unadvertisedProductsService.compute('esf_db_test', 'A1F83G8C2ARO7P', 'any');
    expect(sqls.some((s) => s.includes('adv_inventory_guard_state'))).toBe(false);
    // Any ad counts, Sponsored Brands included: only products with no ad at all are left.
    expect(res.products.map((p) => p.asin)).toEqual(['B0NOAD', 'B0STOCK']);
  });

  it('adds days of cover and the stock time, and leaves out what a switched-on stock rule would pause at once', async () => {
    unadvertisedProductsService.forget('esf_db_test', 'A1F83G8C2ARO7P');
    cover.set('B0NOAD', 3).set('B0STOCK', 40);
    stockRules.push(
      { id: 1, name: 'Low stock', rule_status: 'ACTIVE', subs: [{ rule_type: 'products', criteria: JSON.stringify([{ attribute: 'days_of_stock', value: '5' }]), asin_included: 'B0NOAD' }] },
      // Switched off: never leaves anything out.
      { id: 2, name: 'Old', rule_status: 'INACTIVE', subs: [{ rule_type: 'products', criteria: JSON.stringify([{ attribute: 'days_of_stock', value: '60' }]) }] },
    );
    const res = await unadvertisedProductsService.compute('esf_db_test', 'A1F83G8C2ARO7P', 'any');
    expect(res.products.map((p) => [p.asin, p.days_of_cover])).toEqual([['B0STOCK', 40]]);
    expect(res.left_out_low_stock).toBe(1);
    expect(res.stock_as_of).toBe(new Date(1_800_000_000 * 1000).toISOString());
    expect(res.products[0]!.stock_source).toBe('FBA Manage Inventory report');
    cover.clear(); stockRules.length = 0;
  });
});
