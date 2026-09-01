/**
 * Tests for bid-adjustment.util — the OTHER bid maths, and the only one that
 * enforces Amazon's own global bounds ($0.02 – $1000).
 *
 * WHY THIS MODULE EXISTS ALONGSIDE rule-engine.util
 * `rule-engine.util.computeNewBid` honours only the caller-supplied min/max and
 * can emit $0.01, which Amazon rejects. `enforceBidCap` here forces the global
 * floor and ceiling regardless of what the caller passes. Anything sending a
 * bid to the Advertising API must go through this module, not just the rule
 * engine — the drift test at the bottom pins that the two really do differ, so
 * a future "consolidation" cannot erase the global guard by accident.
 *
 * THE INVERTED-BOUNDS TRAP
 * `enforceBidCap(bid, min, max)` computes the floor and ceiling independently
 * and then applies `min(max(bid, lower), upper)`. When `min > max` the ceiling
 * wins and the result lands BELOW the stated floor. Nothing in this module
 * validates that ordering, so callers must — pinned below so the behaviour is
 * documented rather than discovered in production.
 */

import { describe, expect, it } from 'vitest';
import {
  applyDaypartingMultiplier,
  applyFixedBid,
  applyPercentageBid,
  computeBidFromRule,
  enforceBidCap,
  normalizeSuggestedBid,
  setFixedBid,
} from '../../utils/bid-adjustment.util.js';
import { computeNewBid } from '../../utils/rule-engine.util.js';

const GLOBAL_MIN = 0.02;
const GLOBAL_MAX = 1000;

describe('enforceBidCap — the global bounds', () => {
  it('applies the $0.02 global floor when no min is supplied', () => {
    expect(enforceBidCap(0.001)).toBe(GLOBAL_MIN);
    expect(enforceBidCap(0)).toBe(GLOBAL_MIN);
  });

  it('applies the $1000 global ceiling when no max is supplied', () => {
    expect(enforceBidCap(99_999)).toBe(GLOBAL_MAX);
  });

  it('pulls a NEGATIVE bid up to the global floor, never passing it through', () => {
    expect(enforceBidCap(-50)).toBe(GLOBAL_MIN);
  });

  it('leaves a bid inside the bounds untouched', () => {
    expect(enforceBidCap(1.37)).toBe(1.37);
  });

  it('is inclusive at both global boundaries', () => {
    expect(enforceBidCap(GLOBAL_MIN)).toBe(GLOBAL_MIN);
    expect(enforceBidCap(GLOBAL_MAX)).toBe(GLOBAL_MAX);
  });

  it('a caller min TIGHTER than the global floor wins', () => {
    expect(enforceBidCap(0.10, 0.50)).toBe(0.50);
  });

  it('a caller min LOOSER than the global floor is ignored — the global floor still holds', () => {
    // `Math.max(min ?? GLOBAL_MIN, GLOBAL_MIN)` — a caller cannot opt below
    // Amazon's minimum, which is the point of this function.
    expect(enforceBidCap(0.001, 0.001)).toBe(GLOBAL_MIN);
  });

  it('a caller max TIGHTER than the global ceiling wins', () => {
    expect(enforceBidCap(500, undefined, 2)).toBe(2);
  });

  it('a caller max LOOSER than the global ceiling is ignored', () => {
    expect(enforceBidCap(99_999, undefined, 50_000)).toBe(GLOBAL_MAX);
  });

  it('INVERTED BOUNDS: min > max resolves to max, landing below the stated floor', () => {
    // lower = 5, upper = 2 → min(max(1, 5), 2) = 2. Documented, not endorsed:
    // no validation here prevents it, so callers must order their bounds.
    expect(enforceBidCap(1, 5, 2)).toBe(2);
  });

  it('rounds to 2 decimals', () => {
    expect(enforceBidCap(0.336)).toBe(0.34);
    expect(enforceBidCap(1.006)).toBe(1.01);
    expect(enforceBidCap(1.004)).toBe(1.0);
  });

  it('is NOT reliably half-up at a .005 midpoint — the direction is value-dependent', () => {
    // `Math.round(v * 100) / 100` cannot be a consistent half-up rule, because
    // `v * 100` is not exact in binary floating point and lands on either side
    // of the midpoint depending on the value:
    //     1.005 * 100 → 100.49999999999999  → rounds DOWN → 1.00
    //     2.675 * 100 → 267.5               → rounds UP   → 2.68
    //     8.575 * 100 → 857.4999999999999   → rounds DOWN → 8.57
    //     0.615 * 100 →  61.5               → rounds UP   → 0.62
    //
    // The same `* 100 / 100` idiom is used in rule-engine.util, metrics.util,
    // analytics-grouping.util and dashboard-metrics.util, so every money figure
    // in the app shares this behaviour. The error is under one cent per bid and
    // not worth a decimal library — but it is NOT "round half up", and nothing
    // should be documented or asserted as if it were.
    expect(enforceBidCap(1.005)).toBe(1.0);
    expect(enforceBidCap(8.575)).toBe(8.57);
    expect(enforceBidCap(2.675)).toBe(2.68);
    expect(enforceBidCap(0.615)).toBe(0.62);
  });

  it('rounds AFTER clamping, so a clamped value is never re-nudged out of range', () => {
    expect(enforceBidCap(1000.004)).toBe(GLOBAL_MAX);
  });
});

