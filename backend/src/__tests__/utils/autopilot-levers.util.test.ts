/** Prompt v2 Phase 2 lever checks (utils/autopilot-levers.util.ts). */
import { describe, it, expect } from 'vitest';
import { validateLevers, type LeverContext, type LeverRow } from '../../utils/autopilot-levers.util.js';

const row = (id: string, over: Partial<LeverRow> = {}): LeverRow => ({
  campaignId: id, adType: 'SPONSORED_PRODUCTS', state: 'ENABLED', dailyBudget: 100, locked: null, strategyChanged: false,
  placements: { TOP: { clicks: 50, modifier: 30 }, REST: { clicks: 5, modifier: 0 } }, ...over,
});
const rows = (...r: LeverRow[]) => new Map(r.map((x) => [x.campaignId, x]));
const ctx = (over: Partial<LeverContext> = {}): LeverContext => ({
  mode: 'GROW', allowBudget: true, allowPlacement: true, allowNew: true, maxBudgetStepPct: 20, maxPlacementStepPct: 20,
  growthStepPct: 10, monthlyBudget: null, projectedMonthSpend: null, daysLeft: 20, spend30: 3000, raisesStopped: false,
  minDailyBudget: 1, newCampaignDailyBudget: 25, doNotAdvertise: new Set(['B0DDDDDDDD']),
  stockDays: new Map<string, number | null>([['B0AAAAAAAA', 60], ['B0BBBBBBBB', 20], ['B0DDDDDDDD', 90], ['B0LOWLOWLO', 5]]),
  uncovered: new Set(['B0AAAAAAAA', 'B0BBBBBBBB']),
  orphans: new Map([['B0BBBBBBBB', { terms: new Set(['soft top', 'jeep top']), asins: new Set(['B0XXXXXXXX']) }]]),
  ...over,
});
const codes = (r: { rejections: Array<{ code: string }> }) => r.rejections.map((x) => x.code);

describe('budget changes', () => {
  it('keeps a raise within the step and the growth room', () => {
    const r = validateLevers({ budget_changes: [{ campaignId: 'a', newDailyBudget: 110, reason: 'capped winner' }] }, rows(row('a')), ctx());
    expect(r.budget_changes).toEqual([{ campaignId: 'a', newDailyBudget: 110, reason: 'capped winner' }]);
  });

  it('refuses a step above the limit, locked rows, and a campaign whose strategy changes', () => {
    const r = validateLevers({ budget_changes: [
      { campaignId: 'a', newDailyBudget: 150, reason: '' },
      { campaignId: 'b', newDailyBudget: 105, reason: '' },
      { campaignId: 'c', newDailyBudget: 105, reason: '' },
    ] }, rows(row('a'), row('b', { locked: 'OUTSIDE_CHANGE' }), row('c', { strategyChanged: true })), ctx());
    expect(r.budget_changes).toEqual([]);
    expect(codes(r)).toEqual(['LEVER_LIMIT', 'LEVER_INVALID', 'LEVER_INVALID']);
  });

  it('allows no raise in PROTECT or while raises are stopped, but cuts are fine', () => {
    const input = { budget_changes: [{ campaignId: 'a', newDailyBudget: 110, reason: '' }, { campaignId: 'b', newDailyBudget: 90, reason: '' }] };
    expect(validateLevers(input, rows(row('a'), row('b')), ctx({ mode: 'PROTECT' })).budget_changes.map((x) => x.campaignId)).toEqual(['b']);
    expect(validateLevers(input, rows(row('a'), row('b')), ctx({ raisesStopped: true })).budget_changes.map((x) => x.campaignId)).toEqual(['b']);
  });

  it('HOLD only moves money: raises are dropped until the total is not above zero', () => {
    const r = validateLevers({ budget_changes: [
      { campaignId: 'a', newDailyBudget: 85, reason: '' },
      { campaignId: 'b', newDailyBudget: 110, reason: '' },
      { campaignId: 'c', newDailyBudget: 110, reason: '' },
    ] }, rows(row('a'), row('b'), row('c')), ctx({ mode: 'HOLD' }));
    expect(r.budget_changes.map((x) => x.campaignId)).toEqual(['a', 'b']);
  });

  it('GROW adds at most the growth step (10% of 3,000 a month = 10 a day)', () => {
    const r = validateLevers({ budget_changes: [
      { campaignId: 'a', newDailyBudget: 108, reason: '' },
      { campaignId: 'b', newDailyBudget: 108, reason: '' },
    ] }, rows(row('a'), row('b')), ctx());
    expect(r.budget_changes.map((x) => x.campaignId)).toEqual(['a']);
  });

  it('is off unless the seller switched it on', () => {
    const r = validateLevers({ budget_changes: [{ campaignId: 'a', newDailyBudget: 110, reason: '' }] }, rows(row('a')), ctx({ allowBudget: false }));
    expect(r.budget_changes).toEqual([]);
    expect(codes(r)).toEqual(['LEVER_OFF']);
  });
});

