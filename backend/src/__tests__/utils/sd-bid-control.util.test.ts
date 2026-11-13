/**
 * SD ad groups with an Amazon optimization rule (cost control) on: Amazon sets the bids.
 * The populated answer shape of GET /sd/adGroups/{id}/optimizationRules is not confirmed,
 * so anything unrecognised must read as "unknown" and never set the flag.
 */
import { describe, expect, it } from 'vitest';
import { amazonSetsBidMessage, isOptimizationRuleRefusal, parseOptimizationRules } from '../../utils/sd-bid-control.util.js';

const cpcRule = (o: Record<string, unknown> = {}) => ({
  optimizationRuleId: 'r1',
  ruleConditions: [
    { metricName: 'COST_PER_CLICK', comparisonOperator: 'LESS_THAN_OR_EQUAL_TO', threshold: 0.15 },
  ],
  ...o,
});

describe('parseOptimizationRules', () => {
  it('reads the goal CPC from a COST_PER_CLICK condition', () => {
    expect(parseOptimizationRules([cpcRule({ state: 'enabled' })])).toEqual({ kind: 'controls', goalCpc: 0.15 });
    expect(parseOptimizationRules([cpcRule({ state: 'ENABLED' })])).toEqual({ kind: 'controls', goalCpc: 0.15 });
  });

  it('a rule with no state counts as on', () => {
    expect(parseOptimizationRules([cpcRule()])).toEqual({ kind: 'controls', goalCpc: 0.15 });
  });

  it('a rule with no COST_PER_CLICK condition controls the bid with the goal unknown', () => {
    const r = { optimizationRuleId: 'r1', ruleConditions: [{ metricName: 'COST_PER_THOUSAND_VIEWABLE_IMPRESSIONS', threshold: 5 }] };
    expect(parseOptimizationRules([r])).toEqual({ kind: 'controls', goalCpc: null });
  });

  it('a disabled / paused rule does not control the bid', () => {
    expect(parseOptimizationRules([cpcRule({ state: 'paused' })])).toEqual({ kind: 'none' });
    expect(parseOptimizationRules([cpcRule({ state: 'archived' })])).toEqual({ kind: 'none' });
  });

  it('an empty list (or an empty body) is no rule', () => {
    expect(parseOptimizationRules([])).toEqual({ kind: 'none' });
    expect(parseOptimizationRules({})).toEqual({ kind: 'none' });
    expect(parseOptimizationRules({ optimizationRules: [] })).toEqual({ kind: 'none' });
  });

  it('reads a list wrapped in an object and a single rule object', () => {
    expect(parseOptimizationRules({ optimizationRules: [cpcRule()] })).toEqual({ kind: 'controls', goalCpc: 0.15 });
    expect(parseOptimizationRules(cpcRule({ state: 'enabled' }))).toEqual({ kind: 'controls', goalCpc: 0.15 });
  });

  it('an unknown shape is unknown, never a flag', () => {
    expect(parseOptimizationRules('nope')).toEqual({ kind: 'unknown' });
    expect(parseOptimizationRules(null)).toEqual({ kind: 'unknown' });
    expect(parseOptimizationRules({ foo: 1 })).toEqual({ kind: 'unknown' });
    expect(parseOptimizationRules([{ foo: 1 }])).toEqual({ kind: 'unknown' });
    expect(parseOptimizationRules([1, 2])).toEqual({ kind: 'unknown' });
  });

  it('ignores a threshold that is not a positive number', () => {
    const r = cpcRule({ ruleConditions: [{ metricName: 'COST_PER_CLICK', threshold: 'abc' }] });
    expect(parseOptimizationRules([r])).toEqual({ kind: 'controls', goalCpc: null });
  });
});

describe('isOptimizationRuleRefusal', () => {
  it("matches Amazon's refusal text", () => {
    expect(isOptimizationRuleRefusal('Cannot update bid for this targeting clause when the ad group has an enabled optimization rule.')).toBe(true);
    expect(isOptimizationRuleRefusal('INVALID_ARGUMENT: bid too low')).toBe(false);
    expect(isOptimizationRuleRefusal(undefined)).toBe(false);
  });
});

describe('amazonSetsBidMessage', () => {
  it('names the goal when known, never an em dash', () => {
    expect(amazonSetsBidMessage(0.15, '£')).toBe('Amazon sets this bid (goal CPC £0.15). Change it in the Amazon console.');
    expect(amazonSetsBidMessage(null, '£')).toBe('Amazon sets this bid. Change it in the Amazon console.');
    expect(amazonSetsBidMessage(15, '¥', 0)).toBe('Amazon sets this bid (goal CPC ¥15). Change it in the Amazon console.');
    expect(amazonSetsBidMessage(0.15, '£')).not.toContain('—');
  });
});