describe('applyPercentageBid', () => {
  it('increases by the percentage', () => {
    expect(applyPercentageBid(1.0, 20, 'increase')).toBe(1.2);
  });

  it('decreases by the percentage', () => {
    expect(applyPercentageBid(1.0, 20, 'decrease')).toBe(0.8);
  });

  it('honours caller min and max', () => {
    expect(applyPercentageBid(1.0, 90, 'decrease', 0.5)).toBe(0.5);
    expect(applyPercentageBid(1.0, 90, 'increase', undefined, 1.5)).toBe(1.5);
  });

  it('a 100% decrease is caught by the global floor, not returned as 0', () => {
    // The key difference from computeNewBid, which returns 0 here.
    expect(applyPercentageBid(1.0, 100, 'decrease')).toBe(GLOBAL_MIN);
  });

  it('has NO decrease-below-floor carve-out — a decrease at the floor is raised to min', () => {
    // computeNewBid deliberately skips the clamp in this case; this function
    // does not. The asymmetry is real and is why the two are not interchangeable.
    expect(applyPercentageBid(0.10, 10, 'decrease', 0.50)).toBe(0.50);
  });

  it('a 0% change still passes through the caps', () => {
    expect(applyPercentageBid(0.001, 0, 'increase')).toBe(GLOBAL_MIN);
  });
});

describe('applyFixedBid', () => {
  it('adds and subtracts the fixed amount', () => {
    expect(applyFixedBid(1.0, 0.25, 'increase')).toBe(1.25);
    expect(applyFixedBid(1.0, 0.25, 'decrease')).toBe(0.75);
  });

  it('subtracting past zero lands on the global floor', () => {
    expect(applyFixedBid(0.30, 5, 'decrease')).toBe(GLOBAL_MIN);
  });

  it('honours caller bounds', () => {
    expect(applyFixedBid(1.0, 10, 'increase', undefined, 3)).toBe(3);
  });
});

describe('setFixedBid', () => {
  it('sets the bid, subject to the caps', () => {
    expect(setFixedBid(2.5)).toBe(2.5);
    expect(setFixedBid(0)).toBe(GLOBAL_MIN);
    expect(setFixedBid(5000)).toBe(GLOBAL_MAX);
  });

  it('honours caller bounds', () => {
    expect(setFixedBid(10, 1, 4)).toBe(4);
  });
});

describe('applyDaypartingMultiplier', () => {
  it('scales the base bid', () => {
    expect(applyDaypartingMultiplier(1.0, 1.2)).toBe(1.2);
    expect(applyDaypartingMultiplier(1.0, 0.8)).toBe(0.8);
  });

  it('a multiplier of 1 is a no-op', () => {
    expect(applyDaypartingMultiplier(1.37, 1.0)).toBe(1.37);
  });

  it('a multiplier of 0 is caught by the global floor — day-parting cannot zero a bid', () => {
    // Pausing a campaign is a state change, not a bid of $0; a 0 multiplier
    // must not be a backdoor to an invalid bid Amazon would reject.
    expect(applyDaypartingMultiplier(1.0, 0)).toBe(GLOBAL_MIN);
  });

  it('a negative multiplier is likewise floored, never passed through', () => {
    expect(applyDaypartingMultiplier(1.0, -2)).toBe(GLOBAL_MIN);
  });

  it('an extreme multiplier is capped at the global ceiling', () => {
    expect(applyDaypartingMultiplier(100, 50)).toBe(GLOBAL_MAX);
  });

  it('honours caller bounds alongside the multiplier', () => {
    expect(applyDaypartingMultiplier(1.0, 2, undefined, 1.5)).toBe(1.5);
  });

  it('rounds the intermediate product as well as the final value', () => {
    // 0.333 * 1.11 = 0.36963 → rounded twice, still 0.37
    expect(applyDaypartingMultiplier(0.333, 1.11)).toBe(0.37);
  });
});

