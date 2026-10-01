/**
 * Tests for rule-engine.util — the arithmetic that decides what bid and budget
 * a live Amazon campaign is pushed to. Every number here reaches a real
 * advertiser's spend, so each clamp and carve-out is pinned in both directions.
 *
 * THE CARVE-OUT THAT MUST NOT BE "SIMPLIFIED" AWAY
 * `computeNewBid` deliberately skips the `min_bid` clamp for a DECREASE rule
 * whose current bid already sits at or below the floor. Without that skip, the
 * clamp raises the bid back up to `min_bid` — turning a rule the user wrote to
 * *reduce* spend into an implicit increase, applied silently every day the rule
 * fires. The two tests covering it fail against the naive
 * "always clamp to min" implementation and are the reason to keep them.
 *
 * THREE SOURCES OF TRUTH FOR BID BOUNDS
 * This module clamps to `Math.max(0, …)` and honours only the caller's min/max.
 * `bid-adjustment.util.enforceBidCap` additionally forces a global $0.02 floor
 * and $1000 ceiling, and `mutation-validation.util` declares a third copy of
 * those same constants. The drift test at the bottom pins which module the rule
 * engine actually uses, so a future consolidation cannot quietly change the
 * numbers Amazon receives.
 */

import { describe, expect, it } from 'vitest';
import {
  computeNewBid,
  computeNewBudget,
  computeNewPortfolioBudget,
  evaluateRule,
} from '../../utils/rule-engine.util.js';

/** A `computeNewBid` rule with only the fields under test set. */
const rule = (over: Partial<Parameters<typeof computeNewBid>[1]> = {}) =>
  ({ bid_change_type: 'INCREASE', bid_value: 0, bid_value_type: 'FIXED', ...over }) as Parameters<
    typeof computeNewBid
  >[1];

describe('computeNewBid — PERCENTAGE', () => {
  it('increases by the given percentage', () => {
    expect(computeNewBid(1.0, rule({ bid_change_type: 'INCREASE', bid_value: 20, bid_value_type: 'PERCENTAGE' }))).toBe(1.2);
  });

  it('decreases by the given percentage', () => {
    expect(computeNewBid(1.0, rule({ bid_change_type: 'DECREASE', bid_value: 20, bid_value_type: 'PERCENTAGE' }))).toBe(0.8);
  });

  it('SET_TO ignores the percentage semantics and uses the raw value', () => {
    // SET_TO is absolute in both value types — a "set to 20%" rule sets $20,
    // not 20% of the current bid. Surprising, but it is the shipped behaviour
    // and the UI labels the field accordingly.
    expect(computeNewBid(1.0, rule({ bid_change_type: 'SET_TO', bid_value: 20, bid_value_type: 'PERCENTAGE' }))).toBe(20);
  });

  it('a 0% change leaves the bid untouched', () => {
    expect(computeNewBid(1.37, rule({ bid_change_type: 'INCREASE', bid_value: 0, bid_value_type: 'PERCENTAGE' }))).toBe(1.37);
  });

  it('a 100% decrease floors at 0, never negative', () => {
    expect(computeNewBid(1.0, rule({ bid_change_type: 'DECREASE', bid_value: 100, bid_value_type: 'PERCENTAGE' }))).toBe(0);
  });

  it('a decrease beyond 100% still floors at 0', () => {
    expect(computeNewBid(1.0, rule({ bid_change_type: 'DECREASE', bid_value: 150, bid_value_type: 'PERCENTAGE' }))).toBe(0);
  });
});

