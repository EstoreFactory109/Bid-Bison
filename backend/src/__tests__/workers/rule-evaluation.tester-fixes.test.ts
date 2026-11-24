/**
 * runRuleEvaluation end to end with a mocked tenant DB, for the Nov 2026 tester issues:
 *  A. a bid the seller lowered (console, History source `outside`) is the AI's ceiling: the raise
 *     tier cannot take it above, and the report says why (`held` row);
 *  B. the no-sale tier cuts a keyword with no orders whose spend is above what an order may
 *     cost (price x target ACoS), and a keyword it leaves gets a `watching` row with the reason;
 *  A3. a stock rule band caps the SP ad groups of a low-stock product and lowers bids above it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env['AI_HOLDOUT_PCT'] = '0';
type Row = Record<string, unknown>;
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const now = Math.floor(Date.now() / 1000);
let scenario: 'ai' | 'guard' = 'ai';
const inserts: Array<{ sql: string; params: unknown[] }> = [];

const kw = (id: string, o: Row): Row => ({
  keyword_id: id, keyword: id, match_type: 'PHRASE', campaign_id: 'c1', campaign_name: 'Collagen', ad_group_id: 'ag1', ad_group_name: 'AG',
  current_bid: 1, impressions: 500, clicks: 0, spend: 0, sales: 0, orders: 0, acos: 0, roas: 0, cpc: 0, ctr: 0, cvr: 0, ...o,
});

const query = vi.fn(async (sql: string, p: unknown[] = []) => {
  const s = norm(sql);
  if (s.startsWith('INSERT') || s.startsWith('UPDATE') || s.startsWith('DELETE')) {
    inserts.push({ sql: s, params: p });
    return [{ insertId: 7, affectedRows: 1 }];
  }
  // The AI started on this account months ago: past its learning period.
  if (s.startsWith('SELECT MIN(created_at) AS at FROM ai_check_runs')) return [[{ at: Math.floor(Date.now() / 1000) - 90 * 86_400 }]];
  if (scenario === 'guard') {
    if (s.includes('FROM master_rule_data WHERE')) return [[{ id: 2, name: 'Stock', rule_type: 'inventory', rule_mode: 'auto-run', description: null, campaign_list: '{}' }]];
    if (s.includes('FROM rule_management WHERE')) {
      return [[{
        id: 21, rule_type: 'products', bid_change_type: 'paused', campaign_list: '{}', asin_included: '[]',
        criteria: JSON.stringify([{ attribute: 'days_of_stock', operator: '<', value: 5 }]), negative_criteria: '[]',
        filtered_by: JSON.stringify({ max_bid_bands: [{ min_days: 5, max_days: 10, max_bid: 0.13 }, { min_days: 10, max_days: null, max_bid: 0.18 }] }),
        time_periods: null,
      }]];
    }
    if (s.includes('FROM adv_inventory_guard_state')) return [[]];
    if (s.includes('SELECT DISTINCT advertised_asin AS asin')) return [[{ asin: 'B0LOW' }, { asin: 'B0OK' }]];
    if (s.includes('FROM sp_advertised_product_report') && s.includes('ad_id')) {
      return [[
        { asin: 'B0LOW', sku: 'S1', ad_id: 'a1', campaign_id: 'c1', campaign_name: 'C1', ad_group_id: 'agLow', ad_group_name: 'G' },
        { asin: 'B0OK', sku: 'S2', ad_id: 'a2', campaign_id: 'c2', campaign_name: 'C2', ad_group_id: 'agOk', ad_group_name: 'G' },
      ]];
    }
    return [[], []];
  }
  // AI strategy scenario
  if (s.includes('FROM master_rule_data WHERE marketplace_id = ? AND deleted_at IS NULL AND id = ?')) {
    return [[{ id: 1, name: 'Maintain', rule_type: 'bid', rule_mode: 'AI_STRATEGY', description: JSON.stringify({ ad_type: 'SPONSORED_PRODUCTS', target_acos: 25 }), campaign_list: '{"c1":"Collagen"}' }]];
  }
  if (s.startsWith("SELECT id FROM master_rule_data WHERE marketplace_id = ? AND rule_mode = 'AI_STRATEGY'")) return [[{ id: 1 }]];
  if (s.includes('FROM rule_management WHERE')) {
    return [[
      { id: 11, rule_type: 'bid', criteria: JSON.stringify([{ attribute: 'clicks', operator: '>=', value: 20 }, { attribute: 'unit_ordered', operator: '=', value: 0 }]),
        bid_change_type: 'DECREASE', bid_value: 20, bid_value_type: 'PERCENTAGE', campaign_list: '{"c1":"Collagen"}', time_periods: '[]' },
      { id: 12, rule_type: 'bid', criteria: JSON.stringify([{ attribute: 'acos', operator: '<', value: 18.75 }, { attribute: 'unit_ordered', operator: '>=', value: 2 }]),
        bid_change_type: 'INCREASE', bid_value: 6, bid_value_type: 'PERCENTAGE', campaign_list: '{"c1":"Collagen"}', time_periods: '[]' },
    ]];
  }
  if (s.includes('FROM sp_targeting_report t')) {
    return [[
      kw('waste', { current_bid: 2.24, clicks: 12, spend: 19.05 }),
      kw('young', { current_bid: 1, clicks: 2, spend: 3 }),
      kw('capped', { current_bid: 0.13, clicks: 60, spend: 7.8, sales: 120, orders: 8, acos: 6.5 }),
      kw('sells', { current_bid: 1, clicks: 9, spend: 30, sales: 50, orders: 1, acos: 60 }),
    ]];
  }
  if (s.includes('FROM change_events') && s.includes("field = 'bid'")) {
    return [[{ entity_id: 'capped', old_value: '0.18', new_value: '0.13', source: 'outside', created_at: now - 2 * 86_400 }]];
  }
  if (s.includes('FROM sp_advertised_product_report') && s.includes('COUNT(DISTINCT advertised_asin)')) return [[{ ad_group_id: 'ag1', n: 1, asin: 'B0GM5TDKG5' }]];
  if (s.includes('FROM order_report_data')) return [[{ asin: 'B0GM5TDKG5', sales: 499.9, units: 10 }]];
  return [[], []];
});
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query: (s: string, p?: unknown[]) => query(s, p) }) }));
vi.mock('../../services/user-db-migration.service.js', () => ({
  aiCheckSchemaService: { ensureForTenant: async () => undefined },
  maxBidSchemaService: { ensureForTenant: async () => undefined },
}));

const bulkUpdateKeywordBids = vi.fn(async (u: Array<{ keywordId: string }>) => u.map((x) => ({ code: 'SUCCESS', keywordId: x.keywordId })));
const listSpProductAds = vi.fn(async () => []);
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class {
    bulkUpdateKeywordBids = bulkUpdateKeywordBids;
    bulkUpdateSpTargetBids = vi.fn(async () => []);
    listSpProductAds = listSpProductAds;
  },
}));
vi.mock('../../repositories/max-bid.repository.js', () => ({ maxBidResolver: async () => () => null, learnedMinBids: async () => ({}) }));
vi.mock('../../repositories/placement.repository.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../repositories/placement.repository.js')>()),
  placementRepository: {
    placementsOf: async () => new Map(), spendByPlacement: async () => new Map(),
    campaignMeta: async () => new Map(), statsByPlacement: async () => new Map(), lastTopChanges: async () => new Map(),
  },
}));

const replaceForRule = vi.fn(async () => undefined);
vi.mock('../../repositories/stock-bid-cap.repository.js', () => ({ stockBidCapRepository: { replaceForRule: (...a: unknown[]) => replaceForRule(...(a as [])) } }));
const enforceStockCaps = vi.fn(async () => ({ attempted: 3, lowered: 3, failed: 0, reason: null }));
vi.mock('../../services/max-bid.service.js', () => ({ maxBidService: { enforceStockCaps: (...a: unknown[]) => enforceStockCaps(...(a as [])) } }));

const days = (n: number) => Array.from({ length: n }, (_, i) => new Date(Date.now() - (i + 2) * 86_400_000).toISOString().slice(0, 10));
vi.mock('../../repositories/inventory.repository.js', async (orig) => ({
  ...(await orig<object>()),
  loadStockByAsin: async () => ({ stock: new Map([['B0LOW', { qty: 70, source: 'fba', asOf: days(1)[0] }], ['B0OK', { qty: 1000, source: 'fba', asOf: days(1)[0] }]]), unknown: new Map() }),
  loadDailyUnitsByAsin: async () => ({
    units: new Map([['B0LOW', days(14).map((d) => ({ date: d, units: 10 }))], ['B0OK', days(14).map((d) => ({ date: d, units: 2 }))]]),
    sources: new Map([['B0LOW', 'sales_traffic'], ['B0OK', 'sales_traffic']]),
    coveredDates: { salesTraffic: new Set(days(16)), orders: new Set<string>() },
    diagnostics: { rowsInWindow: 28, latestDate: days(1)[0], ordersLatestDate: null, matchedByChild: 2, matchedByParent: 0, matchedByOrders: 0 },
  }),
  loadOutOfStockDates: async () => new Map(),
  loadFirstSeenDates: async () => new Map(),
}));

const { runRuleEvaluation } = await import('../../workers/rule-evaluation.worker.js');

beforeEach(() => {
  inserts.length = 0;
  bulkUpdateKeywordBids.mockClear();
  replaceForRule.mockClear();
  enforceStockCaps.mockClear();
});

const decisions = () => inserts.filter((i) => i.sql.startsWith('INSERT INTO bid_decisions'));

describe('AI check: the seller lowered bid and spend above an order', () => {
  it('cuts the no-sale keyword over the allowed cost, leaves the keyword the seller changed alone, says why the rest were left', async () => {
    scenario = 'ai';
    await runRuleEvaluation({ userId: '347', dbName: 'esf_db_test', marketplaceId: 'ATVPDKIKX0DER', mode: 'live', masterRuleId: 1 } as never);
    const sent = bulkUpdateKeywordBids.mock.calls.flatMap((c) => c[0] as Array<{ keywordId: string; bid: number }>);
    // B: $19.05 with no order, $49.99 x 25% = $12.50 allowed: the no-sale tier's 20% cut.
    expect(sent).toEqual([{ keywordId: 'waste', bid: 1.79, adGroupId: 'ag1' }]);
    // A: 0.13 set in the console two days ago: the seller's change, left alone for 14 days.
    expect(sent.find((x) => x.keywordId === 'capped')).toBeUndefined();
    // Never cut a keyword with an order through the waste path.
    expect(sent.find((x) => x.keywordId === 'sells')).toBeUndefined();

    const rows = decisions().flatMap((d) => {
      const per = 15;
      const out: Array<{ id: unknown; action: unknown; reason: unknown }> = [];
      for (let i = 0; i < d.params.length; i += per) out.push({ id: d.params[i + 3], action: d.params[i + 8], reason: d.params[i + 11] });
      return out;
    });
    expect(rows.find((r) => r.id === 'waste')).toMatchObject({ action: 'lower', reason: expect.stringContaining('No sale after $19.05 spent, more than the $12.50') });
    expect(rows.find((r) => r.id === 'capped')).toBeUndefined();
    expect(rows.find((r) => r.id === 'young')).toMatchObject({ action: 'watching', reason: expect.stringContaining('2 clicks, $3.00 spent with no sale yet') });

    const close = inserts.find((i) => i.sql.startsWith('UPDATE ai_check_runs SET status'));
    const headline = String(close?.params[12]);
    expect(headline).toContain('1 keyword with no sale cut for spending more than an order may cost');
    expect(headline).toContain('1 keyword left alone because you changed its bid in the last 14 days');
    const heldWatching = inserts.find((i) => i.sql.startsWith('UPDATE ai_check_runs SET held'));
    expect(heldWatching?.params.slice(0, 2)).toEqual([0, 1]);
  });
});

describe('stock rule max bid bands', () => {
  it('caps the ad groups of a product inside a band and lowers bids above it', async () => {
    scenario = 'guard';
    await runRuleEvaluation({ userId: '593', dbName: 'esf_db_test', marketplaceId: 'A1F83G8C2ARO7P', mode: 'live', masterRuleId: 2 } as never);
    expect(replaceForRule).toHaveBeenCalledTimes(1);
    const [, , ruleId, judged, rows] = replaceForRule.mock.calls[0] as unknown as [string, string, number, string[], Array<Record<string, unknown>>];
    expect(ruleId).toBe(2);
    expect(judged.sort()).toEqual(['B0LOW', 'B0OK']);
    // 70 units at 10 a day = 7 days: the 5 to 10 band. 1000 at 2 a day = 500 days: the 10+ band.
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ asin: 'B0LOW', ad_group_id: 'agLow', max_bid: 0.13 }),
      expect.objectContaining({ asin: 'B0OK', ad_group_id: 'agOk', max_bid: 0.18 }),
    ]));
    expect(enforceStockCaps).toHaveBeenCalledWith('593', 'esf_db_test', 'A1F83G8C2ARO7P');
    const summary = inserts.find((i) => i.sql.startsWith('INSERT INTO adv_applied_rule_logs') && String(i.params[20] ?? '').includes('max bid held'));
    expect(summary).toBeTruthy();
  });
});
