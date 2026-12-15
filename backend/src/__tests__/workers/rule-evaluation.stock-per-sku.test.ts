/**
 * Stock per SKU (That Mouse UK, Dec 2026): B0FZLSQK14 is sold as an FBA SKU (0 units) and a
 * merchant-fulfilled SKU (13 units, the featured offer). The FBA report's 0 was read as the whole
 * product being out of stock and the FBM ad, the only one that could sell, was paused.
 * The real stock loaders run here against fake report rows; only sales are stubbed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ASIN = 'B0FZLSQK14';
const today = new Date().toISOString().slice(0, 10);
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const writes: Array<{ sql: string; params: unknown[] }> = [];
let fbmQty: number | null = 13;
let unitsPerDay = 0;

const query = vi.fn(async (sql: string, p: unknown[] = []) => {
  const s = norm(sql);
  if (/^(INSERT|UPDATE|DELETE)/.test(s)) { writes.push({ sql: s, params: p }); return [{ insertId: 1, affectedRows: 1 }]; }
  if (s.includes('FROM master_rule_data WHERE')) return [[{ id: 2, name: 'Stock', rule_type: 'inventory', rule_mode: 'auto-run', description: null, campaign_list: '{}' }]];
  if (s.includes('FROM rule_management WHERE')) {
    return [[{
      id: 21, rule_type: 'products', bid_change_type: 'paused', campaign_list: '{}', asin_included: '[]',
      criteria: JSON.stringify([{ attribute: 'days_of_stock', operator: '<', value: 14 }]),
      negative_criteria: JSON.stringify([{ attribute: 'days_of_stock', operator: '>=', value: 21 }]),
      filtered_by: '{}', time_periods: null,
    }]];
  }
  if (s.includes('FROM adv_inventory_guard_state')) return [[]];
  if (s.includes('SELECT DISTINCT advertised_asin AS asin')) return [[{ asin: ASIN }]];
  if (s.includes('FROM sp_advertised_product_report') && s.includes('ad_id')) {
    return [[
      { asin: ASIN, sku: 'FBM-TMF-KR-SCARLETEXBOX', ad_id: 'adFbm', campaign_id: 'c1', campaign_name: 'KW', ad_group_id: 'g1', ad_group_name: 'G1' },
      { asin: ASIN, sku: 'TMF-KR-SCARLETEXBOX', ad_id: 'adFba', campaign_id: 'c2', campaign_name: 'PAT', ad_group_id: 'g2', ad_group_name: 'G2' },
    ]];
  }
  // FBA Manage Inventory report: only the FBA SKU, at 0.
  if (s.includes('FROM get_fba_myi_all_inventory_data i')) {
    return [[{ asin: ASIN, sku: s.includes('i.sku AS sku') ? 'TMF-KR-SCARLETEXBOX' : '', stock: 0, receiving: 0, as_of: today }]];
  }
  // Latest listings snapshot: both offers.
  if (s.includes('FROM product_report_data p') && s.includes('_snap')) {
    return [[
      { asin: ASIN, sku: 'TMF-KR-SCARLETEXBOX', channel: 'AMAZON_EU', status: 'Inactive', qty: 0 },
      { asin: ASIN, sku: 'FBM-TMF-KR-SCARLETEXBOX', channel: 'DEFAULT', status: 'Active', qty: fbmQty },
    ]];
  }
  return [[], []];
});
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query: (s: string, p?: unknown[]) => query(s, p) }) }));
vi.mock('../../services/user-db-migration.service.js', () => ({
  aiCheckSchemaService: { ensureForTenant: async () => undefined },
  maxBidSchemaService: { ensureForTenant: async () => undefined },
}));
const bulkUpdateProductAdStates = vi.fn(async (u: Array<{ adId: string }>) => u.map((x) => ({ code: 'SUCCESS', adId: x.adId })));
const listSpProductAds = vi.fn(async () => [{ adId: 'adFbm', state: 'ENABLED' }, { adId: 'adFba', state: 'ENABLED' }]);
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class { bulkUpdateProductAdStates = bulkUpdateProductAdStates; listSpProductAds = listSpProductAds; bulkUpdateSdProductAdStates = vi.fn(async () => []); },
}));
vi.mock('../../repositories/max-bid.repository.js', () => ({ maxBidResolver: async () => () => null, learnedMinBids: async () => ({}) }));
vi.mock('../../repositories/stock-bid-cap.repository.js', () => ({ stockBidCapRepository: { replaceForRule: async () => undefined } }));
vi.mock('../../services/max-bid.service.js', () => ({ maxBidService: { enforceStockCaps: async () => ({ attempted: 0, lowered: 0, failed: 0, reason: null }) } }));
const days = (n: number) => Array.from({ length: n }, (_, i) => new Date(Date.now() - (i + 2) * 86_400_000).toISOString().slice(0, 10));
vi.mock('../../repositories/inventory.repository.js', async (orig) => ({
  ...(await orig<object>()),
  loadDailyUnitsByAsin: async () => ({
    units: new Map([[ASIN, days(14).map((d) => ({ date: d, units: unitsPerDay }))]]),
    sources: new Map([[ASIN, 'orders report']]),
    coveredDates: { salesTraffic: new Set<string>(), orders: new Set(days(16)) },
    diagnostics: { rowsInWindow: 14, latestDate: null, ordersLatestDate: days(1)[0], matchedByChild: 0, matchedByParent: 0, matchedByOrders: 1 },
  }),
  loadOutOfStockDates: async () => new Map(),
  loadFirstSeenDates: async () => new Map(),
}));

const { runRuleEvaluation } = await import('../../workers/rule-evaluation.worker.js');
const run = () => runRuleEvaluation({ userId: '593', dbName: 'esf_db_test', marketplaceId: 'A1F83G8C2ARO7P', mode: 'live', masterRuleId: 2 } as never);
const paused = () => bulkUpdateProductAdStates.mock.calls.flatMap((c) => c[0] as Array<{ adId: string; state: string }>).filter((u) => u.state === 'PAUSED').map((u) => u.adId);
const logs = () => writes.filter((w) => w.sql.startsWith('INSERT INTO adv_applied_rule_logs')).map((w) => JSON.stringify(w.params));

beforeEach(() => { writes.length = 0; bulkUpdateProductAdStates.mockClear(); });

describe('stock rule, an ASIN sold FBA and merchant fulfilled', () => {
  it('does not read the FBA 0 as the product being out of stock while the FBM offer has units', async () => {
    fbmQty = 13; unitsPerDay = 0;
    await run();
    expect(paused()).toEqual([]);
    expect(logs().some((l) => l.includes('Pause ad'))).toBe(false);
  });

  it('pauses both offers when the product as a whole is low, naming each ad\'s SKU and its own stock', async () => {
    fbmQty = 13; unitsPerDay = 5; // 13 units / 5 a day = 2.6 days: below 14, and urgent (no second day needed)
    await run();
    expect(paused().sort()).toEqual(['adFba', 'adFbm']);
    const all = logs();
    expect(all.some((l) => l.includes('Pause ad (low stock), SKU FBM-TMF-KR-SCARLETEXBOX') && l.includes('SKU FBM-TMF-KR-SCARLETEXBOX (merchant fulfilled): 13 units, per the listings report'))).toBe(true);
    expect(all.some((l) => l.includes('Pause ad (low stock), SKU TMF-KR-SCARLETEXBOX') && l.includes('SKU TMF-KR-SCARLETEXBOX (FBA): 0 units, per the FBA Manage Inventory report'))).toBe(true);
  });

  it('never pauses an ad on another SKU\'s figure when its own stock is unknown', async () => {
    fbmQty = null; unitsPerDay = 2; // the FBM listing carries no quantity: only the FBA SKU (0) is known
    await run();
    expect(paused()).toEqual(['adFba']);
    expect(logs().some((l) => l.includes('Not paused, SKU FBM-TMF-KR-SCARLETEXBOX'))).toBe(true);
  });
});
