/**
 * Stock rule pauses that nothing used to switch back on (Jack, Nov 2026):
 *  - a rule edit rewrites the sub-rule with a new id, and the pauses stayed on the old id:
 *    adoptEarlierSubRulePauses moves them onto the current sub-rule;
 *  - a rule switched off kept its pauses for ever: resumeStoppedRulePauses re-enables them
 *    once the product is in stock, and leaves the rest paused.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const writes: Array<{ sql: string; params: unknown[] }> = [];
let selects: Array<[RegExp, Row[]]> = [];

const query = vi.fn(async (sql: string, p: unknown[] = []) => {
  const s = norm(sql);
  if (/^(INSERT|UPDATE|DELETE)/.test(s)) { writes.push({ sql: s, params: p }); return [{ insertId: 1, affectedRows: 1 }]; }
  for (const [re, rows] of selects) if (re.test(s)) return [rows];
  return [[]];
});
const pool = { query } as never;

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => pool }));
const bulkUpdateProductAdStates = vi.fn(async (u: Array<{ adId: string }>) => u.map((x) => ({ code: 'SUCCESS', adId: x.adId })));
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class { bulkUpdateProductAdStates = bulkUpdateProductAdStates; bulkUpdateSdProductAdStates = vi.fn(async () => []); },
}));
vi.mock('../../repositories/inventory.repository.js', async (orig) => ({
  ...(await orig<object>()),
  loadStockByAsin: async () => ({ stock: new Map([['B0BACK', { qty: 102, source: 'FBA inventory report' }], ['B0EMPTY', { qty: 0, source: 'FBA inventory report' }]]), unknown: new Map() }),
}));

const { adoptEarlierSubRulePauses, resumeStoppedRulePauses } = await import('../../workers/rule-evaluation.worker.js');

beforeEach(() => { writes.length = 0; selects = []; bulkUpdateProductAdStates.mockClear(); });

describe('a stock rule edited after it paused products', () => {
  it('moves the earlier sub-rule pauses onto the current one and clears the old record', async () => {
    selects = [
      [/rule_id <> \? AND is_paused = 1/, [{ id: 808, asin: 'B0H3VDYV2H', sku: 'JP-3PACK-AR', paused_at: 1793276463,
        paused_ads: JSON.stringify([{ adId: 'ad1', campaignId: 'c1' }]), paused_dates: '["2026-10-29"]' }]],
      [/FROM adv_inventory_guard_state WHERE rule_id = \?/, [{ asin: 'B0H3VDYV2H', consecutive_below_days: 0, is_paused: 0, paused_ads: '[]', paused_dates: '[]' }]],
    ];
    expect(await adoptEarlierSubRulePauses(pool, 231, 2, 'A1F83G8C2ARO7P')).toBe(1);
    const insert = writes.find((w) => w.sql.startsWith('INSERT INTO adv_inventory_guard_state'))!;
    expect(insert.params.slice(0, 4)).toEqual([231, 2, 'A1F83G8C2ARO7P', 'B0H3VDYV2H']);
    expect(JSON.parse(String(insert.params[6]))).toEqual([{ adId: 'ad1', campaignId: 'c1' }]);
    const clear = writes.find((w) => w.sql.startsWith('UPDATE adv_inventory_guard_state SET is_paused = 0'))!;
    expect(clear.params).toEqual([808]);
  });

  it('does nothing when no earlier version paused anything', async () => {
    expect(await adoptEarlierSubRulePauses(pool, 231, 2, 'A1F83G8C2ARO7P')).toBe(0);
    expect(writes).toEqual([]);
  });
});

describe('a stock rule that no longer runs', () => {
  const data = { userId: '593', dbName: 'esf_db_test', marketplaceId: 'A1F83G8C2ARO7P', mode: 'live' } as never;

  it('re-enables the ads of products back in stock, keeps the others paused', async () => {
    selects = [[/LEFT JOIN master_rule_data/, [
      { id: 40, rule_id: 1, master_rule_id: 1, asin: 'B0BACK', paused_ads: JSON.stringify([{ adId: 'ad9', adType: 'SPONSORED_PRODUCTS' }]) },
      { id: 41, rule_id: 1, master_rule_id: 1, asin: 'B0EMPTY', paused_ads: JSON.stringify([{ adId: 'ad8' }]) },
    ]]];
    expect(await resumeStoppedRulePauses(pool, data)).toBe(1);
    expect(bulkUpdateProductAdStates).toHaveBeenCalledWith([{ adId: 'ad9', state: 'ENABLED' }]);
    const state = writes.find((w) => w.sql.startsWith('UPDATE adv_inventory_guard_state SET is_paused = ?'))!;
    expect(state.params).toEqual([0, '[]', 0, 40]);
    const log = writes.find((w) => w.sql.startsWith('INSERT INTO adv_applied_rule_logs'));
    expect(JSON.stringify(log?.params)).toContain('Re-enable ad (stock rule no longer runs): 102 in stock');
    expect(writes.some((w) => w.params.includes(41))).toBe(false);
  });

  it('keeps the record when Amazon refuses, so the next run tries again', async () => {
    bulkUpdateProductAdStates.mockResolvedValueOnce([{ code: 'INVALID_ARGUMENT', adId: 'ad9', details: 'nope' }] as never);
    selects = [[/LEFT JOIN master_rule_data/, [
      { id: 40, rule_id: 1, master_rule_id: 1, asin: 'B0BACK', paused_ads: JSON.stringify([{ adId: 'ad9' }]) },
    ]]];
    expect(await resumeStoppedRulePauses(pool, data)).toBe(0);
    const state = writes.find((w) => w.sql.startsWith('UPDATE adv_inventory_guard_state SET is_paused = ?'))!;
    expect(state.params).toEqual([1, JSON.stringify([{ adId: 'ad9' }]), 1, 40]);
  });
});
