/**
 * One strategy per lever (ad expert review, Nov 2026): a switched-on Rule Book BID rule and an
 * AI bid strategy never set bids on the same campaign. Rules for other levers run alongside.
 *
 *  - utils/bid-lever.util.ts: which sub-rules set bids, which campaigns they run on, taking a
 *    campaign out of a sub-rule.
 *  - rule-preset.service: the 409 (with `kind`), take-over in both directions, the overlap list.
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

const {
  setsBids, formCampaignMap, subRuleCampaigns, bidRuleCampaigns, isScheduledBidRule, withoutCampaigns,
} = await import('../../utils/bid-lever.util.js');
const {
  rulePresetService, overlapGroups, rivalsOf, assertNoActiveOverlap, settleRuleBookBidOverlaps, StrategyConflictError,
} = await import('../../services/rule-preset.service.js');
const { advertisingRepository } = await import('../../repositories/advertising.repository.js');
const { autopilotRepository } = await import('../../repositories/autopilot.repository.js');
const { changeEventService } = await import('../../services/change-event.service.js');

const pick = (...ids: string[]) => ({ campaign_list: ids.map((id) => ({ campaign_id: id, campaign_name: `Camp ${id}` })) });

describe('bid-lever util', () => {
  it('only keyword/target bid actions of a bid rule set bids', () => {
    expect(setsBids({ rule_type: 'keywords', bid_change_type: 'decrease_bids_percent' }, 'bid')).toBe(true);
    expect(setsBids({ rule_type: 'targets', bid_change_type: 'SET_TO' }, 'bid')).toBe(true);
    expect(setsBids({ rule_type: 'keywords', bid_change_type: 'paused' }, 'bid')).toBe(false);
    expect(setsBids({ rule_type: 'keywords', bid_change_type: 'do_nothing' }, 'bid')).toBe(false);
    expect(setsBids({ rule_type: 'products', bid_change_type: 'set_bids' }, 'bid')).toBe(false);
    expect(setsBids({ rule_type: 'campaigns', bid_change_type: 'increase_bids_value' }, 'budget')).toBe(false);
    expect(setsBids({ rule_type: 'keywords', bid_change_type: 'set_bids' }, 'search_term')).toBe(false);
    // Legacy: no master type, the sub-rule carries the action class.
    expect(setsBids({ rule_type: 'bid', bid_change_type: 'INCREASE' }, '')).toBe(true);
  });

  it('reads the campaigns the way the engine does: the form pick first, else the stored list', () => {
    expect(formCampaignMap(JSON.stringify(pick('a', 'b')))).toEqual({ a: 'Camp a', b: 'Camp b' });
    expect(formCampaignMap([])).toBeNull();
    expect(formCampaignMap({ campaign_list: [] })).toBeNull();
    expect(subRuleCampaigns({ filtered_by: pick('a'), campaign_list: JSON.stringify({ a: 'A', z: 'Z' }) })).toEqual({ a: 'Camp a' });
    expect(subRuleCampaigns({ filtered_by: '[]', campaign_list: JSON.stringify({ z: 'Z' }) })).toEqual({ z: 'Z' });
  });

  it('a rule covers the campaigns of its bid sub-rules only', () => {
    const subs = [
      { rule_type: 'keywords', bid_change_type: 'decrease_bids_percent', filtered_by: pick('a') },
      { rule_type: 'keywords', bid_change_type: 'paused', filtered_by: pick('p') },
      { rule_type: 'targets', bid_change_type: 'set_bids', filtered_by: pick('b', 'a') },
    ];
    expect(Object.keys(bidRuleCampaigns(subs, 'bid')).sort()).toEqual(['a', 'b']);
    expect(bidRuleCampaigns(subs, 'search_term')).toEqual({});
  });

  it('only switched-on, scheduled Rule Book rules count', () => {
    expect(isScheduledBidRule({ rule_type: 'bid', rule_status: 'ACTIVE', rule_mode: 'auto-run' })).toBe(true);
    expect(isScheduledBidRule({ rule_type: 'bid', rule_status: 'ACTIVE', rule_mode: null })).toBe(true);
    expect(isScheduledBidRule({ rule_type: 'bid', rule_status: 'INACTIVE' })).toBe(false);
    expect(isScheduledBidRule({ rule_type: 'bid', rule_status: 'ACTIVE', rule_mode: 'manual' })).toBe(false);
    expect(isScheduledBidRule({ rule_type: 'bid', rule_status: 'ACTIVE', rule_mode: 'AI_STRATEGY' })).toBe(false);
    expect(isScheduledBidRule({ rule_type: 'budget', rule_status: 'ACTIVE' })).toBe(false);
    expect(isScheduledBidRule({ rule_type: 'inventory', rule_status: 'ACTIVE' })).toBe(false);
  });

  it('takes campaigns out of both places, and an emptied pick empties the stored list too', () => {
    const sub = { filtered_by: JSON.stringify(pick('a', 'b')), campaign_list: JSON.stringify({ a: 'A', z: 'Z' }) };
    const one = withoutCampaigns(sub, ['a'])!;
    expect(JSON.parse(one.filtered_by).campaign_list.map((c: { campaign_id: string }) => c.campaign_id)).toEqual(['b']);
    expect(JSON.parse(one.campaign_list)).toEqual({ z: 'Z' });
    expect(one.left).toBe(1);

    const all = withoutCampaigns(sub, ['a', 'b'])!;
    expect(JSON.parse(all.campaign_list)).toEqual({}); // z never ran: it must not start running now
    expect(all.left).toBe(0);
    expect(withoutCampaigns(sub, ['x'])).toBeNull();
  });
});

const meta = (preset_name: string) => JSON.stringify({ ai_strategy: true, preset_key: 'x', preset_name, ad_type: 'SPONSORED_PRODUCTS' });
const strategies = [
  { id: 1, name: 'Reduce ACoS · 2 campaigns', campaign_list: JSON.stringify({ c1: 'Camp One', c2: 'Camp Two' }), description: meta('Reduce ACoS') },
  { id: 3, name: 'Autopilot plan', campaign_list: JSON.stringify({ c3: 'Camp Three' }), description: meta('Liquidate') },
];
const ruleMasters = [
  { id: 20, name: 'Cut wasters', rule_type: 'bid', rule_status: 'ACTIVE', rule_mode: 'auto-run', campaign_list: '[]', description: null },
  { id: 21, name: 'Raise winners', rule_type: 'bid', rule_status: 'ACTIVE', rule_mode: 'auto-run', campaign_list: JSON.stringify({ c1: 'Camp One' }), description: null },
];
const ruleSubs = [
  { id: 200, master_rule_id: 20, rule_type: 'keywords', bid_change_type: 'decrease_bids_percent', filtered_by: JSON.stringify(pick('c1')), campaign_list: '{}' },
  { id: 201, master_rule_id: 20, rule_type: 'keywords', bid_change_type: 'paused', filtered_by: JSON.stringify(pick('c1')), campaign_list: '{}' },
  { id: 210, master_rule_id: 21, rule_type: 'keywords', bid_change_type: 'increase_bids_percent', filtered_by: JSON.stringify(pick('c1', 'c9')), campaign_list: '{}' },
];

beforeEach(() => {
  vi.clearAllMocks();
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM rule_management')) return [ruleSubs, []];
    if (sql.includes("COALESCE(rule_type, '') IN")) return [ruleMasters, []];
    return [strategies, []];
  });
  vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([3]));
});

describe('overlaps between AI strategies and Rule Book bid rules', () => {
  it('lists a campaign in a strategy and a rule; never one shared only by rules', () => {
    const owners = [
      { id: 1, name: 'S', campaign_list: { c1: 'One', c2: 'Two' }, autopilot: false, kind: 'strategy' as const },
      { id: 20, name: 'R1', campaign_list: { c1: 'One', c5: 'Five' }, autopilot: false, kind: 'rule' as const },
      { id: 21, name: 'R2', campaign_list: { c5: 'Five' }, autopilot: false, kind: 'rule' as const },
    ];
    expect(overlapGroups(owners)).toEqual([{
      campaign_id: 'c1', campaign_name: 'One',
      strategies: [{ id: 1, name: 'S', autopilot: false, kind: 'strategy' }, { id: 20, name: 'R1', autopilot: false, kind: 'rule' }],
    }]);
    expect(rivalsOf(owners, 'rule').map((o) => o.id)).toEqual([1]);
    expect(rivalsOf(owners, 'strategy').map((o) => o.id)).toEqual([1, 20, 21]);
  });

  it('listOverlaps reads both sides', async () => {
    const out = await rulePresetService.listOverlaps('5', 'M1');
    expect(out.records).toEqual([expect.objectContaining({
      campaign_id: 'c1',
      strategies: [
        { id: 1, name: 'Reduce ACoS · 2 campaigns', autopilot: false, kind: 'strategy' },
        { id: 20, name: 'Cut wasters', autopilot: false, kind: 'rule' },
        { id: 21, name: 'Raise winners', autopilot: false, kind: 'rule' },
      ],
    })]);
  });

  it('switching an AI strategy on over a Rule Book bid rule: 409 naming the rule', async () => {
    const err = await assertNoActiveOverlap('esf_db_test', 'M1', ['c9'], 99).catch((e) => e);
    expect(err).toBeInstanceOf(StrategyConflictError);
    expect(err.code).toBe('STRATEGY_CONFLICT');
    expect(err.conflicts).toEqual([{ campaign_id: 'c9', campaign_name: 'Camp c9', strategy_id: 21, strategy_name: 'Raise winners', autopilot: false, kind: 'rule' }]);
    expect(err.message).toMatch(/bids set by the Rule Book rule "Raise winners"/);
  });

  it('a Rule Book rule is checked against AI strategies only', async () => {
    const save = (subs: Array<Record<string, unknown>>) => settleRuleBookBidOverlaps('esf_db_test', {
      name: 'New rule', marketplace_id: 'M1', rule_type: 'bid', rule_status: 'ACTIVE', rule_mode: 'auto-run', subs,
    }, undefined);
    // c9 is only in other Rule Book rules: fine.
    await expect(save([{ rule_type: 'keywords', bid_change_type: 'set_bids', filtered_by: pick('c9') }])).resolves.toBeUndefined();
    // c2 is in an AI strategy: refused.
    const err = await save([{ rule_type: 'keywords', bid_change_type: 'set_bids', filtered_by: pick('c2') }]).catch((e) => e);
    expect(err.conflicts).toEqual([expect.objectContaining({ campaign_id: 'c2', strategy_id: 1, kind: 'strategy' })]);
    // A pause-only sub-rule, a search-term rule, a manual or switched-off rule: no check at all.
    await expect(save([{ rule_type: 'keywords', bid_change_type: 'paused', filtered_by: pick('c2') }])).resolves.toBeUndefined();
    for (const over of [{ rule_type: 'search_term' }, { rule_mode: 'manual' }, { rule_status: 'INACTIVE' }]) {
      await expect(settleRuleBookBidOverlaps('esf_db_test', {
        name: 'x', marketplace_id: 'M1', rule_type: 'bid', rule_status: 'ACTIVE', rule_mode: 'auto-run', ...over,
        subs: [{ rule_type: 'keywords', bid_change_type: 'set_bids', filtered_by: pick('c2') }],
      }, undefined)).resolves.toBeUndefined();
    }
    expect(advertisingRepository.updateMasterRule).not.toHaveBeenCalled();
  });

  it('a Rule Book rule taking a campaign over takes it out of the AI strategy', async () => {
    await settleRuleBookBidOverlaps('esf_db_test', {
      id: 30, name: 'New rule', marketplace_id: 'M1', rule_type: 'bid', rule_status: 'ACTIVE', rule_mode: 'auto-run',
      subs: [{ rule_type: 'keywords', bid_change_type: 'set_bids', filtered_by: pick('c2') }],
    }, ['c2']);
    expect(advertisingRepository.updateMasterRule).toHaveBeenCalledWith('esf_db_test', 1, {
      campaign_list: JSON.stringify({ c1: 'Camp One' }), name: 'Reduce ACoS · 1 campaign',
    });
    expect(advertisingRepository.updateSubRuleCampaigns).not.toHaveBeenCalled(); // other Rule Book rules untouched
  });

  it('never takes a campaign out of Autopilot for a Rule Book rule', async () => {
    const err = await settleRuleBookBidOverlaps('esf_db_test', {
      id: 30, name: 'New rule', marketplace_id: 'M1', rule_type: 'bid', rule_status: 'ACTIVE', rule_mode: 'auto-run',
      subs: [{ rule_type: 'keywords', bid_change_type: 'set_bids', filtered_by: pick('c3') }],
    }, ['c3']).catch((e) => e);
    expect(err.code).toBe('AUTOPILOT_OWNED');
    expect(err.conflicts).toEqual([expect.objectContaining({ campaign_id: 'c3', autopilot: true, kind: 'strategy' })]);
    expect(advertisingRepository.updateMasterRule).not.toHaveBeenCalled();
  });

  it('"Keep in the AI strategy": the campaign leaves the rule bid sub-rules, History says so, an emptied rule switches off', async () => {
    const out = await rulePresetService.resolveOverlap('5', { marketplace_id: 'M1', campaign_id: 'c1', keep_master_id: 1 });
    expect(out.removed).toBe(2);
    // Rule 20: only its bid sub-rule loses c1 (the pause sub-rule keeps it, so the rule stays on).
    expect(advertisingRepository.updateSubRuleCampaigns).toHaveBeenCalledWith('esf_db_test', 200, JSON.stringify({ campaign_list: [] }), '{}');
    expect(advertisingRepository.updateSubRuleCampaigns).not.toHaveBeenCalledWith('esf_db_test', 201, expect.anything(), expect.anything());
    expect(advertisingRepository.updateRuleStatus).not.toHaveBeenCalledWith('esf_db_test', 20, 'INACTIVE');
    // Rule 21: c1 leaves its pick and its stored master list; it still runs c9.
    expect(advertisingRepository.updateSubRuleCampaigns).toHaveBeenCalledWith('esf_db_test', 210, JSON.stringify(pick('c9')), '{}');
    expect(advertisingRepository.updateMasterRule).toHaveBeenCalledWith('esf_db_test', 21, { campaign_list: '{}' });
    expect(advertisingRepository.updateRuleStatus).not.toHaveBeenCalledWith('esf_db_test', 21, 'INACTIVE');
    const rows = vi.mocked(changeEventService.record).mock.calls[0]![1] as unknown;
    expect(rows).toEqual([
      expect.objectContaining({ entity_type: 'rule', entity_id: '20', field: 'campaign_removed', campaign_id: 'c1', old_value: 'Cut wasters', new_value: 'Reduce ACoS · 2 campaigns' }),
      expect.objectContaining({ entity_type: 'rule', entity_id: '21', field: 'campaign_removed', campaign_id: 'c1' }),
    ]);
    expect(out.message).toMatch(/Only "Reduce ACoS · 2 campaigns" runs this campaign now/);
  });

  it('"Keep in the rule": the campaign leaves the AI strategy only', async () => {
    const out = await rulePresetService.resolveOverlap('5', { marketplace_id: 'M1', campaign_id: 'c1', keep_master_id: 20 });
    expect(out.removed).toBe(1);
    expect(advertisingRepository.updateMasterRule).toHaveBeenCalledWith('esf_db_test', 1, expect.objectContaining({ campaign_list: JSON.stringify({ c2: 'Camp Two' }) }));
    expect(advertisingRepository.updateSubRuleCampaigns).not.toHaveBeenCalled();
    expect(out.message).toMatch(/"Cut wasters" sets this campaign's bids now/);
  });

  it('a rule left with no campaign at all is switched off', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM rule_management')) return [[ruleSubs[0]], []];
      if (sql.includes("COALESCE(rule_type, '') IN")) return [[ruleMasters[0]], []];
      return [strategies, []];
    });
    const out = await rulePresetService.resolveOverlap('5', { marketplace_id: 'M1', campaign_id: 'c1', keep_master_id: 1 });
    expect(out.switched_off).toEqual([20]);
    expect(advertisingRepository.updateRuleStatus).toHaveBeenCalledWith('esf_db_test', 20, 'INACTIVE');
  });

  it('switching an AI strategy on with take_over moves the campaign out of the rule first', async () => {
    vi.mocked(advertisingRepository.getMasterRuleById).mockResolvedValue({
      master: { id: 9, rule_mode: 'AI_STRATEGY', marketplace_id: 'M1', name: 'Mine', campaign_list: JSON.stringify({ c9: 'Camp c9' }) } as never,
      subRules: [],
    });
    await expect(rulePresetService.setStrategyStatus('5', 9, 'ACTIVE')).rejects.toBeInstanceOf(StrategyConflictError);
    expect(advertisingRepository.updateRuleStatus).not.toHaveBeenCalled();
    await rulePresetService.setStrategyStatus('5', 9, 'ACTIVE', { take_over_campaign_ids: ['c9'] });
    expect(advertisingRepository.updateSubRuleCampaigns).toHaveBeenCalledWith('esf_db_test', 210, JSON.stringify(pick('c1')), '{}');
    expect(advertisingRepository.updateRuleStatus).toHaveBeenLastCalledWith('esf_db_test', 9, 'ACTIVE');
  });

  it('an unreadable rule list never blocks an AI strategy (AI vs AI still checked)', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("COALESCE(rule_type, '') IN")) throw new Error('db down');
      return [strategies, []];
    });
    await expect(assertNoActiveOverlap('esf_db_test', 'M1', ['c9'])).resolves.toBeUndefined();
    await expect(assertNoActiveOverlap('esf_db_test', 'M1', ['c1'], 99)).rejects.toBeInstanceOf(StrategyConflictError);
  });
});
