/**
 * Tests for condition-evaluator.util — the gate that decides whether a rule
 * fires against a live campaign.
 *
 * THE MOST DANGEROUS EDGE CASE IN THE RULE ENGINE
 * `resolveAttribute` returns 0 for any metric the snapshot does not carry. A
 * campaign with no report rows in the lookback window therefore evaluates as
 * `acos = 0`, which satisfies every "ACoS <= X" condition a user could write —
 * so a campaign gets a bid INCREASE precisely because there is no data proving
 * it deserves one. Absent and genuinely-zero are indistinguishable here.
 *
 * That is pinned below rather than "fixed", because the fix belongs upstream:
 * the caller must not hand this function a snapshot for a campaign it has no
 * data for (compare ZERO_CAMPAIGN_METRICS in metrics.util, which reasons about
 * exactly this distinction for the display path). The test exists so the
 * behaviour is visible and cannot change silently.
 *
 * FAIL-CLOSED IS THE OTHER THEME
 * An empty criteria list does not pass. An unknown operator does not pass.
 * Both matter because a malformed rule row must never be interpreted as
 * "permission to change a bid".
 */

import { describe, expect, it } from 'vitest';
import {
  evaluateAllConditions,
  evaluateAnyCondition,
  evaluateOperator,
  resolveAttribute,
} from '../../utils/condition-evaluator.util.js';
import type { RuleCondition } from '../../types/advertising.types.js';

const cond = (attribute: string, operator: string, value: number) =>
  ({ attribute, operator, value }) as RuleCondition;

describe('evaluateOperator', () => {
  const cases: Array<[number, string, number, boolean]> = [
    [10, '>=', 10, true],
    [10, '>=', 11, false],
    [10, '<=', 10, true],
    [10, '<=', 9, false],
    [10, '>', 10, false],
    [11, '>', 10, true],
    [10, '<', 10, false],
    [9, '<', 10, true],
    [10, '=', 10, true],
    [10, '=', 11, false],
    [10, '==', 10, true],
    [10, '!=', 11, true],
    [10, '!=', 10, false],
  ];

  it.each(cases)('%d %s %d → %s', (actual, operator, threshold, expected) => {
    expect(evaluateOperator(actual, operator, threshold)).toBe(expected);
  });

  it('accepts both = and == for equality, because the UI filter drawer sends ==', () => {
    expect(evaluateOperator(5, '=', 5)).toBe(evaluateOperator(5, '==', 5));
  });

  const unknown = ['', ' ', '=>', '<>', '===', '~=', 'gt', 'BETWEEN', 'LIKE'];
  it.each(unknown)('an unrecognised operator (%j) returns false — fail closed', (op) => {
    expect(evaluateOperator(10, op, 5)).toBe(false);
    // Crucially false in BOTH directions, so a bad operator can never be read
    // as a satisfied condition regardless of the numbers involved.
    expect(evaluateOperator(5, op, 10)).toBe(false);
  });

  it('compares floats exactly — equality on unrounded values will not match', () => {
    // 0.1 + 0.2 !== 0.3 in IEEE-754. Rule thresholds are compared against
    // metrics that metrics.util has already rounded to 2 decimals, which is
    // what makes `=` usable at all; anything bypassing that rounding must not
    // rely on `=`.
    expect(evaluateOperator(0.1 + 0.2, '=', 0.3)).toBe(false);
    expect(evaluateOperator(0.3, '=', 0.3)).toBe(true);
  });

  it('handles negative thresholds', () => {
    expect(evaluateOperator(-5, '<', 0)).toBe(true);
    expect(evaluateOperator(-5, '>=', -5)).toBe(true);
  });
});

describe('resolveAttribute — the ATTR_MAP aliases', () => {
  const metrics = {
    acos: 30, roas: 3, spend: 100, sales: 500, cpc: 1.2, cvr: 8,
    orders: 12, clicks: 250, impressions: 9000, ctr: 2.7,
    ad_sales_percentage: 41, ntb_order_share: 0.3, cost_per_dpv: 0.9,
  };

  // Every key of ATTR_MAP, and the metrics-row key it must resolve to.
  const aliases: Array<[string, number]> = [
    ['acos', 30],
    ['roas', 3],
    ['spends', 100],              // → spend
    ['sales', 500],
    ['cpc', 1.2],
    ['cvr', 8],
    ['unit_ordered', 12],         // → orders
    ['clicks', 250],
    ['impressions', 9000],
    ['ctr', 2.7],
    ['ad_sales_percentage', 41],
    ['total_sales', 500],         // → sales
    ['total_orders', 12],         // → orders
    ['total_acos', 30],           // → acos
    ['ntb_order_share', 0.3],     // SB/SD AI-strategy signal
    ['cost_per_dpv', 0.9],        // SB/SD AI-strategy signal
  ];

  it.each(aliases)('%s resolves to %d', (attribute, expected) => {
    expect(resolveAttribute(attribute, metrics)).toBe(expected);
  });

  it('the three "total_" aliases are pure synonyms, not separate metrics', () => {
    // A rule written against `total_acos` and one written against `acos` must
    // behave identically — the PHP rule builder emits both spellings.
    expect(resolveAttribute('total_acos', metrics)).toBe(resolveAttribute('acos', metrics));
    expect(resolveAttribute('total_sales', metrics)).toBe(resolveAttribute('sales', metrics));
    expect(resolveAttribute('total_orders', metrics)).toBe(resolveAttribute('unit_ordered', metrics));
  });

  it('an unmapped attribute falls back to the raw key on the metrics row', () => {
    expect(resolveAttribute('some_new_metric', { some_new_metric: 7 })).toBe(7);
  });

  it('returns 0 — not undefined, not NaN — for a metric the snapshot lacks', () => {
    expect(resolveAttribute('acos', {})).toBe(0);
    expect(Number.isNaN(resolveAttribute('acos', {}))).toBe(false);
  });

  it('DANGEROUS: an absent metric is indistinguishable from a genuine 0', () => {
    // Both snapshots resolve to 0, so no condition can tell "this campaign had
    // no report rows" apart from "this campaign truly spent nothing".
    expect(resolveAttribute('acos', {})).toBe(resolveAttribute('acos', { acos: 0 }));
  });

  it('CONSEQUENCE: a no-data campaign satisfies every "<=" efficiency condition', () => {
    const noData: Record<string, number> = {};
    // A user's "increase bids where ACoS <= 25%" rule fires on a campaign that
    // has no data at all. This is the concrete failure the header describes.
    expect(evaluateAllConditions(noData, [cond('acos', '<=', 25)]).passed).toBe(true);
    expect(evaluateAllConditions(noData, [cond('cpc', '<=', 1)]).passed).toBe(true);
    expect(evaluateAllConditions(noData, [cond('spends', '<=', 500)]).passed).toBe(true);
  });

  it('MITIGATION that already works: pairing with a volume floor excludes no-data rows', () => {
    // The practical guard is a `clicks >= n` or `impressions >= n` criterion,
    // which a no-data snapshot fails. Rule presets rely on exactly this.
    const noData: Record<string, number> = {};
    const result = evaluateAllConditions(noData, [
      cond('acos', '<=', 25),
      cond('clicks', '>=', 10),
    ]);
    expect(result.passed).toBe(false);
  });
});

