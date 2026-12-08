/**
 * "Keep all in X" (That Mouse: 40 campaigns in both "Maintain ACoS" and "Reduce ACoS").
 *
 *  - planKeepAll: worked out on the current owners before anything is written. Moves only
 *    campaigns X still runs AND something else still sets bids on; never takes a campaign out
 *    of Autopilot; says which rival is left empty (switched off).
 *  - resolveOverlapAll: a dry run writes nothing; the real run goes through takeCampaignsOver
 *    (lists, History, switch-off) and never calls Amazon.
 *  - The controller refuses a request it cannot read.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn(() => ({ query })) }));
vi.mock('../../repositories/tenant-lookup.repository.js', () => ({ requireTenantDbName: vi.fn(async () => 'esf_db_test') }));
vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: {
    updateMasterRule: vi.fn(async () => undefined),
    updateSubRulesCampaignList: vi.fn(async () => undefined),
    updateSubRuleCampaigns: vi.fn(async () => undefined),
    updateRuleStatus: vi.fn(async () => undefined),
    getMasterRuleById: vi.fn(),
  },
}));
vi.mock('../../repositories/autopilot.repository.js', () => ({
  autopilotRepository: { listOwnMasterIds: vi.fn(async () => new Set<number>()) },
}));
vi.mock('../../services/change-event.service.js', () => ({ changeEventService: { record: vi.fn(async () => 1) } }));
vi.mock('../../lib/queue.js', () => ({ ruleEvaluationQueue: { add: vi.fn() } }));
vi.mock('../../services/lifecycle-activation.service.js', () => ({ lifecycleActivationService: { activationChanged: vi.fn() } }));

const { rulePresetService, planKeepAll, ruleAfterRemoval, KEEP_ALL_MAX_CAMPAIGNS } = await import('../../services/rule-preset.service.js');
const { rulePresetController } = await import('../../controllers/rule-preset.controller.js');
const { advertisingRepository } = await import('../../repositories/advertising.repository.js');
const { autopilotRepository } = await import('../../repositories/autopilot.repository.js');
const { changeEventService } = await import('../../services/change-event.service.js');

const meta = (preset_name: string) => JSON.stringify({ ai_strategy: true, preset_key: 'x', preset_name, ad_type: 'SPONSORED_PRODUCTS' });
// 1 Maintain runs c1 c2 c3 c4; 2 Reduce runs c1 c2; 3 (Autopilot) runs c3.
const rows = [
  { id: 1, name: 'Maintain ACoS · 4 campaigns', campaign_list: JSON.stringify({ c1: 'One', c2: 'Two', c3: 'Three', c4: 'Four' }), description: meta('Maintain ACoS') },
  { id: 2, name: 'Reduce ACoS · 2 campaigns', campaign_list: JSON.stringify({ c1: 'One', c2: 'Two' }), description: meta('Reduce ACoS') },
  { id: 3, name: 'Autopilot plan', campaign_list: JSON.stringify({ c3: 'Three' }), description: meta('Liquidate') },
];
const owners = rows.map((r) => ({ ...r, autopilot: r.id === 3, kind: 'strategy' as const }));

beforeEach(() => {
  vi.clearAllMocks();
  query.mockResolvedValue([rows, []]);
  vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([3]));
});

describe('planKeepAll', () => {
  it('moves the shared campaigns and says the rival is left empty', () => {
    const p = planKeepAll(owners, 1, ['c1', 'c2']);
    expect(p.move).toEqual(['c1', 'c2']);
    expect(p.from).toEqual([{ id: 2, name: 'Reduce ACoS · 2 campaigns', kind: 'strategy', campaigns: 2, switched_off: true }]);
  });

  it('never takes a campaign out of Autopilot, and names the ones it left alone', () => {
    const p = planKeepAll(owners, 1, ['c1', 'c3', 'c4', 'c9']);
    expect(p.move).toEqual(['c1']);
    expect(p.autopilot).toEqual(['c3']);
    expect(p.no_overlap).toEqual(['c4']);
    expect(p.not_in_keep).toEqual(['c9']);
    expect(p.from).toEqual([{ id: 2, name: 'Reduce ACoS · 2 campaigns', kind: 'strategy', campaigns: 1, switched_off: false }]);
  });

  it('keeping the other side empties the bigger strategy of only those campaigns', () => {
    const p = planKeepAll(owners, 2, ['c1', 'c2']);
    expect(p.from).toEqual([{ id: 1, name: 'Maintain ACoS · 4 campaigns', kind: 'strategy', campaigns: 2, switched_off: false }]);
  });

  it('keeping it in Autopilot takes it out of the seller strategy', () => {
    expect(planKeepAll(owners, 3, ['c3']).move).toEqual(['c3']);
  });

  it('nothing to do when X is not switched on any more', () => {
    const p = planKeepAll(owners, 99, ['c1', 'c1']);
    expect(p.keep).toBeNull();
    expect(p.move).toEqual([]);
    expect(p.not_in_keep).toEqual(['c1']);
  });

  it('a Rule Book rule is switched off only when no sub-rule keeps a campaign', () => {
    const bid = { id: 11, rule_type: 'bid', bid_change_type: 'increase_bids_percent', campaign_list: JSON.stringify({ c1: 'One' }), filtered_by: '{}' };
    const pause = { id: 12, rule_type: 'keyword', bid_change_type: 'pause', campaign_list: JSON.stringify({ c1: 'One' }), filtered_by: '{}' };
    expect(ruleAfterRemoval({ subs: [bid], rule_type: 'bid' }, ['c1']).emptied).toBe(true);
    expect(ruleAfterRemoval({ subs: [bid, pause], rule_type: 'bid' }, ['c1']).emptied).toBe(false);
    expect(ruleAfterRemoval({ subs: [bid], rule_type: 'bid' }, ['c1']).updates).toEqual([
      expect.objectContaining({ id: 11, campaign_list: '{}' }),
    ]);
  });
});

describe('resolveOverlapAll', () => {
  it('a dry run writes nothing and returns the plan', async () => {
    const out = await rulePresetService.resolveOverlapAll('5', { marketplace_id: 'M1', keep_master_id: 1, campaign_ids: ['c1', 'c2', 'c3'], dry_run: true });
    expect(out).toMatchObject({ dry_run: true, campaigns: 2, removed: 0, skipped: { autopilot: 1, not_in_keep: 0, no_overlap: 0 } });
    expect(out.from).toEqual([expect.objectContaining({ id: 2, switched_off: true })]);
    expect(advertisingRepository.updateMasterRule).not.toHaveBeenCalled();
    expect(advertisingRepository.updateRuleStatus).not.toHaveBeenCalled();
    expect(changeEventService.record).not.toHaveBeenCalled();
  });

  it('the real run moves them, switches the empty rival off and records each in History', async () => {
    const out = await rulePresetService.resolveOverlapAll('5', { marketplace_id: 'M1', keep_master_id: 1, campaign_ids: ['c1', 'c2', 'c3'], dry_run: false });
    expect(out).toMatchObject({ dry_run: false, campaigns: 2, removed: 2, switched_off: [2] });
    expect(out.message).toBe('Done. Only "Maintain ACoS · 4 campaigns" runs 2 campaigns now. One strategy or rule was left with no campaigns and switched off.');
    // Only strategy 2 is touched; Autopilot's c3 stays where it is.
    expect(vi.mocked(advertisingRepository.updateMasterRule).mock.calls.map((c) => c[1])).toEqual([2]);
    expect(advertisingRepository.updateRuleStatus).toHaveBeenCalledWith('esf_db_test', 2, 'INACTIVE');
    const history = vi.mocked(changeEventService.record).mock.calls[0]![1] as unknown as Array<Record<string, unknown>>;
    expect(history.map((h) => h['campaign_id'])).toEqual(['c1', 'c2']);
    expect(history[0]).toMatchObject({ field: 'campaign_removed', source: 'you', new_value: 'Maintain ACoS · 4 campaigns' });
  });

  it('nothing to move: says so and writes nothing', async () => {
    const out = await rulePresetService.resolveOverlapAll('5', { marketplace_id: 'M1', keep_master_id: 1, campaign_ids: ['c4'], dry_run: false });
    expect(out.campaigns).toBe(0);
    expect(out.message).toMatch(/already/);
    expect(advertisingRepository.updateMasterRule).not.toHaveBeenCalled();
  });

  it('refuses a strategy that is no longer switched on', async () => {
    await expect(rulePresetService.resolveOverlapAll('5', { marketplace_id: 'M1', keep_master_id: 99, campaign_ids: ['c1'], dry_run: true }))
      .rejects.toThrow(/not switched on any more/);
  });
});

describe('POST /rule-presets/overlaps/resolve-all', () => {
  const call = async (body: unknown) => {
    const json = vi.fn();
    const res = { status: vi.fn(() => ({ json })) };
    await rulePresetController.resolveOverlapAll({ body, user: { id: '5' } } as never, res as never);
    return { status: (res.status.mock.calls[0] as unknown as [number])[0], body: json.mock.calls[0]![0] };
  };

  it('refuses a request it cannot read', async () => {
    expect((await call({ marketplace_id: 'M1', keep_master_id: 1 })).status).toBe(400);
    expect((await call({ marketplace_id: 'M1', keep_master_id: 1, campaign_ids: [] })).status).toBe(400);
    expect((await call({ marketplace_id: 'M1', keep_master_id: 1, campaign_ids: ['c1'], dry_run: 'yes' })).status).toBe(400);
    const many = Array.from({ length: KEEP_ALL_MAX_CAMPAIGNS + 1 }, (_, i) => `c${i}`);
    expect((await call({ marketplace_id: 'M1', keep_master_id: 1, campaign_ids: many })).status).toBe(400);
    expect(advertisingRepository.updateMasterRule).not.toHaveBeenCalled();
  });

  it('a strategy switched off meanwhile is a 409', async () => {
    expect((await call({ marketplace_id: 'M1', keep_master_id: 99, campaign_ids: ['c1'], dry_run: true })).status).toBe(409);
  });

  it('a request without dry_run is only a preview', async () => {
    const r = await call({ marketplace_id: 'M1', keep_master_id: 1, campaign_ids: ['c1', 'c2'] });
    expect(r.body.data).toMatchObject({ dry_run: true, campaigns: 2 });
    expect(advertisingRepository.updateMasterRule).not.toHaveBeenCalled();
  });

  it('runs the dry run when asked', async () => {
    const r = await call({ marketplace_id: 'M1', keep_master_id: 1, campaign_ids: ['c1', 'c2'], dry_run: true });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ dry_run: true, campaigns: 2 });
    expect(advertisingRepository.updateMasterRule).not.toHaveBeenCalled();
  });
});

describe('campaignOwners', () => {
  it('lists every owner of each campaign, Autopilot marked', async () => {
    const { campaignOwners } = await import('../../services/rule-preset.service.js');
    const out = campaignOwners(owners);
    expect(out['c1']!.map((o) => o.id)).toEqual([1, 2]);
    expect(out['c3']).toEqual([
      { id: 1, name: 'Maintain ACoS · 4 campaigns', autopilot: false, kind: 'strategy' },
      { id: 3, name: 'Autopilot plan', autopilot: true, kind: 'strategy' },
    ]);
    expect(out['c9']).toBeUndefined();
  });
});
