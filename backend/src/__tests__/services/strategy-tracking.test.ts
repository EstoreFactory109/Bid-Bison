/**
 * Per-strategy tracking on the AI Strategies page, and "Change strategy".
 *
 *   compareWindows       equal windows either side of the apply date; nothing under 7 days
 *   totalsForCampaigns   only the strategy's own campaigns are counted
 *   changeStrategy       keeps the id and on/off state, rewrites the tiers, refuses what it must
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(async () => ({ db_name: 'esf_db_test' })) },
}));
vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: {
    getMasterRuleById: vi.fn(),
    updateMasterRule: vi.fn(async () => undefined),
    deleteSubRulesByMasterId: vi.fn(async () => undefined),
    maxSubRuleId: vi.fn(async () => 40),
    deleteSubRulesUpTo: vi.fn(async () => undefined),
    deleteSubRulesAbove: vi.fn(async () => undefined),
    createSubRule: vi.fn(async () => 1),
    updateRuleStatus: vi.fn(async () => undefined),
  },
}));
vi.mock('../../repositories/autopilot.repository.js', () => ({
  autopilotRepository: { listOwnMasterIds: vi.fn(async () => new Set<number>()) },
}));
vi.mock('../../services/change-event.service.js', () => ({
  changeEventService: { record: vi.fn(async () => 1) },
}));
vi.mock('../../lib/queue.js', () => ({ ruleEvaluationQueue: { add: vi.fn() } }));
vi.mock('../../services/lifecycle-activation.service.js', () => ({
  lifecycleActivationService: { activationChanged: vi.fn() },
}));

import { compareWindows, totalsForCampaigns, hasCoverage } from '../../services/strategy-insights.service.js';
import { rulePresetService } from '../../services/rule-preset.service.js';
import { advertisingRepository } from '../../repositories/advertising.repository.js';
import { autopilotRepository } from '../../repositories/autopilot.repository.js';
import { changeEventService } from '../../services/change-event.service.js';
import { getPresetByKey } from '../../config/rule-presets.js';

describe('compareWindows', () => {
  const today = new Date(Date.UTC(2026, 9, 13));

  it('waits until there are 7 days after applying', () => {
    const w = compareWindows(Date.UTC(2026, 9, 9) / 1000, today);
    expect(w.available).toBe(false);
    expect(w.available_on).toBe('2026-10-17');
  });

  it('uses the same number of days before and after', () => {
    const w = compareWindows(Date.UTC(2026, 8, 30) / 1000, today); // Sep 30 → Oct 12 = 13 days
    expect(w.available).toBe(true);
    expect(w.days).toBe(13);
    expect(w.after).toEqual({ start: '2026-09-30', end: '2026-10-12' });
    expect(w.before).toEqual({ start: '2026-09-17', end: '2026-09-29' });
  });

  it('never compares more than 90 days', () => {
    expect(compareWindows(Date.UTC(2026, 0, 1) / 1000, today).days).toBe(90);
  });
});

describe('hasCoverage', () => {
  it('only compares against a window that really has data', () => {
    // A new account: 5 days of history inside a 30-day "before" window is not a comparison.
    expect(hasCoverage(5, 30)).toBe(false);
    expect(hasCoverage(27, 30)).toBe(true);
    expect(hasCoverage(30, 30)).toBe(true);
    expect(hasCoverage(0, 0)).toBe(false);
  });
});

describe('totalsForCampaigns', () => {
  it('counts only the strategy campaigns and recomputes ACoS from the totals', () => {
    const row = (id: string, spend: number, sales: number) =>
      ({ campaign_id: id, campaign_name: id, spend, sales, orders: 1, clicks: 10, impressions: 100 }) as never;
    const t = totalsForCampaigns(
      { sp: [row('a', 10, 50), row('other', 999, 1)], sb: [row('b', 30, 50)], sd: [] },
      new Set(['a', 'b']),
    );
    expect(t.spend).toBe(40);
    expect(t.sales).toBe(100);
    expect(t.acos).toBe(40);
    expect(t.roas).toBe(2.5);
  });
});

describe('changeStrategy', () => {
  const master = (over: Record<string, unknown> = {}) => ({
    id: 9, rule_mode: 'AI_STRATEGY', rule_status: 'ACTIVE', marketplace_id: 'M1', name: 'Reduce ACoS · 2 campaigns',
    campaign_list: JSON.stringify({ c1: 'One', c2: 'Two' }),
    description: JSON.stringify({ ai_strategy: true, preset_key: 'reduce_acos', preset_name: 'Reduce ACoS', ad_type: 'SPONSORED_PRODUCTS',
      target_acos: 30, break_even: null, bid_floor: 0.2, bid_ceiling: 2 }),
    ...over,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set());
  });

  it('switches the preset on the SAME strategy and rewrites its tiers', async () => {
    vi.mocked(advertisingRepository.getMasterRuleById).mockResolvedValue({ master: master() as never, subRules: [] });
    const out = await rulePresetService.changeStrategy('1', 9, { marketplace_id: 'M1', preset_key: 'scale_winners' });
    expect(out.id).toBe(9);
    const preset = getPresetByKey('scale_winners')!;
    expect(advertisingRepository.updateMasterRule).toHaveBeenCalledWith('esf_db_test', 9,
      expect.objectContaining({ name: `${preset.name} · 2 campaigns` }));
    // New tiers written first, then only the old ones (ids up to 40) removed.
    expect(advertisingRepository.deleteSubRulesUpTo).toHaveBeenCalledWith('esf_db_test', 9, 40);
    expect(advertisingRepository.deleteSubRulesAbove).not.toHaveBeenCalled();
    expect(advertisingRepository.createSubRule).toHaveBeenCalledTimes(preset.tiers.length);
    // Was on, stays on.
    expect(advertisingRepository.updateRuleStatus).not.toHaveBeenCalled();
    expect(changeEventService.record).toHaveBeenCalledWith('esf_db_test', [
      expect.objectContaining({ entity_type: 'strategy', field: 'strategy', old_value: 'Reduce ACoS', new_value: preset.name }),
    ]);
  });

  it('keeps a paused strategy paused', async () => {
    vi.mocked(advertisingRepository.getMasterRuleById).mockResolvedValue({ master: master({ rule_status: 'INACTIVE' }) as never, subRules: [] });
    await rulePresetService.changeStrategy('1', 9, { marketplace_id: 'M1', preset_key: 'maintain_acos' });
    expect(advertisingRepository.updateRuleStatus).toHaveBeenCalledWith('esf_db_test', 9, 'INACTIVE');
  });

  it('refuses a preset for a different kind of campaign', async () => {
    vi.mocked(advertisingRepository.getMasterRuleById).mockResolvedValue({ master: master() as never, subRules: [] });
    await expect(rulePresetService.changeStrategy('1', 9, { marketplace_id: 'M1', preset_key: 'sb_grow_the_brand' }))
      .rejects.toThrow(/different kind/);
  });

  it('refuses a strategy Autopilot runs', async () => {
    vi.mocked(advertisingRepository.getMasterRuleById).mockResolvedValue({ master: master() as never, subRules: [] });
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([9]));
    await expect(rulePresetService.changeStrategy('1', 9, { marketplace_id: 'M1', preset_key: 'scale_winners' }))
      .rejects.toThrow(/Autopilot/);
  });

  it('needs a break-even ACoS for presets that use it', async () => {
    vi.mocked(advertisingRepository.getMasterRuleById).mockResolvedValue({ master: master() as never, subRules: [] });
    await expect(rulePresetService.changeStrategy('1', 9, { marketplace_id: 'M1', preset_key: 'liquidate' }))
      .rejects.toThrow(/Break-even/);
  });

  it('refuses a rule that is not an AI strategy', async () => {
    vi.mocked(advertisingRepository.getMasterRuleById).mockResolvedValue({ master: master({ rule_mode: 'auto-run' }) as never, subRules: [] });
    await expect(rulePresetService.changeStrategy('1', 9, { marketplace_id: 'M1', preset_key: 'scale_winners' }))
      .rejects.toThrow(/not found/);
  });
});