describe('evaluateAllConditions (AND)', () => {
  it('passes only when every condition passes', () => {
    const result = evaluateAllConditions({ acos: 20, clicks: 500 }, [
      cond('acos', '<=', 25),
      cond('clicks', '>=', 100),
    ]);
    expect(result.passed).toBe(true);
    expect(result.conditions.every((c) => c.passed)).toBe(true);
  });

  it('fails when a single condition fails', () => {
    const result = evaluateAllConditions({ acos: 20, clicks: 5 }, [
      cond('acos', '<=', 25),
      cond('clicks', '>=', 100),
    ]);
    expect(result.passed).toBe(false);
  });

  it('an EMPTY condition list does NOT pass — fail closed', () => {
    // `results.length > 0 && every(...)`. Without the length guard, `every` on
    // an empty array is vacuously true and a criteria-less rule would fire on
    // every entity in the account.
    expect(evaluateAllConditions({ acos: 20 }, []).passed).toBe(false);
  });

  it('reports every condition, passed or not, for the audit log', () => {
    // adv_applied_rule_logs renders these rows; a short-circuit that stopped
    // at the first failure would leave the log unable to explain the decision.
    const result = evaluateAllConditions({ acos: 90, clicks: 5, roas: 0.4 }, [
      cond('acos', '<=', 25),
      cond('clicks', '>=', 100),
      cond('roas', '>=', 2),
    ]);
    expect(result.conditions).toHaveLength(3);
    expect(result.conditions.map((c) => c.passed)).toEqual([false, false, false]);
  });

  it('each reported condition carries attribute, operator, threshold and actual', () => {
    const result = evaluateAllConditions({ spend: 42 }, [cond('spends', '>', 40)]);
    expect(result.conditions[0]).toEqual({
      attribute: 'spends',   // the alias as written, not the resolved key
      operator: '>',
      threshold: 40,
      actual: 42,
      passed: true,
    });
  });

  it('an unknown operator fails the whole AND group', () => {
    const result = evaluateAllConditions({ acos: 20 }, [
      cond('acos', '<=', 25),
      cond('clicks', 'BETWEEN' as never, 100),
    ]);
    expect(result.passed).toBe(false);
  });

  it('does not mutate the metrics it is given', () => {
    const metrics = { acos: 20 };
    evaluateAllConditions(metrics, [cond('roas', '>=', 2)]);
    expect(metrics).toEqual({ acos: 20 });
  });
});

describe('evaluateAnyCondition (OR)', () => {
  it('passes when at least one condition passes', () => {
    const result = evaluateAnyCondition({ acos: 90, clicks: 500 }, [
      cond('acos', '<=', 25),
      cond('clicks', '>=', 100),
    ]);
    expect(result.passed).toBe(true);
  });

  it('fails when none pass', () => {
    const result = evaluateAnyCondition({ acos: 90, clicks: 5 }, [
      cond('acos', '<=', 25),
      cond('clicks', '>=', 100),
    ]);
    expect(result.passed).toBe(false);
  });

  it('an EMPTY condition list does not pass, matching the AND variant', () => {
    // `.some()` on an empty array is already false, so no explicit guard is
    // needed — but the two functions agreeing here is the property that
    // matters, and it is what a refactor could break.
    expect(evaluateAnyCondition({ acos: 20 }, []).passed).toBe(false);
    expect(evaluateAnyCondition({}, []).passed).toBe(evaluateAllConditions({}, []).passed);
  });

  it('reports every condition, like the AND variant', () => {
    const result = evaluateAnyCondition({ acos: 20, clicks: 5 }, [
      cond('acos', '<=', 25),
      cond('clicks', '>=', 100),
    ]);
    expect(result.conditions.map((c) => c.passed)).toEqual([true, false]);
  });

  it('AND and OR agree when there is exactly one condition', () => {
    const one = [cond('acos', '<=', 25)];
    expect(evaluateAnyCondition({ acos: 20 }, one).passed).toBe(evaluateAllConditions({ acos: 20 }, one).passed);
    expect(evaluateAnyCondition({ acos: 90 }, one).passed).toBe(evaluateAllConditions({ acos: 90 }, one).passed);
  });
});