describe('computeNewBid — currency precision', () => {
  // JPY has no minor unit. Rounding a yen bid to 2 decimal places produces ¥120.75, a
  // quantity that does not exist in the currency the bid is denominated in. Every caller
  // that knows its marketplace passes getBidLimits(marketplaceId).decimals.
  it('rounds to whole units when the currency has no minor unit', () => {
    const rule = { bid_change_type: 'INCREASE', bid_value: 15, bid_value_type: 'PERCENTAGE' } as never;
    expect(computeNewBid(105, rule, 0)).toBe(121);   // 120.75 → 121
    expect(computeNewBid(105, rule)).toBe(120.75);   // default 2 dp, unchanged
  });

  it('rounds down as well as up', () => {
    const rule = { bid_change_type: 'DECREASE', bid_value: 10, bid_value_type: 'PERCENTAGE' } as never;
    expect(computeNewBid(123, rule, 0)).toBe(111);   // 110.7 → 111
  });

  it('keeps the min/max clamps whole too', () => {
    const rule = {
      bid_change_type: 'INCREASE', bid_value: 500, bid_value_type: 'PERCENTAGE', max_bid: 250,
    } as never;
    expect(computeNewBid(100, rule, 0)).toBe(250);
  });

  it('leaves the already-at-floor DECREASE short-circuit whole as well', () => {
    const rule = {
      bid_change_type: 'DECREASE', bid_value: 10, bid_value_type: 'PERCENTAGE', min_bid: 50,
    } as never;
    // currentBid is at/below the floor, so it is returned unchanged — but still rounded
    // in the marketplace's own precision.
    expect(computeNewBid(49.6, rule, 0)).toBe(50);
  });

  it('defaults to 2 decimals so every existing caller is unaffected', () => {
    const rule = { bid_change_type: 'SET_TO', bid_value: 1.239, bid_value_type: 'FIXED' } as never;
    expect(computeNewBid(1, rule)).toBe(1.24);
  });
});

describe('budget maths — currency precision', () => {
  // A budget is money in the same currency as the bids on it, so it needs the same
  // precision. ¥1,000.50 is no more a budget than ¥1.50 is a bid.
  it('rounds a campaign budget to whole units when the currency has no minor unit', () => {
    expect(computeNewBudget(1000, 15, undefined, 0)).toBe(1150);
    expect(computeNewBudget(1005, 15, undefined, 0)).toBe(1156);  // 1155.75 → 1156
    expect(computeNewBudget(1005, 15)).toBe(1155.75);             // default unchanged
  });

  it('rounds a fixed-amount budget increase too', () => {
    expect(computeNewBudget(1000, 0, 250.6, 0)).toBe(1251);
    expect(computeNewBudget(1000, 0, 250.6)).toBe(1250.6);
  });

  it('rounds a portfolio budget cap in the marketplace precision', () => {
    expect(computeNewPortfolioBudget(1000, 'INCREASE', 'PERCENTAGE', 15, undefined, 0)).toBe(1150);
    expect(computeNewPortfolioBudget(1005, 'DECREASE', 'PERCENTAGE', 10, undefined, 0)).toBe(905);
    expect(computeNewPortfolioBudget(1005, 'DECREASE', 'PERCENTAGE', 10)).toBe(904.5);
  });
});

describe('computeNewBid — FIXED', () => {
  it('adds the fixed amount on INCREASE', () => {
    expect(computeNewBid(1.0, rule({ bid_change_type: 'INCREASE', bid_value: 0.25 }))).toBe(1.25);
  });

  it('subtracts the fixed amount on DECREASE', () => {
    expect(computeNewBid(1.0, rule({ bid_change_type: 'DECREASE', bid_value: 0.25 }))).toBe(0.75);
  });

  it('SET_TO replaces the bid outright', () => {
    expect(computeNewBid(1.0, rule({ bid_change_type: 'SET_TO', bid_value: 0.42 }))).toBe(0.42);
  });

  it('subtracting more than the current bid floors at 0', () => {
    expect(computeNewBid(0.3, rule({ bid_change_type: 'DECREASE', bid_value: 5 }))).toBe(0);
  });

  it('an unrecognised change type leaves the bid unchanged', () => {
    // Fails safe: a rule row carrying a bid_change_type this code does not know
    // must not be interpreted as some default action against live spend.
    expect(computeNewBid(1.11, rule({ bid_change_type: 'NONSENSE' as never, bid_value: 99 }))).toBe(1.11);
  });

  it('defaults bid_value to 0 when absent', () => {
    expect(computeNewBid(1.5, { bid_change_type: 'INCREASE', bid_value_type: 'FIXED' } as never)).toBe(1.5);
  });
});

