/**
 * Campaigns in two switched-on AI strategies (That Mouse: 40 such campaigns).
 *
 *  - overlapGroups: every campaign in 2+ active strategies, with each strategy and Autopilot marked.
 *  - resolveOverlap ("Keep in X"): the campaign leaves the other strategies, History records
 *    it; never out of Autopilot's strategy (AUTOPILOT_OWNED, nothing changed).
 *  - The 409 payload names every campaign and strategy; take_over moves the chosen ones.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn(() => ({ query })) }));
vi.mock('../../repositories/tenant-lookup.repository.js', () => ({ requireTenantDbName: vi.fn(async () => 'esf_db_test') }));
vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: {
    updateMasterRule: vi.fn(async () => undefined),
    updateSubRulesCampaignList: vi.fn(async () => undefined),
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

const { rulePresetService, overlapGroups, assertNoActiveOverlap, StrategyConflictError } = await import('../../services/rule-preset.service.js');
const { sendStrategyConflict } = await import('../../controllers/rule-preset.controller.js');
const { advertisingRepository } = await import('../../repositories/advertising.repository.js');
const { autopilotRepository } = await import('../../repositories/autopilot.repository.js');
const { changeEventService } = await import('../../services/change-event.service.js');
const { cantUndoReason } = await import('../../services/change-undo.service.js');

const meta = (preset_name: string) => JSON.stringify({ ai_strategy: true, preset_key: 'x', preset_name, ad_type: 'SPONSORED_PRODUCTS' });
const strategies = [
  { id: 1, name: 'Reduce ACoS · 2 campaigns', campaign_list: JSON.stringify({ c1: 'Camp One', c2: 'Camp Two' }), description: meta('Reduce ACoS') },
  { id: 2, name: 'Scale Winners · 1 campaign', campaign_list: JSON.stringify({ c1: 'Camp One' }), description: meta('Scale Winners') },
  { id: 3, name: 'Autopilot plan', campaign_list: JSON.stringify({ c2: 'Camp Two' }), description: meta('Liquidate') },
];

beforeEach(() => {
  vi.clearAllMocks();
  query.mockResolvedValue([strategies, []]);
  vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([3]));
});

describe('overlapGroups', () => {
  it('lists every campaign in two or more strategies, marking Autopilot', () => {
    const g = overlapGroups(strategies.map((s) => ({ ...s, autopilot: s.id === 3 })));
    expect(g).toEqual([
      { campaign_id: 'c1', campaign_name: 'Camp One', strategies: [{ id: 1, name: 'Reduce ACoS · 2 campaigns', autopilot: false, kind: 'strategy' }, { id: 2, name: 'Scale Winners · 1 campaign', autopilot: false, kind: 'strategy' }] },
      { campaign_id: 'c2', campaign_name: 'Camp Two', strategies: [{ id: 1, name: 'Reduce ACoS · 2 campaigns', autopilot: false, kind: 'strategy' }, { id: 3, name: 'Autopilot plan', autopilot: true, kind: 'strategy' }] },
    ]);
  });

  it('none when every campaign has one strategy', () => {
    expect(overlapGroups([{ ...strategies[0]!, autopilot: false }])).toEqual([]);
  });

  it('listOverlaps reads the active strategies of the marketplace', async () => {
    const out = await rulePresetService.listOverlaps('5', 'M1');
    expect(out.total).toBe(2);
    expect(String(query.mock.calls[0]![0])).toContain("rule_status = 'ACTIVE'");
  });
});

describe('resolveOverlap (Keep in X)', () => {
  it('takes the campaign out of the other strategy, renames its count and records History', async () => {
    const out = await rulePresetService.resolveOverlap('5', { marketplace_id: 'M1', campaign_id: 'c1', keep_master_id: 2 });
    expect(out.removed).toBe(1);
    expect(advertisingRepository.updateMasterRule).toHaveBeenCalledWith('esf_db_test', 1, {
      campaign_list: JSON.stringify({ c2: 'Camp Two' }), name: 'Reduce ACoS · 1 campaign',
    });
    expect(advertisingRepository.updateSubRulesCampaignList).toHaveBeenCalledWith('esf_db_test', 1, JSON.stringify({ c2: 'Camp Two' }));
    expect(advertisingRepository.updateRuleStatus).not.toHaveBeenCalled();
    const rows = vi.mocked(changeEventService.record).mock.calls[0]![1] as unknown;
    expect(rows).toEqual([expect.objectContaining({
      entity_type: 'strategy', entity_id: '1', field: 'campaign_removed', campaign_id: 'c1', campaign_name: 'Camp One',
      old_value: 'Reduce ACoS · 2 campaigns', new_value: 'Scale Winners · 1 campaign', source: 'you',
    })]);
  });

  it('switches off a strategy left with no campaigns', async () => {
    await rulePresetService.resolveOverlap('5', { marketplace_id: 'M1', campaign_id: 'c1', keep_master_id: 1 });
    expect(advertisingRepository.updateRuleStatus).toHaveBeenCalledWith('esf_db_test', 2, 'INACTIVE');
  });

  it('never takes a campaign out of Autopilot: refused, nothing changed', async () => {
    const err = await rulePresetService.resolveOverlap('5', { marketplace_id: 'M1', campaign_id: 'c2', keep_master_id: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(StrategyConflictError);
    expect(err.code).toBe('AUTOPILOT_OWNED');
    expect(err.conflicts).toEqual([expect.objectContaining({ campaign_id: 'c2', strategy_id: 3, autopilot: true })]);
    expect(advertisingRepository.updateMasterRule).not.toHaveBeenCalled();
    expect(changeEventService.record).not.toHaveBeenCalled();
  });

  it('keeping it in Autopilot takes it out of the seller strategy', async () => {
    await rulePresetService.resolveOverlap('5', { marketplace_id: 'M1', campaign_id: 'c2', keep_master_id: 3 });
    expect(advertisingRepository.updateMasterRule).toHaveBeenCalledWith('esf_db_test', 1, expect.objectContaining({ campaign_list: JSON.stringify({ c1: 'Camp One' }) }));
  });

  it('refuses a strategy that no longer runs the campaign', async () => {
    await expect(rulePresetService.resolveOverlap('5', { marketplace_id: 'M1', campaign_id: 'c2', keep_master_id: 2 }))
      .rejects.toThrow(/not switched on for this campaign/);
  });

  it('History does not undo it, and says why', () => {
    expect(cantUndoReason({ id: 1, status: 'applied', source: 'you', entity_type: 'strategy', entity_id: '1', field: 'campaign_removed', old_value: 'A', new_value: 'B' } as never, 1))
      .toMatch(/two strategies again/);
  });
});

describe('the 409 payload and taking campaigns over', () => {
  it('names every conflicting campaign and strategy', async () => {
    const err = await assertNoActiveOverlap('esf_db_test', 'M1', ['c1', 'c9']).catch((e) => e);
    expect(err.code).toBe('STRATEGY_CONFLICT');
    expect(err.conflicts).toEqual([
      { campaign_id: 'c1', campaign_name: 'Camp One', strategy_id: 1, strategy_name: 'Reduce ACoS · 2 campaigns', autopilot: false, kind: 'strategy' },
      { campaign_id: 'c1', campaign_name: 'Camp One', strategy_id: 2, strategy_name: 'Scale Winners · 1 campaign', autopilot: false, kind: 'strategy' },
    ]);
    const json = vi.fn();
    const res = { status: vi.fn(() => ({ json })) };
    expect(sendStrategyConflict(err, res as never)).toBe(true);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ success: false, code: 'STRATEGY_CONFLICT', conflicts: err.conflicts }));
    expect(sendStrategyConflict(new Error('x'), res as never)).toBe(false);
  });

  it('switching a strategy on with take_over moves the chosen campaigns first', async () => {
    vi.mocked(advertisingRepository.getMasterRuleById).mockResolvedValue({
      master: { id: 9, rule_mode: 'AI_STRATEGY', marketplace_id: 'M1', name: 'Mine', campaign_list: JSON.stringify({ c1: 'Camp One' }) } as never,
      subRules: [],
    });
    await expect(rulePresetService.setStrategyStatus('5', 9, 'ACTIVE')).rejects.toBeInstanceOf(StrategyConflictError);
    expect(advertisingRepository.updateRuleStatus).not.toHaveBeenCalled();

    await rulePresetService.setStrategyStatus('5', 9, 'ACTIVE', { take_over_campaign_ids: ['c1'] });
    expect(advertisingRepository.updateMasterRule).toHaveBeenCalledTimes(2); // out of 1 and 2
    expect(advertisingRepository.updateRuleStatus).toHaveBeenLastCalledWith('esf_db_test', 9, 'ACTIVE');
  });
});