describe('placement changes', () => {
  it('keeps one step within the limit on a placement with enough clicks', () => {
    const r = validateLevers({ placement_changes: [{ campaignId: 'a', placement: 'TOP', newModifier: 45, reason: '' }] }, rows(row('a')), ctx());
    expect(r.placement_changes).toEqual([{ campaignId: 'a', placement: 'TOP', newModifier: 45, reason: '' }]);
  });

  it('refuses too few clicks, a big step, a second change on the campaign, and non-SP', () => {
    const r = validateLevers({
      budget_changes: [{ campaignId: 'b', newDailyBudget: 90, reason: '' }],
      placement_changes: [
        { campaignId: 'a', placement: 'REST', newModifier: 10, reason: '' },
        { campaignId: 'a', placement: 'TOP', newModifier: 80, reason: '' },
        { campaignId: 'b', placement: 'TOP', newModifier: 40, reason: '' },
        { campaignId: 'd', placement: 'TOP', newModifier: 40, reason: '' },
      ],
    }, rows(row('a'), row('b'), row('d', { adType: 'SPONSORED_BRANDS' })), ctx());
    expect(r.placement_changes).toEqual([]);
    expect(codes(r)).toEqual(['LEVER_INVALID', 'LEVER_LIMIT', 'LEVER_INVALID', 'LEVER_INVALID']);
  });
});

describe('new campaigns', () => {
  it('proposes AUTO for an uncovered product with 30+ days and EXACT from code-found winners only', () => {
    const r = validateLevers({ new_campaigns: [
      { asin: 'b0aaaaaaaa', type: 'AUTO', seeds: [], dailyBudget: 40, reason: 'r' },
      { asin: 'B0BBBBBBBB', type: 'EXACT', seeds: ['Soft Top', 'made up term'], dailyBudget: 10, reason: 'r' },
    ] }, new Map(), ctx());
    expect(r.new_campaigns).toEqual([
      { asin: 'B0AAAAAAAA', type: 'AUTO', seeds: [], dailyBudget: 25, reason: 'r' },
      { asin: 'B0BBBBBBBB', type: 'EXACT', seeds: ['soft top'], dailyBudget: 10, reason: 'r' },
    ]);
  });

  it('refuses low stock, do-not-advertise, AUTO under 30 days, and PROTECT mode', () => {
    const r = validateLevers({ new_campaigns: [
      { asin: 'B0LOWLOWLO', type: 'AUTO', seeds: [], dailyBudget: 10, reason: '' },
      { asin: 'B0DDDDDDDD', type: 'AUTO', seeds: [], dailyBudget: 10, reason: '' },
      { asin: 'B0BBBBBBBB', type: 'AUTO', seeds: [], dailyBudget: 10, reason: '' },
    ] }, new Map(), ctx());
    expect(r.new_campaigns).toEqual([]);
    expect(validateLevers({ new_campaigns: [{ asin: 'B0AAAAAAAA', type: 'AUTO', seeds: [], dailyBudget: 10, reason: '' }] }, new Map(), ctx({ mode: 'PROTECT' })).new_campaigns).toEqual([]);
  });
});