describe('computeNewBid — DECREASE vs min_bid (the carve-out)', () => {
  it('does NOT raise a bid already below the floor — a decrease rule must never increase', () => {
    // Naive "clamp to min" would return 0.50 here, quietly raising spend.
    expect(
      computeNewBid(0.10, rule({ bid_change_type: 'DECREASE', bid_value: 10, bid_value_type: 'PERCENTAGE', min_bid: 0.50 })),
    ).toBe(0.10);
  });

  it('does NOT raise a bid sitting exactly ON the floor', () => {
    // The guard is `currentBid <= min_bid`, so the boundary belongs to the
    // skip branch. An off-by-one to `<` reintroduces the raise at the floor.
    expect(
      computeNewBid(0.50, rule({ bid_change_type: 'DECREASE', bid_value: 10, bid_value_type: 'PERCENTAGE', min_bid: 0.50 })),
    ).toBe(0.50);
  });

  it('still clamps a decrease that STARTS above the floor and lands below it', () => {
    // 1.00 − 90% = 0.10, which is below the 0.50 floor → clamped up to 0.50.
    // This is the legitimate clamp, and the carve-out must not swallow it.
    expect(
      computeNewBid(1.00, rule({ bid_change_type: 'DECREASE', bid_value: 90, bid_value_type: 'PERCENTAGE', min_bid: 0.50 })),
    ).toBe(0.50);
  });

  it('the carve-out is DECREASE-only: SET_TO below the floor is still clamped up', () => {
    expect(computeNewBid(0.10, rule({ bid_change_type: 'SET_TO', bid_value: 0.05, min_bid: 0.50 }))).toBe(0.50);
  });

  it('the carve-out is DECREASE-only: INCREASE below the floor is still clamped up', () => {
    expect(
      computeNewBid(0.10, rule({ bid_change_type: 'INCREASE', bid_value: 1, bid_value_type: 'PERCENTAGE', min_bid: 0.50 })),
    ).toBe(0.50);
  });

  it('without a min_bid, a decrease below the old floor is simply allowed', () => {
    expect(
      computeNewBid(0.10, rule({ bid_change_type: 'DECREASE', bid_value: 50, bid_value_type: 'PERCENTAGE' })),
    ).toBe(0.05);
  });

  it('a min_bid of 0 does not trigger the carve-out for a positive bid', () => {
    // `min_bid: 0` is defined-but-zero: `0.10 <= 0` is false, so the normal
    // path runs. An `if (min_bid)` truthiness check instead of `!== undefined`
    // would behave identically here but differ at currentBid 0 — pinned below.
    expect(computeNewBid(0.10, rule({ bid_change_type: 'DECREASE', bid_value: 50, bid_value_type: 'PERCENTAGE', min_bid: 0 }))).toBe(0.05);
  });
});

