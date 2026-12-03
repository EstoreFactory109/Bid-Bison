/** The seller's goal for Autopilot, prompt v2 (utils/autopilot-goal.util.ts). */
import { describe, it, expect } from 'vitest';
import {
  budgetStatusOf, campaignTargets, effectiveTargetAcos, goalActual, goalInputsOf, goalProblems, goalStatusOf,
  lockReasonOf, modeOf, normalizeGoalInput, withoutV2Input, type GoalInputs,
} from '../../utils/autopilot-goal.util.js';
import type { ProductOverride } from '../../types/autopilot.types.js';

const g = (over: Partial<GoalInputs> = {}): GoalInputs => ({ goal_type: 'ACOS', goal_value: null, target_acos: 25, break_even_acos: 40, growth_max_acos: null, ...over });

describe('effectiveTargetAcos', () => {
  it('ACOS uses the goal value, else the target ACoS (old rows behave as before)', () => {
    expect(effectiveTargetAcos(g(), 30, null).value).toBe(25);
    expect(effectiveTargetAcos(g({ goal_value: 18 }), 30, null).value).toBe(18);
    expect(goalInputsOf({ target_acos: 22 } as never)).toMatchObject({ goal_type: 'ACOS', target_acos: 22 });
  });

  it('ROAS becomes 100 / ROAS', () => {
    expect(effectiveTargetAcos(g({ goal_type: 'ROAS', goal_value: 3 }), null, null).value).toBe(33.3);
    expect(effectiveTargetAcos(g({ goal_type: 'ROAS', goal_value: 4 }), null, null).value).toBe(25);
  });

  it('TACOS moves with total sales, at most 0.7x to 1.3x a review, never above break-even', () => {
    // TACoS 15% against a 12% goal: tighten 20% x 12/15 = 16.
    expect(effectiveTargetAcos(g({ goal_type: 'TACOS', goal_value: 12 }), 20, 15).value).toBe(16);
    // Far below goal: loosen, held at 1.3x.
    expect(effectiveTargetAcos(g({ goal_type: 'TACOS', goal_value: 12 }), 20, 4).value).toBe(26);
    // Held at break-even.
    expect(effectiveTargetAcos(g({ goal_type: 'TACOS', goal_value: 12, break_even_acos: 22 }), 20, 4).value).toBe(22);
    // Without total sales: the target ACoS, with a note.
    const r = effectiveTargetAcos(g({ goal_type: 'TACOS', goal_value: 12 }), 20, null);
    expect(r).toMatchObject({ value: 25 });
    expect(r.note).toContain('TACoS');
  });

  it('SALES_GROWTH uses the accepted ceiling, else break-even x 0.9', () => {
    expect(effectiveTargetAcos(g({ goal_type: 'SALES_GROWTH', goal_value: 10, growth_max_acos: 30 }), 20, null).value).toBe(30);
    expect(effectiveTargetAcos(g({ goal_type: 'SALES_GROWTH', goal_value: 10 }), 20, null).value).toBe(36);
  });
});

describe('goal status and mode', () => {
  it('judges lower-is-better and higher-is-better goals', () => {
    expect(goalStatusOf(g(), 24, 25)).toBe('MET');
    expect(goalStatusOf(g(), 27, 25)).toBe('CLOSE');
    expect(goalStatusOf(g(), 30, 25)).toBe('MISSED');
    expect(goalStatusOf(g({ goal_type: 'ROAS', goal_value: 3 }), 3.2, 33.3)).toBe('MET');
    expect(goalStatusOf(g({ goal_type: 'ROAS', goal_value: 3 }), 2.8, 33.3)).toBe('CLOSE');
    expect(goalStatusOf(g({ goal_type: 'ROAS', goal_value: 3 }), 2, 33.3)).toBe('MISSED');
    expect(goalStatusOf(g({ goal_type: 'SALES_GROWTH', goal_value: 10 }), 4, 30)).toBe('CLOSE');
    expect(goalStatusOf(g(), null, 25)).toBe('CLOSE');
  });

  it('reads the goal metric in its own unit', () => {
    expect(goalActual(g({ goal_type: 'ROAS', goal_value: 3 }), { acos30d: 25, acos7d: 50, tacos30d: null, tacos7d: null, salesGrowthPct: null })).toEqual({ d30: 4, d7: 2 });
    expect(goalActual(g({ goal_type: 'TACOS' }), { acos30d: 25, acos7d: 50, tacos30d: 9, tacos7d: 11, salesGrowthPct: null })).toEqual({ d30: 9, d7: 11 });
  });

  it('projects the month and sets the budget status', () => {
    expect(budgetStatusOf(null, 500, 10, 30).status).toBe('NO_LIMIT');
    expect(budgetStatusOf(3000, 500, 10, 30)).toEqual({ status: 'UNDER', projected: 1500 });
    expect(budgetStatusOf(1600, 500, 10, 30).status).toBe('ON_PACE');
    expect(budgetStatusOf(1400, 500, 10, 30).status).toBe('OVER');
    expect(budgetStatusOf(400, 500, 10, 30).status).toBe('OVER');
  });

  it('PROTECT on a missed goal or over budget, GROW on a met goal with room, else HOLD', () => {
    expect(modeOf('MISSED', 'UNDER')).toBe('PROTECT');
    expect(modeOf('MET', 'OVER')).toBe('PROTECT');
    expect(modeOf('MET', 'NO_LIMIT')).toBe('GROW');
    expect(modeOf('MET', 'ON_PACE')).toBe('HOLD');
    expect(modeOf('CLOSE', 'UNDER')).toBe('HOLD');
  });
});