describe('normalizeSuggestedBid', () => {
  it('reads Amazon\'s camelCase keys', () => {
    expect(normalizeSuggestedBid({ suggestedBid: 1.5, rangeStart: 0.8, rangeEnd: 2.4 })).toEqual({
      suggested_bid: 1.5,
      range_start: 0.8,
      range_end: 2.4,
    });
  });

  it('falls back to our own snake_case keys', () => {
    expect(normalizeSuggestedBid({ suggested_bid: 1.5, range_start: 0.8, range_end: 2.4 })).toEqual({
      suggested_bid: 1.5,
      range_start: 0.8,
      range_end: 2.4,
    });
  });

  it('camelCase wins when both spellings are present', () => {
    expect(normalizeSuggestedBid({ suggestedBid: 9, suggested_bid: 1 }).suggested_bid).toBe(9);
  });

  it('a missing field becomes the global floor, not 0', () => {
    // `?? 0` then enforceBidCap → 0.02. A caller reading `range_start` cannot
    // distinguish "Amazon returned no range" from "the range starts at $0.02",
    // so callers must check the source payload if that matters.
    expect(normalizeSuggestedBid({})).toEqual({
      suggested_bid: GLOBAL_MIN,
      range_start: GLOBAL_MIN,
      range_end: GLOBAL_MIN,
    });
  });

  it('coerces numeric strings, which is how the API sometimes returns them', () => {
    expect(normalizeSuggestedBid({ suggestedBid: '1.75' }).suggested_bid).toBe(1.75);
  });

  it('an unparseable value falls back to the FLOOR, not NaN', () => {
    // REGRESSION GUARD. Every clamp in enforceBidCap is NaN-blind —
    // Math.max(NaN, 0.02), Math.min(NaN, 1000) and Math.round(NaN) are all NaN —
    // so a malformed Amazon bid-suggestion payload used to yield
    // `suggested_bid: NaN`, which JSON.stringify turns into `null` on the way to
    // the client and which Amazon would reject outright.
    //
    // The floor is the safe substitute: a valid bid, and the least-spend option.
    const result = normalizeSuggestedBid({ suggestedBid: 'abc' });
    expect(result.suggested_bid).toBe(GLOBAL_MIN);
    expect(Number.isNaN(result.suggested_bid)).toBe(false);
    expect(JSON.parse(JSON.stringify(result)).suggested_bid).toBe(GLOBAL_MIN);
  });

  it('substitutes the FLOOR for every non-finite input, including +Infinity', () => {
    // +Infinity gets the floor, NOT the ceiling. Clamping it to $1000 would be
    // the arithmetically "natural" reading (Math.min(Infinity, 1000) === 1000),
    // but an infinite bid is corrupt data rather than a genuine very high bid —
    // and turning corrupt data into the maximum possible bid is the worst
    // outcome available for ad spend. The floor is the least-spend option, which
    // is the same reasoning applied to NaN.
    expect(enforceBidCap(Number.NaN)).toBe(GLOBAL_MIN);
    expect(enforceBidCap(Number.POSITIVE_INFINITY)).toBe(GLOBAL_MIN);
    expect(enforceBidCap(Number.NEGATIVE_INFINITY)).toBe(GLOBAL_MIN);
  });

  it('a NaN bid respects a tighter caller floor', () => {
    // The substitute is the EFFECTIVE lower bound, not the global one, so a
    // caller that set a higher floor still gets a bid it considers valid.
    expect(enforceBidCap(Number.NaN, 0.5)).toBe(0.5);
  });

  it('every enforceBidCap result is a finite number, for any input', () => {
    const inputs = [Number.NaN, Infinity, -Infinity, 0, -5, 0.019, 1.5, 1e9];
    for (const bid of inputs) {
      for (const [min, max] of [[undefined, undefined], [0.5, 2], [5, 2]] as Array<[number | undefined, number | undefined]>) {
        const out = enforceBidCap(bid, min, max);
        expect(Number.isFinite(out), `bid=${bid} min=${min} max=${max}`).toBe(true);
      }
    }
  });

  it('caps an absurd suggestion at the global ceiling', () => {
    expect(normalizeSuggestedBid({ suggestedBid: 1e9 }).suggested_bid).toBe(GLOBAL_MAX);
  });
});