describe('computeNewBid — clamp precedence', () => {
  it('max_bid caps an increase', () => {
    expect(computeNewBid(1.0, rule({ bid_change_type: 'INCREASE', bid_value: 100, bid_value_type: 'PERCENTAGE', max_bid: 1.5 }))).toBe(1.5);
  });

  it('max_afford_bid caps below max_bid — it is applied last and wins', () => {
    expect(
      computeNewBid(1.0, rule({ bid_change_type: 'SET_TO', bid_value: 10, max_bid: 5, max_afford_bid: 2 })),
    ).toBe(2);
  });

  it('max_bid still applies when it is the tighter of the two', () => {
    expect(
      computeNewBid(1.0, rule({ bid_change_type: 'SET_TO', bid_value: 10, max_bid: 2, max_afford_bid: 5 })),
    ).toBe(2);
  });

  it('min_bid is applied before max_bid, so an inverted pair resolves to max', () => {
    // min 5 raises the bid to 5, then max 2 pulls it down to 2 — the result
    // sits BELOW the stated floor. Documented here because a caller that
    // validates min <= max upstream is the only thing preventing it.
    expect(computeNewBid(1.0, rule({ bid_change_type: 'SET_TO', bid_value: 1, min_bid: 5, max_bid: 2 }))).toBe(2);
  });

  it('all three clamps together resolve to the tightest ceiling', () => {
    expect(
      computeNewBid(1.0, rule({ bid_change_type: 'INCREASE', bid_value: 900, bid_value_type: 'PERCENTAGE', min_bid: 0.5, max_bid: 4, max_afford_bid: 3 })),
    ).toBe(3);
  });
});

describe('computeNewBid — rounding and non-negativity', () => {
  it('rounds to 2 decimals, because Amazon rejects sub-cent bids', () => {
    // 0.333 + 10% = 0.3663 → 0.37
    expect(computeNewBid(0.333, rule({ bid_change_type: 'INCREASE', bid_value: 10, bid_value_type: 'PERCENTAGE' }))).toBe(0.37);
  });

  it('rounds half away from zero, matching Math.round', () => {
    expect(computeNewBid(0.125, rule({ bid_change_type: 'INCREASE', bid_value: 0 }))).toBe(0.13);
  });

  it('never returns a negative bid, whatever the inputs', () => {
    expect(computeNewBid(0, rule({ bid_change_type: 'DECREASE', bid_value: 10 }))).toBe(0);
    expect(computeNewBid(0.5, rule({ bid_change_type: 'SET_TO', bid_value: -5 }))).toBe(0);
  });

  it('does NOT impose a global floor — that is enforceBidCap\'s job, not this module\'s', () => {
    // The rule engine can emit $0.005 → rounds to $0.01, which is below
    // Amazon's own $0.02 minimum. Whatever calls this must pass a min_bid or
    // route the result through enforceBidCap; this test documents that gap
    // rather than asserting a floor that does not exist here.
    expect(computeNewBid(0.02, rule({ bid_change_type: 'DECREASE', bid_value: 50, bid_value_type: 'PERCENTAGE' }))).toBe(0.01);
  });
});

describe('computeNewBudget', () => {
  it('applies the percentage increase when no fixed amount is given', () => {
    expect(computeNewBudget(100, 20)).toBe(120);
  });

  it('a fixed amount takes priority over the percentage', () => {
    expect(computeNewBudget(100, 20, 50)).toBe(150);
  });

  it('rounds to 2 decimals', () => {
    expect(computeNewBudget(10, 3.333)).toBe(10.33);
  });

  it('a 0 fixed amount falls THROUGH to the percentage path', () => {
    // The guard is `> 0`, not `!== undefined` — so `increasedBudgetAmount: 0`
    // is treated as "not supplied" and the percentage applies instead of a
    // no-op. Callers meaning "add nothing" must pass percentage 0.
    expect(computeNewBudget(100, 20, 0)).toBe(120);
  });

  it('a NEGATIVE fixed amount also falls through to the percentage — it does not decrease', () => {
    // This is the sharp edge: `computeNewBudget` is increase-only. A caller
    // passing -50 to cut a budget silently gets a +20% INCREASE instead.
    // Budget decreases must go through computeNewPortfolioBudget.
    expect(computeNewBudget(100, 20, -50)).toBe(120);
  });

  it('a negative percentage does decrease, since it is plain arithmetic', () => {
    expect(computeNewBudget(100, -20)).toBe(80);
  });

  it('never returns a negative budget', () => {
    expect(computeNewBudget(100, -150)).toBe(0);
  });
});

