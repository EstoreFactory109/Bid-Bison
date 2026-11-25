import { describe, expect, it } from 'vitest';
import { isBudgetLimited, lowImpressionDecision, lowImpressionText } from '../../utils/low-impression.util.js';

const base = { impressions: 40, liveDays: 30, budgetLimited: false, bid: 0.5, ceiling: null, priorRaises: 0 };

describe('raises for keywords with almost no impressions', () => {
  it('raises 20% when under 100 impressions in 14 days', () => {
    expect(lowImpressionDecision(base)).toEqual({ action: 'raise', bid: 0.6 });
  });
  it('leaves keywords with traffic, new keywords and budget-limited campaigns', () => {
    expect(lowImpressionDecision({ ...base, impressions: 100 }).action).toBe('skip');
    expect(lowImpressionDecision({ ...base, liveDays: 10 }).action).toBe('skip');
    expect(lowImpressionDecision({ ...base, liveDays: null }).action).toBe('skip');
    expect(lowImpressionDecision({ ...base, budgetLimited: true }).action).toBe('skip');
  });
  it('stops at the ceiling', () => {
    expect(lowImpressionDecision({ ...base, ceiling: 0.55 })).toEqual({ action: 'raise', bid: 0.55 });
    expect(lowImpressionDecision({ ...base, ceiling: 0.5 }).action).toBe('skip');
  });
  it('marks no traffic after 3 raises', () => {
    expect(lowImpressionDecision({ ...base, priorRaises: 2 }).action).toBe('raise');
    expect(lowImpressionDecision({ ...base, priorRaises: 3 }).action).toBe('no_traffic');
  });
  it('budget-limited = 90%+ of budget spent on 3+ days', () => {
    const day = (cost: number) => ({ cost, budget: 10 });
    expect(isBudgetLimited([day(9), day(9.5), day(10), day(2)])).toBe(true);
    expect(isBudgetLimited([day(9), day(9.5), day(5), day(2)])).toBe(false);
    expect(isBudgetLimited([{ cost: 9, budget: null }])).toBe(false);
  });
  it('says why, without em dashes', () => {
    const t = lowImpressionText('$', 0.5, 0.6, 40, 1);
    expect(t).toBe('Bid INCREASE 20% (only 40 impressions in 14 days, raise 1 of 3): $0.5 → $0.6');
    expect(t).not.toMatch(/—/);
  });
});
