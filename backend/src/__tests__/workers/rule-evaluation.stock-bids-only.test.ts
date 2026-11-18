/**
 * A stock rule that only lowers bids (That Mouse, Nov 2026: "under 2 weeks of stock, drop the
 * max bid to 8p instead of turning ads off"): no pause level, one band 0 to 14 days at 0.08.
 * It pauses nothing, caps the ad groups of the low-stock product, and switches back on an ad an
 * earlier version of the rule had paused.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const writes: Array<{ sql: string; params: unknown[] }> = [];
const query = vi.fn(async (sql: string, p: unknown[] = []) => {
  const s = norm(sql);
  if (/^(INSERT|UPDATE|DELETE)/.test(s)) { writes.push({ sql: s, params: p }); return [{ insertId: 1, affectedRows: 1 }]; }
  if (s.includes('FROM master_rule_data WHERE')) return [[{ id: 2, name: 'Stock', rule_type: 'inventory', rule_mode: 'auto-run', description: null, campaign_list: '{}' }]];
  if (s.includes('FROM rule_management WHERE')) {
    return [[{
      id: 21, rule_type: 'products', bid_change_type: 'paused', campaign_list: '{}', asin_included: '[]',
      criteria: '[]', negative_criteria: '[]',
      filtered_by: JSON.stringify({ max_bid_bands: [{ min_days: 0, max_days: 14, max_bid: 0.08 }] }),
      time_periods: null,
    }]];
  }
  // The rule paused B0BACK's ad earlier (it is in stock again).
  if (s.includes('FROM adv_inventory_guard_state WHERE rule_id = ?')) {
    return [[{ asin: 'B0BACK', consecutive_below_days: 2, is_paused: 1, paused_ads: JSON.stringify([{ adId: 'adBack', adType: 'SPONSORED_PRODUCTS' }]), paused_dates: '[]' }]];
  }
  if (s.includes('SELECT DISTINCT advertised_asin AS asin')) return [[{ asin: 'B0LOW' }, { asin: 'B0BACK' }]];
  if (s.includes('FROM sp_advertised_product_report') && s.includes('ad_id')) {
    return [[{ asin: 'B0LOW', sku: 'S1', ad_id: 'adLow', campaign_id: 'c1', campaign_name: 'C1', ad_group_id: 'agLow', ad_group_name: 'G' }]];
  }
  return [[], []];
});
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query: (s: string, p?: unknown[]) => query(s, p) }) }));
vi.mock('../../services/user-db-migration.service.js', () => ({
  aiCheckSchemaService: { ensureForTenant: async () => undefined },
  maxBidSchemaService: { ensureForTenant: async () => undefined },
}));
const bulkUpdateProductAdStates = vi.fn(async (u: Array<{ adId: string }>) => u.map((x) => ({ code: 'SUCCESS', adId: x.adId })));
const listSpProductAds = vi.fn(async () => [{ adId: 'adLow', state: 'ENABLED' }]);
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class { bulkUpdateProductAdStates = bulkUpdateProductAdStates; listSpProductAds = listSpProductAds; bulkUpdateSdProductAdStates = vi.fn(async () => []); },
}));
vi.mock('../../repositories/max-bid.repository.js', () => ({ maxBidResolver: async () => () => null, learnedMinBids: async () => ({}) }));
const replaceForRule = vi.fn(async () => undefined);
vi.mock('../../repositories/stock-bid-cap.repository.js', () => ({ stockBidCapRepository: { replaceForRule: (...a: unknown[]) => replaceForRule(...(a as [])) } }));
vi.mock('../../services/max-bid.service.js', () => ({ maxBidService: { enforceStockCaps: async () => ({ attempted: 1, lowered: 1, failed: 0, reason: null }) } }));
const days = (n: number) => Array.from({ length: n }, (_, i) => new Date(Date.now() - (i + 2) * 86_400_000).toISOString().slice(0, 10));
vi.mock('../../repositories/inventory.repository.js', async (orig) => ({
  ...(await orig<object>()),
  // B0LOW: 50 units at 10 a day = 5 days (inside 0 to 14). B0BACK: 400 at 10 a day = 40 days.
  loadStockByAsin: async () => ({ stock: new Map([['B0LOW', { qty: 50, source: 'fba' }], ['B0BACK', { qty: 400, source: 'fba' }]]), unknown: new Map() }),
  loadDailyUnitsByAsin: async () => ({
    units: new Map([['B0LOW', days(14).map((d) => ({ date: d, units: 10 }))], ['B0BACK', days(14).map((d) => ({ date: d, units: 10 }))]]),
    sources: new Map([['B0LOW', 'sales_traffic'], ['B0BACK', 'sales_traffic']]),
    coveredDates: { salesTraffic: new Set(days(16)), orders: new Set<string>() },
    diagnostics: { rowsInWindow: 28, latestDate: days(1)[0], ordersLatestDate: null, matchedByChild: 2, matchedByParent: 0, matchedByOrders: 0 },
  }),
  loadOutOfStockDates: async () => new Map(),
  loadFirstSeenDates: async () => new Map(),
}));

const { runRuleEvaluation } = await import('../../workers/rule-evaluation.worker.js');
beforeEach(() => { writes.length = 0; bulkUpdateProductAdStates.mockClear(); replaceForRule.mockClear(); });

describe('stock rule that only lowers bids', () => {
  it('pauses nothing, caps the low-stock product, and switches back on what it paused before', async () => {
    await runRuleEvaluation({ userId: '593', dbName: 'esf_db_test', marketplaceId: 'A1F83G8C2ARO7P', mode: 'live', masterRuleId: 2 } as never);
    const sent = bulkUpdateProductAdStates.mock.calls.flatMap((c) => c[0] as Array<{ adId: string; state: string }>);
    expect(sent).toEqual([{ adId: 'adBack', state: 'ENABLED' }]);
    const [, , , , rows] = replaceForRule.mock.calls[0] as unknown as [string, string, number, string[], Array<Record<string, unknown>>];
    expect(rows).toEqual([expect.objectContaining({ asin: 'B0LOW', ad_group_id: 'agLow', max_bid: 0.08 })]);
  });
});