describe('campaignTargets and locks', () => {
  const ov = new Map<string, ProductOverride>([
    ['B0AAAAAAAA', { asin: 'B0AAAAAAAA', target_acos: 15, bid_ceiling: 0.25, priority: 'HIGH' }],
    ['B0BBBBBBBB', { asin: 'B0BBBBBBBB', target_acos: 20, bid_ceiling: 0.18, clear_stock: true }],
  ]);

  it('takes the strictest product figures, else the account target', () => {
    expect(campaignTargets(['B0AAAAAAAA', 'B0BBBBBBBB'], ov, 25, g())).toMatchObject({ target_acos: 15, bid_ceiling: 0.18, priority: 'HIGH' });
    expect(campaignTargets(['B0CCCCCCCC'], ov, 25, g())).toEqual({ target_acos: 25, bid_ceiling: null, priority: null, clearing: false });
  });

  it('works a campaign of clearing products to break-even under CLEAR_STOCK only', () => {
    expect(campaignTargets(['B0BBBBBBBB'], ov, 25, g({ goal_type: 'CLEAR_STOCK' }))).toMatchObject({ target_acos: 40, clearing: true });
    expect(campaignTargets(['B0BBBBBBBB'], ov, 25, g())).toMatchObject({ target_acos: 20, clearing: false });
  });

  it('names the first lock that applies', () => {
    const ctx = { protectedIds: new Set(['1']), doNotAdvertise: new Set(['B0AAAAAAAA']), outsideChanged: new Set(['2', '3']), measuring: new Set(['4']) };
    expect(lockReasonOf('1', [], ctx)).toBe('PROTECTED');
    expect(lockReasonOf('2', ['B0AAAAAAAA'], ctx)).toBe('DO_NOT_ADVERTISE');
    expect(lockReasonOf('3', ['B0AAAAAAAA', 'B0CCCCCCCC'], ctx)).toBe('OUTSIDE_CHANGE');
    expect(lockReasonOf('4', [], ctx)).toBe('MEASURING');
    expect(lockReasonOf('5', [], ctx)).toBeNull();
  });
});

describe('normalizeGoalInput and goalProblems', () => {
  it('cleans what was given and names every problem', () => {
    const { patch, errors } = normalizeGoalInput({
      goal_type: 'roas' as never, goal_value: 3, do_not_advertise: ['b0aaaaaaaa', 'bad'],
      product_overrides: [{ asin: 'b0aaaaaaaa', target_acos: 15 }, { asin: 'x' }, { asin: 'B0CCCCCCCC' }],
      upcoming_events: [{ name: 'BFCM', start: '2026-11-27', end: '2026-12-01' }, { name: 'Bad', start: '2026-12-02', end: '2026-12-01' }],
      lock_days: 3, protected_campaigns: ['123', 'abc'],
    });
    expect(patch).toMatchObject({ goal_type: 'ROAS', goal_value: 3, do_not_advertise: ['B0AAAAAAAA'], lock_days: 3, protected_campaigns: ['123'] });
    expect(patch.product_overrides).toEqual([{ asin: 'B0AAAAAAAA', target_acos: 15, bid_ceiling: null, priority: null, clear_stock: false }]);
    expect(patch.upcoming_events).toHaveLength(1);
    expect(errors).toHaveLength(2);
  });

  it('leaves out fields that were not sent', () => {
    expect(normalizeGoalInput({ target_acos: 20 } as never).patch).toEqual({});
  });

  it('says what a goal still needs', () => {
    expect(goalProblems({ goal_type: 'ACOS', goal_value: null, growth_max_acos: null, break_even_acos: null })).toEqual([]);
    expect(goalProblems({ goal_type: 'ROAS', goal_value: null, growth_max_acos: null, break_even_acos: null })).toHaveLength(1);
    expect(goalProblems({ goal_type: 'ROAS', goal_value: 300, growth_max_acos: null, break_even_acos: null })[0]).toContain('multiple');
    expect(goalProblems({ goal_type: 'SALES_GROWTH', goal_value: 10, growth_max_acos: null, break_even_acos: null })).toHaveLength(1);
    expect(goalProblems({ goal_type: 'CLEAR_STOCK', goal_value: null, growth_max_acos: null, break_even_acos: null })).toHaveLength(1);
  });
});

describe("withoutV2Input", () => {
  it("drops the goal, rule and lever fields and keeps everything else", () => {
    const out = withoutV2Input({
      target_acos: 25, mode: "auto", goal_type: "ROAS", goal_value: 4, client_notes: "x", protected_campaigns: ["1"],
      allow_budget_changes: true, new_campaign_daily_budget: 10, harvesting_enabled: true,
    } as any);
    expect(out).toEqual({ target_acos: 25, mode: "auto", harvesting_enabled: true });
  });

  it("does not change the request it is given", () => {
    const input = { goal_type: "TACOS", target_acos: 20 } as any;
    withoutV2Input(input);
    expect(input.goal_type).toBe("TACOS");
  });
});
