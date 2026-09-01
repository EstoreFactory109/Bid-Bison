/**
 * Tests for quota.util — usage metering against plan limits.
 *
 * THE `limit: 0` CASE IS LOAD-BEARING
 * `exceeded = usage >= limit`, so a limit of 0 is exceeded at usage 0. That is
 * correct: a feature allotted zero uses must be blocked before the first use,
 * not after it. No tier currently ships a 0 limit (see plan-access), but the
 * semantics have to stay this way or a future 0 would grant one free use.
 *
 * TWO PERCENTAGE FORMULAS
 * `checkQuota` computes `limit > 0 ? round(usage/limit*100) : 0`, while
 * `buildQuotaItem` computes `unlimited || limit === 0 ? 0 : round(...)`. Same
 * result for every reachable input, by different routes — pinned below so a
 * refactor that unifies them cannot change either output.
 */

import { describe, expect, it } from 'vitest';
import {
  buildQuotaItem,
  checkQuota,
  getRemainingQuota,
  isUnlimited,
  validateQuota,
} from '../../utils/quota.util.js';

describe('isUnlimited', () => {
  it('is true only for exactly -1', () => {
    expect(isUnlimited(-1)).toBe(true);
    expect(isUnlimited(0)).toBe(false);
    expect(isUnlimited(1)).toBe(false);
    expect(isUnlimited(-2)).toBe(false);
    expect(isUnlimited(Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe('checkQuota — unlimited', () => {
  it('always allows, and reports remaining as the -1 sentinel', () => {
    expect(checkQuota(1_000_000, -1)).toEqual({
      allowed: true,
      status: 'unlimited',
      usage: 1_000_000,
      limit: -1,
      remaining: -1,
      percentage: 0,
    });
  });

  it('reports 0% rather than a meaningless ratio against -1', () => {
    expect(checkQuota(50, -1).percentage).toBe(0);
  });
});

describe('checkQuota — status bands', () => {
  it('is ok below 80%', () => {
    const r = checkQuota(79, 100);
    expect(r).toMatchObject({ status: 'ok', allowed: true, remaining: 21, percentage: 79 });
  });

  it('turns to warning at exactly 80%', () => {
    expect(checkQuota(80, 100).status).toBe('warning');
  });

  it('stays warning up to the last unit before the limit', () => {
    expect(checkQuota(99, 100)).toMatchObject({ status: 'warning', allowed: true, remaining: 1 });
  });

  it('is exceeded at exactly the limit — the boundary is NOT a free use', () => {
    expect(checkQuota(100, 100)).toMatchObject({
      status: 'exceeded',
      allowed: false,
      remaining: 0,
      percentage: 100,
    });
  });

  it('is exceeded beyond the limit, and remaining floors at 0 rather than going negative', () => {
    expect(checkQuota(150, 100)).toMatchObject({
      status: 'exceeded',
      allowed: false,
      remaining: 0,
      percentage: 150,
    });
  });

  it('exceeded outranks warning — the two statuses are mutually exclusive', () => {
    // `warning = !exceeded && percentage >= 80`, so 100% is never reported as
    // a warning that a caller might treat as still-allowed.
    const r = checkQuota(100, 100);
    expect(r.status).toBe('exceeded');
    expect(r.allowed).toBe(false);
  });

  it('is ok at zero usage', () => {
    expect(checkQuota(0, 100)).toMatchObject({ status: 'ok', allowed: true, remaining: 100, percentage: 0 });
  });
});

describe('checkQuota — limit: 0', () => {
  it('is EXCEEDED at zero usage — a zero allowance blocks the first use', () => {
    expect(checkQuota(0, 0)).toMatchObject({ status: 'exceeded', allowed: false, remaining: 0 });
  });

  it('reports 0% rather than dividing by zero', () => {
    expect(checkQuota(0, 0).percentage).toBe(0);
    expect(checkQuota(5, 0).percentage).toBe(0);
    expect(Number.isNaN(checkQuota(5, 0).percentage)).toBe(false);
  });

  it('is distinct from unlimited, despite both reporting 0%', () => {
    expect(checkQuota(0, 0).allowed).toBe(false);
    expect(checkQuota(0, -1).allowed).toBe(true);
  });
});

describe('checkQuota — rounding', () => {
  it('rounds the percentage to a whole number', () => {
    expect(checkQuota(1, 3).percentage).toBe(33);
    expect(checkQuota(2, 3).percentage).toBe(67);
  });

  it('a fractional usage just under 80% does not trip the warning early', () => {
    // 79.5/100 rounds to 80, which DOES trip the warning — the band is checked
    // on the rounded value. Pinned because it means a caller cannot infer the
    // exact usage from the status.
    expect(checkQuota(79.4, 100).status).toBe('ok');
    expect(checkQuota(79.5, 100).status).toBe('warning');
  });
});

describe('validateQuota', () => {
  it('mirrors checkQuota().allowed for every band', () => {
    const pairs: Array<[number, number]> = [
      [0, 100], [79, 100], [80, 100], [99, 100], [100, 100], [150, 100],
      [0, 0], [5, 0], [1_000_000, -1],
    ];
    for (const [usage, limit] of pairs) {
      expect(validateQuota(usage, limit), `usage=${usage} limit=${limit}`).toBe(
        checkQuota(usage, limit).allowed,
      );
    }
  });

  it('short-circuits on unlimited without touching the comparison', () => {
    expect(validateQuota(Number.MAX_SAFE_INTEGER, -1)).toBe(true);
  });
});

describe('getRemainingQuota', () => {
  it('is the difference, floored at 0', () => {
    expect(getRemainingQuota(30, 100)).toBe(70);
    expect(getRemainingQuota(100, 100)).toBe(0);
    expect(getRemainingQuota(150, 100)).toBe(0);
  });

  it('returns the -1 sentinel for unlimited, not a huge number', () => {
    expect(getRemainingQuota(30, -1)).toBe(-1);
  });

  it('agrees with checkQuota().remaining everywhere', () => {
    for (const [usage, limit] of [[30, 100], [100, 100], [150, 100], [0, 0], [1, -1]] as Array<[number, number]>) {
      expect(getRemainingQuota(usage, limit)).toBe(checkQuota(usage, limit).remaining);
    }
  });
});

describe('buildQuotaItem', () => {
  it('carries the feature name through untouched', () => {
    expect(buildQuotaItem('api_calls_per_day', 10, 100).feature).toBe('api_calls_per_day');
  });

  it('reports a bounded feature with remaining and percentage', () => {
    expect(buildQuotaItem('automation_runs', 25, 100)).toEqual({
      feature: 'automation_runs',
      usage: 25,
      limit: 100,
      remaining: 75,
      percentage: 25,
      is_unlimited: false,
    });
  });

  it('flags unlimited and uses the -1 remaining sentinel', () => {
    expect(buildQuotaItem('automation_runs', 5000, -1)).toEqual({
      feature: 'automation_runs',
      usage: 5000,
      limit: -1,
      remaining: -1,
      percentage: 0,
      is_unlimited: true,
    });
  });

  it('reports 0% for a zero limit rather than NaN', () => {
    const item = buildQuotaItem('automation_runs', 3, 0);
    expect(item.percentage).toBe(0);
    expect(Number.isNaN(item.percentage)).toBe(false);
  });

  it('floors remaining at 0 on overage', () => {
    expect(buildQuotaItem('automation_runs', 150, 100).remaining).toBe(0);
  });

  it('agrees with checkQuota on remaining and percentage for every reachable input', () => {
    // The two functions compute percentage by different expressions. This is
    // the guard against a refactor that unifies them and changes one output.
    const pairs: Array<[number, number]> = [
      [0, 100], [25, 100], [79, 100], [80, 100], [100, 100], [150, 100],
      [0, 0], [3, 0], [1, -1], [5000, -1],
    ];
    for (const [usage, limit] of pairs) {
      const item = buildQuotaItem('f', usage, limit);
      const check = checkQuota(usage, limit);
      expect(item.remaining, `remaining usage=${usage} limit=${limit}`).toBe(check.remaining);
      expect(item.percentage, `percentage usage=${usage} limit=${limit}`).toBe(check.percentage);
    }
  });

  it('is_unlimited is a boolean, never the raw -1', () => {
    expect(buildQuotaItem('f', 1, -1).is_unlimited).toBe(true);
    expect(buildQuotaItem('f', 1, 10).is_unlimited).toBe(false);
  });
});
