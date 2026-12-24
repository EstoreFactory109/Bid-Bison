/**
 * Ask me first, before approval: the plan's campaigns get "Cut Wasted Spend (Autopilot)" (one per
 * ad type), campaigns an approved Autopilot strategy runs keep it, and a strategy conflict only
 * drops the campaigns another owner holds.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../repositories/autopilot.repository.js', () => ({
  autopilotRepository: {
    wasteGuardIds: vi.fn(),
    setWasteGuardIds: vi.fn(),
    listOwnMasterIds: vi.fn(),
  },
}));
vi.mock('../../services/rule-preset.service.js', () => {
  class StrategyConflictError extends Error {
    constructor(message: string, readonly conflicts: Array<{ campaign_id: string }> = []) { super(message); }
  }
  return {
    StrategyConflictError,
    rulePresetService: { deleteStrategy: vi.fn(), listActiveStrategies: vi.fn(), bulkApplyPreset: vi.fn() },
  };
});

import { autopilotWasteGuardService } from '../../services/autopilot-waste-guard.service.js';
import { autopilotRepository } from '../../repositories/autopilot.repository.js';
import { rulePresetService, StrategyConflictError } from '../../services/rule-preset.service.js';

const repo = autopilotRepository as unknown as Record<string, ReturnType<typeof vi.fn>>;
const presets = rulePresetService as unknown as Record<string, ReturnType<typeof vi.fn>>;

const settings = { mode: 'suggest', paused_at: null, target_acos: 30, bid_floor: 0.2, bid_ceiling: 2 } as never;
const plan = { assignments: [
  { campaignId: 'sp1', presetKey: 'x' }, { campaignId: 'sp2', presetKey: 'x' }, { campaignId: 'sb1', presetKey: 'y' },
] } as never;
const snapshot = { campaigns: [
  { campaignId: 'sp1', campaignName: 'SP one', adType: 'SP' },
  { campaignId: 'sp2', campaignName: 'SP two', adType: 'SP' },
  { campaignId: 'sb1', campaignName: 'SB one', adType: 'SPONSORED_BRANDS' },
] } as never;

beforeEach(() => {
  vi.clearAllMocks();
  repo['wasteGuardIds']!.mockResolvedValue([]);
  repo['setWasteGuardIds']!.mockResolvedValue(undefined);
  repo['listOwnMasterIds']!.mockResolvedValue(new Set<number>());
  presets['listActiveStrategies']!.mockResolvedValue({ records: [], total: 0 });
  presets['deleteStrategy']!.mockResolvedValue(undefined);
  let id = 100;
  presets['bulkApplyPreset']!.mockImplementation(async () => ({ ids: [++id] }));
});

describe('autopilotWasteGuardService.sync', () => {
  it('one switched-on guard per ad type over the plan campaigns, run by the next AI check', async () => {
    const n = await autopilotWasteGuardService.sync('9', 'db', 'M', settings, plan, snapshot);
    expect(n).toBe(3);
    const calls = presets['bulkApplyPreset']!.mock.calls.map((c) => c[1]);
    expect(calls.map((c) => c.preset_key).sort()).toEqual(['waste_guard_sb', 'waste_guard_sp']);
    for (const c of calls) {
      expect(c.activate).toBe(true);
      expect(c.run_now).toBe(false);
      expect(c.target_acos).toBe(30);
    }
    expect(repo['setWasteGuardIds']!).toHaveBeenLastCalledWith('db', 'M', [101, 102]);
  });

  it('removes the previous guard first, and does nothing more outside Ask me first', async () => {
    repo['wasteGuardIds']!.mockResolvedValue([7, 8]);
    const n = await autopilotWasteGuardService.sync('9', 'db', 'M', { ...(settings as object), mode: 'auto' } as never, plan, snapshot);
    expect(n).toBe(0);
    expect(presets['deleteStrategy']!.mock.calls.map((c) => c[1])).toEqual([7, 8]);
    expect(presets['bulkApplyPreset']!).not.toHaveBeenCalled();
  });

  it('campaigns an approved Autopilot strategy runs keep it', async () => {
    repo['listOwnMasterIds']!.mockResolvedValue(new Set([50]));
    presets['listActiveStrategies']!.mockResolvedValue({ records: [{ id: 50, rule_status: 'ACTIVE', campaign_list: { sp1: '' } }], total: 1 });
    await autopilotWasteGuardService.sync('9', 'db', 'M', settings, plan, snapshot);
    const sp = presets['bulkApplyPreset']!.mock.calls.map((c) => c[1]).find((c) => c.preset_key === 'waste_guard_sp');
    expect(sp.campaigns.map((c: { campaign_id: string }) => c.campaign_id)).toEqual(['sp2']);
  });

  it('a conflict leaves those campaigns to their owner and guards the rest', async () => {
    presets['bulkApplyPreset']!
      .mockRejectedValueOnce(new StrategyConflictError('taken', [{ campaign_id: 'sp1' } as never]))
      .mockResolvedValue({ ids: [200] });
    const n = await autopilotWasteGuardService.sync('9', 'db', 'M', settings, plan, snapshot);
    expect(n).toBe(2);
    const second = presets['bulkApplyPreset']!.mock.calls[1]![1];
    expect(second.campaigns.map((c: { campaign_id: string }) => c.campaign_id)).toEqual(['sp2']);
  });

  it('a column that cannot be written creates nothing (no strategy without an owner)', async () => {
    repo['setWasteGuardIds']!.mockRejectedValue(new Error("Unknown column 'waste_guard_ids'"));
    await expect(autopilotWasteGuardService.sync('9', 'db', 'M', settings, plan, snapshot)).rejects.toThrow();
    expect(presets['bulkApplyPreset']!).not.toHaveBeenCalled();
  });
});
