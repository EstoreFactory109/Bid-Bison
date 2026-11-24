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