describe('computeBidFromRule', () => {
  it('routes SET_TO to setFixedBid, ignoring the current bid and value type', () => {
    expect(computeBidFromRule(5.0, 'SET_TO', 1.25, 'PERCENTAGE')).toBe(1.25);
    expect(computeBidFromRule(5.0, 'SET_TO', 1.25, 'FIXED')).toBe(1.25);
  });

  it('routes PERCENTAGE increase/decrease to applyPercentageBid', () => {
    expect(computeBidFromRule(1.0, 'INCREASE', 20, 'PERCENTAGE')).toBe(1.2);
    expect(computeBidFromRule(1.0, 'DECREASE', 20, 'PERCENTAGE')).toBe(0.8);
  });

  it('routes FIXED increase/decrease to applyFixedBid', () => {
    expect(computeBidFromRule(1.0, 'INCREASE', 0.2, 'FIXED')).toBe(1.2);
    expect(computeBidFromRule(1.0, 'DECREASE', 0.2, 'FIXED')).toBe(0.8);
  });

  it('threads min and max through every branch', () => {
    expect(computeBidFromRule(1.0, 'SET_TO', 10, 'FIXED', 0.5, 3)).toBe(3);
    expect(computeBidFromRule(1.0, 'INCREASE', 900, 'PERCENTAGE', 0.5, 3)).toBe(3);
    expect(computeBidFromRule(1.0, 'DECREASE', 99, 'PERCENTAGE', 0.5, 3)).toBe(0.5);
  });

  it('treats anything that is not INCREASE as a decrease', () => {
    // `changeType === 'INCREASE' ? 'increase' : 'decrease'` — the type system
    // limits the input, but a value arriving from a DB row bypasses that, and
    // "unknown means decrease" is the safe direction for spend.
    expect(computeBidFromRule(1.0, 'GARBAGE' as never, 20, 'PERCENTAGE')).toBe(0.8);
  });
});

describe('drift guard: enforceBidCap vs rule-engine.computeNewBid', () => {
  it('the two DISAGREE at the low end, and that is the point', () => {
    // Same intent — halve a $0.02 bid — resolved differently:
    //   computeNewBid  → 0.01  (no global floor)
    //   applyPercentageBid → 0.02 (global floor enforced)
    // If these ever return the same value, one of the two modules changed and
    // whichever call sites depend on the old behaviour need re-checking.
    const viaRuleEngine = computeNewBid(0.02, {
      bid_change_type: 'DECREASE',
      bid_value: 50,
      bid_value_type: 'PERCENTAGE',
    } as never);
    const viaBidAdjustment = applyPercentageBid(0.02, 50, 'decrease');

    expect(viaRuleEngine).toBe(0.01);
    expect(viaBidAdjustment).toBe(GLOBAL_MIN);
    expect(viaRuleEngine).not.toBe(viaBidAdjustment);
  });

  it('the two DISAGREE at the decrease-below-floor carve-out', () => {
    const spec = { min_bid: 0.50 };
    const viaRuleEngine = computeNewBid(0.10, {
      bid_change_type: 'DECREASE',
      bid_value: 10,
      bid_value_type: 'PERCENTAGE',
      ...spec,
    } as never);
    const viaBidAdjustment = applyPercentageBid(0.10, 10, 'decrease', spec.min_bid);

    expect(viaRuleEngine).toBe(0.10);   // carve-out: left alone
    expect(viaBidAdjustment).toBe(0.50); // clamped up
  });

  it('they AGREE inside the normal operating range, so ordinary rules are unaffected', () => {
    for (const bid of [0.5, 1.0, 2.75, 10]) {
      expect(applyPercentageBid(bid, 20, 'increase', 0.02, 1000)).toBe(
        computeNewBid(bid, {
          bid_change_type: 'INCREASE',
          bid_value: 20,
          bid_value_type: 'PERCENTAGE',
          min_bid: 0.02,
          max_bid: 1000,
        } as never),
      );
    }
  });
});