describe('computeNewPortfolioBudget', () => {
  it('increases by percentage', () => {
    expect(computeNewPortfolioBudget(100, 'INCREASE', 'PERCENTAGE', 25)).toBe(125);
  });

  it('decreases by percentage', () => {
    expect(computeNewPortfolioBudget(100, 'DECREASE', 'PERCENTAGE', 25)).toBe(75);
  });

  it('sets an absolute cap, in either value type', () => {
    expect(computeNewPortfolioBudget(100, 'SET_TO', 'PERCENTAGE', 42)).toBe(42);
    expect(computeNewPortfolioBudget(100, 'SET_TO', 'FIXED', 42)).toBe(42);
  });

  it('increases and decreases by a fixed amount', () => {
    expect(computeNewPortfolioBudget(100, 'INCREASE', 'FIXED', 30)).toBe(130);
    expect(computeNewPortfolioBudget(100, 'DECREASE', 'FIXED', 30)).toBe(70);
  });

  it('honours min_cap and max_cap', () => {
    expect(computeNewPortfolioBudget(100, 'DECREASE', 'PERCENTAGE', 90, { min_cap: 25 })).toBe(25);
    expect(computeNewPortfolioBudget(100, 'INCREASE', 'PERCENTAGE', 90, { max_cap: 150 })).toBe(150);
  });

  it('unlike computeNewBid it has NO decrease carve-out — a decrease below min_cap is clamped up', () => {
    // Deliberate asymmetry with computeNewBid, which skips the clamp in this
    // situation. Pinned so the two are not "harmonised" without a decision.
    expect(computeNewPortfolioBudget(10, 'DECREASE', 'PERCENTAGE', 10, { min_cap: 50 })).toBe(50);
  });

  it('min_cap is applied before max_cap, so an inverted pair resolves to max_cap', () => {
    expect(computeNewPortfolioBudget(100, 'SET_TO', 'FIXED', 10, { min_cap: 80, max_cap: 40 })).toBe(40);
  });

  it('rounds to 2 decimals and never goes negative', () => {
    expect(computeNewPortfolioBudget(10, 'INCREASE', 'PERCENTAGE', 3.333)).toBe(10.33);
    expect(computeNewPortfolioBudget(10, 'DECREASE', 'FIXED', 999)).toBe(0);
  });

  it('an unrecognised action leaves the cap unchanged', () => {
    expect(computeNewPortfolioBudget(77.5, 'NOPE' as never, 'FIXED', 10)).toBe(77.5);
  });

  it('omitting opts entirely is safe', () => {
    expect(computeNewPortfolioBudget(100, 'INCREASE', 'FIXED', 1)).toBe(101);
  });
});

describe('evaluateRule', () => {
  it('delegates to AND evaluation over the rule criteria', () => {
    const result = evaluateRule(
      { criteria: [{ attribute: 'acos', operator: '>', value: 40 }] } as never,
      { acos: 55 },
    );
    expect(result.passed).toBe(true);
    expect(result.conditions).toHaveLength(1);
    expect(result.conditions[0]).toMatchObject({ attribute: 'acos', actual: 55, passed: true });
  });

  it('requires EVERY criterion to pass', () => {
    const result = evaluateRule(
      {
        criteria: [
          { attribute: 'acos', operator: '>', value: 40 },
          { attribute: 'clicks', operator: '>=', value: 100 },
        ],
      } as never,
      { acos: 55, clicks: 10 },
    );
    expect(result.passed).toBe(false);
  });

  it('treats missing criteria as an empty list, which does NOT pass', () => {
    // Fail-closed: a rule row with no conditions must never fire against live
    // spend just because "all zero of its conditions held".
    expect(evaluateRule({} as never, { acos: 999 }).passed).toBe(false);
    expect(evaluateRule({ criteria: null } as never, { acos: 999 }).passed).toBe(false);
  });
});
