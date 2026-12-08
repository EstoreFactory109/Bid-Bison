/**
 * Saving a stock rule: refused (409) when a product is already in another stock rule, read
 * the way the guard reads products (ASIN list, else the products advertised in its campaigns,
 * else every product). The form's "taken" list is built the same way.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../repositories/user.repository.js', () => ({ userRepository: { findById: vi.fn(async () => ({ id: '192', db_name: 'esf_db_test' })) } }));
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query: async () => [[]] }) }));
const resolve = vi.fn();
vi.mock('../../repositories/inventory.repository.js', async (orig) => ({
  ...(await orig<typeof import('../../repositories/inventory.repository.js')>()),
  resolveGuardAsins: (...a: unknown[]) => resolve(...a),
}));
vi.mock('../../services/lifecycle-activation.service.js', () => ({ lifecycleActivationService: { activationChanged: vi.fn(async () => undefined) } }));

const { advertisingService } = await import('../../services/advertising.service.js');
const { advertisingRepository } = await import('../../repositories/advertising.repository.js');
const MKT = 'A1F83G8C2ARO7P';

const sub = (campaigns: Record<string, string>, asins: string[]) =>
  ({ rule_type: 'products', campaign_list: JSON.stringify(campaigns), asin_included: JSON.stringify(asins), criteria: '[]', negative_criteria: '[]', filtered_by: '[]' });
const body = (campaigns: Record<string, string>, asins: string[]) => ({
  name: 'New', rule_type: 'inventory', advertising_type: 'SPONSORED_PRODUCTS', rule_mode: 'auto-run', rule_status: 'ACTIVE',
  schedule_type: 'daily', marketplace_id: MKT, campaign_list: {},
  sub_rules: [{ rule_name: 'New', rule_type: 'products', bid_change_type: 'paused', campaign_list: campaigns, asin_included: asins,
    criteria: [{ attribute: 'days_of_stock', operator: '<', value: 7 }], negative_criteria: [], filtered_by: [], time_periods: [] }],
});

let created: { mock: { calls: unknown[][] } };
beforeEach(() => {
  vi.restoreAllMocks();
  resolve.mockReset();
  // Campaign C1 advertises B1 and B2.
  resolve.mockImplementation(async (_pool: unknown, _m: string, campaigns: string[], asins: string[]) =>
    asins.length ? asins : campaigns.includes('C1') ? ['B1', 'B2'] : []);
  created = vi.spyOn(advertisingRepository, 'createMasterRule').mockResolvedValue(77 as never);
  vi.spyOn(advertisingRepository, 'createSubRule').mockResolvedValue(undefined as never);
});

const existing = (subs: Array<Record<string, unknown>>, rule_status = 'ACTIVE') =>
  vi.spyOn(advertisingRepository, 'listStockRulesWithSubs').mockResolvedValue([{ id: 5, name: 'Low stock', rule_status, subs }] as never);

describe('one stock rule per product', () => {
  it('refuses a product that another rule watches through its campaigns', async () => {
    existing([sub({ C1: 'Camp 1' }, [])]);
    await expect(advertisingService.createRule('192', body({}, ['B2', 'B9']) as never))
      .rejects.toThrow('This product is already in the stock rule "Low stock": B2.');
    expect(created).not.toHaveBeenCalled();
  });

  it('refuses a rule on every product while another switched-on rule exists', async () => {
    existing([sub({}, ['B7'])]);
    await expect(advertisingService.createRule('192', body({}, []) as never)).rejects.toThrow(/already watches some of your products/);
  });

  it("a switched-off rule, or Autopilot's own, does not block (reviewer: sellers locked out)", async () => {
    existing([sub({}, [])], 'INACTIVE');
    await expect(advertisingService.createRule('192', body({}, ['B1']) as never)).resolves.toMatchObject({ id: 77 });
    vi.spyOn(advertisingRepository, 'listStockRulesWithSubs').mockResolvedValue([
      { id: 9, name: 'Stock guard (by Bid Bison AI)', rule_status: 'ACTIVE', subs: [sub({}, [])] },
    ] as never);
    await expect(advertisingService.createRule('192', body({}, ['B1']) as never)).resolves.toMatchObject({ id: 77 });
    expect((await advertisingService.stockRuleTaken('192', MKT, null)).all_rules).toEqual([]);
  });

  it('a rule saved off is not checked; switching it on is', async () => {
    existing([sub({ C1: 'Camp 1' }, [])]);
    await expect(advertisingService.createRule('192', { ...body({}, ['B1']), rule_status: 'INACTIVE' } as never)).resolves.toMatchObject({ id: 77 });
    vi.spyOn(advertisingRepository, 'getMasterRuleById').mockResolvedValue({
      master: { id: 8, name: 'Mine', rule_type: 'inventory', rule_status: 'INACTIVE', marketplace_id: MKT }, subRules: [sub({}, ['B1'])],
    } as never);
    const status = vi.spyOn(advertisingRepository, 'updateRuleStatus').mockResolvedValue(undefined as never);
    await expect(advertisingService.updateRuleStatus('192', 8, 'ACTIVE')).rejects.toThrow('This product is already in the stock rule "Low stock": B1.');
    expect(status).not.toHaveBeenCalled();
  });

  it('a campaign-limited rule is told to pick products by ASIN', async () => {
    existing([sub({}, ['B2'])]);
    await expect(advertisingService.createRule('192', body({ C1: 'Camp 1' }, []) as never)).rejects.toThrow(/Pick this rule.s products by ASIN instead/);
  });

  it('saves when the products are different', async () => {
    existing([sub({ C1: 'Camp 1' }, [])]);
    await expect(advertisingService.createRule('192', body({}, ['B9']) as never)).resolves.toMatchObject({ id: 77 });
  });

  it('the rule being edited does not count as taken', async () => {
    existing([sub({}, ['B1'])]);
    const taken = await advertisingService.stockRuleTaken('192', MKT, 5);
    expect(taken).toEqual({ all_rules: [], asins: {}, campaigns: {} });
  });

  it('the form learns which products and campaigns are taken', async () => {
    vi.spyOn(advertisingRepository, 'listStockRulesWithSubs').mockResolvedValue([
      { id: 5, name: 'By campaign', rule_status: 'ACTIVE', subs: [sub({ C1: 'Camp 1' }, [])] },
      { id: 6, name: 'By ASIN', rule_status: 'ACTIVE', subs: [sub({ C2: 'Camp 2' }, ['B3'])] },
      { id: 7, name: 'Everything', rule_status: 'ACTIVE', subs: [sub({}, [])] },
      { id: 8, name: 'Off', rule_status: 'INACTIVE', subs: [sub({}, ['B8'])] },
    ] as never);
    const taken = await advertisingService.stockRuleTaken('192', MKT, null);
    expect(taken.all_rules).toEqual([{ id: 7, name: 'Everything', rule_status: 'ACTIVE' }]);
    expect(Object.keys(taken.asins).sort()).toEqual(['B1', 'B2', 'B3']);
    // A rule with an ASIN list does not claim its campaigns (the guard ignores them).
    expect(taken.campaigns).toEqual({ C1: [{ id: 5, name: 'By campaign' }] });
  });
});
