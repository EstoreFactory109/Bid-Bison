import { describe, expect, it } from 'vitest';
import { holdoutBucket, holdoutPct, holdoutPeriod, inHoldout, topSpendIds, HOLDOUT_ROTATE_DAYS } from '../../utils/ai-holdout.util.js';
import { judgeChange } from '../../utils/ai-check.util.js';
import { aboveMaxVerdict, stepTowardsMax } from '../../utils/max-bid.util.js';

describe('comparison group, ad expert round 2', () => {
  it('5% by default, 3% on accounts with 10k+ keywords, env wins', () => {
    expect(holdoutPct({}, 500)).toBe(5);
    expect(holdoutPct({}, 12_000)).toBe(3);
    expect(holdoutPct({}, null)).toBe(5);
    expect(holdoutPct({ AI_HOLDOUT_PCT: '8' }, 12_000)).toBe(8);
    expect(holdoutPct({ AI_HOLDOUT_PCT: '0' }, 500)).toBe(0);
  });

  it('rotates every 90 days, stable inside a period', () => {
    const day = 86_400_000;
    const p = holdoutPeriod(0);
    expect(holdoutPeriod((HOLDOUT_ROTATE_DAYS - 1) * day)).toBe(p);
    expect(holdoutPeriod(HOLDOUT_ROTATE_DAYS * day)).toBe(p + 1);
    const ids = Array.from({ length: 400 }, (_, i) => `k${i}`);
    const a = ids.filter((id) => inHoldout('M', id, 5, 1));
    const b = ids.filter((id) => inHoldout('M', id, 5, 2));
    expect(a).not.toEqual(b);
    expect(holdoutBucket('M', 'k1', 1)).toBe(holdoutBucket('M', 'k1', 1));
  });

  it('leaves the top 10% of keywords by spend out', () => {
    const spend = new Map<string, number>(Array.from({ length: 20 }, (_, i) => [`k${i}`, i]));
    expect([...topSpendIds(spend)].sort()).toEqual(['k18', 'k19']);
    expect(topSpendIds(new Map([['a', 0], ['b', 0]])).size).toBe(0);
  });
});

describe('judging a cut on a badly unprofitable keyword', () => {
  const w = (spend: number, sales: number, clicks = 100, orders = 5) => ({ days: 14, clicks, spend, sales, orders });
  it('counts reaching target as worked even when sales fell more than 10%', () => {
    const j = judgeChange({ direction: 'lower', daysSince: 14, before: w(140, 200), after: w(40, 140), targetAcos: 30 } as never);
    expect(j.verdict).toBe('worked');
  });
  it('a keyword under 2x target that lost sales is still worse', () => {
    const j = judgeChange({ direction: 'lower', daysSince: 14, before: w(100, 200), after: w(40, 140), targetAcos: 30 } as never);
    expect(j.verdict).toBe('worse');
  });
});

describe('bids above the account max (keep winners)', () => {
  it('winner, unprofitable or unclear', () => {
    expect(aboveMaxVerdict({ clicks: 12, orders: 2, spend: 10, sales: 50 }, 30, 10)).toBe('winner');
    expect(aboveMaxVerdict({ clicks: 12, orders: 1, spend: 20, sales: 50 }, 30, 10)).toBe('unprofitable');
    expect(aboveMaxVerdict({ clicks: 8, orders: 1, spend: 20, sales: 50 }, 30, 10)).toBe('unclear');
    expect(aboveMaxVerdict({ clicks: 15, orders: 0, spend: 20, sales: 0 }, 30, 15)).toBe('unprofitable');
    expect(aboveMaxVerdict({ clicks: 14, orders: 0, spend: 20, sales: 0 }, 30, 15)).toBe('unclear');
    expect(aboveMaxVerdict(undefined, null, 10)).toBe('unprofitable');
  });
  it('comes down 10% a step, never below the max', () => {
    expect(stepTowardsMax(1, 0.5)).toBe(0.9);
    expect(stepTowardsMax(0.52, 0.5)).toBe(0.5);
  });
});

import { isSevereBleeder, watchDaysFor, watchOnlyCut } from '../../utils/ai-raise.util.js';
import { learningPeriodEnd } from '../../services/ai-check.service.js';

describe('learning period (watch-only)', () => {
  const day = 86_400;
  it('14 days for a new signup, 7 for an existing account', () => {
    expect(watchDaysFor(100 * day, 95 * day)).toBe(14);
    expect(watchDaysFor(100 * day, 10 * day)).toBe(7);
    expect(watchDaysFor(100 * day, null)).toBe(7);
  });
  it('lasts from the first check, then ends', () => {
    expect(learningPeriodEnd(100 * day, 10 * day, 103 * day)).toBe(107 * day);
    expect(learningPeriodEnd(100 * day, 10 * day, 108 * day)).toBeNull();
    expect(learningPeriodEnd(null, 10 * day, 50 * day)).toBe(57 * day);
  });
  it('only severe bleeders are cut, at most 25%', () => {
    expect(isSevereBleeder({ clicks: 30, orders: 0, spend: 31, acos: 0, targetAcos: 30, allowedCpo: 10 })).toBe(true);
    expect(isSevereBleeder({ clicks: 30, orders: 0, spend: 29, acos: 0, targetAcos: 30, allowedCpo: 10 })).toBe(false);
    expect(isSevereBleeder({ clicks: 20, orders: 1, spend: 50, acos: 95, targetAcos: 30, allowedCpo: 10 })).toBe(true);
    expect(isSevereBleeder({ clicks: 19, orders: 1, spend: 50, acos: 95, targetAcos: 30, allowedCpo: 10 })).toBe(false);
    expect(watchOnlyCut(1, 0.4)).toBe(0.75);
    expect(watchOnlyCut(1, 0.9)).toBe(0.9);
    expect(watchOnlyCut(0.1, 0.02, 2, 0.08)).toBe(0.08);
  });
});

import { splitBudget, withFloors } from '../../services/budget-pacer.service.js';

describe('budget pacing keeps each campaign at half its own budget', () => {
  it('lifts a starved campaign to its floor, taking it from the others', () => {
    expect(withFloors([90, 10], [0, 30], 100)).toEqual([70, 30]);
    expect(withFloors([90, 10], [0, 5], 100)).toEqual([90, 10]);
  });
  it('scales the floors down when they alone exceed the day', () => {
    expect(withFloors([50, 50], [80, 40], 60)).toEqual([40, 20]);
  });
  it('splitBudget never sends more than allowed with floors', () => {
    const b = splitBudget(100, [{ id: 'a', spend30: 900, sales30: 2700 }, { id: 'b', spend30: 10, sales30: 0 }], 1, 2, new Map([['b', 25]]));
    expect(b.get('b')).toBe(25);
    expect((b.get('a') ?? 0) + (b.get('b') ?? 0)).toBeLessThanOrEqual(100);
  });
});
