import { describe, expect, it } from 'vitest';
import { sameScopeRules, stockDaysLevel, stockScopeKey, summarizeStockRule } from '../../utils/stock-rule.util.js';

describe('stockDaysLevel reads the level exactly as the guard does', () => {
  it('reads a stored JSON string or an array', () => {
    expect(stockDaysLevel('[{"attribute":"days_of_stock","operator":"<","value":14}]')).toBe(14);
    expect(stockDaysLevel([{ attribute: 'days_of_stock', operator: '>=', value: '21' }])).toBe(21);
  });
  it('is null when the guard has nothing it can use (never a made-up default)', () => {
    expect(stockDaysLevel('[]')).toBeNull();
    expect(stockDaysLevel(null)).toBeNull();
    expect(stockDaysLevel('[{"attributes":"days_of_stock","value":14}]')).toBeNull();
    expect(stockDaysLevel('not json')).toBeNull();
  });
});

describe('stockScopeKey / sameScopeRules', () => {
  it('no campaigns and no ASINs is the whole marketplace', () => {
    expect(stockScopeKey({ campaign_list: '{}', asin_included: '[]' })).toBe('all');
  });
  it('the same campaigns and ASINs in any order or case are the same products', () => {
    const a = stockScopeKey({ campaign_list: '{"2":"b","1":"a"}', asin_included: '["b0x","B0Y"]' });
    const b = stockScopeKey({ campaign_list: { 1: 'a', 2: 'b' }, asin_included: ['B0Y', 'B0X'] });
    expect(a).toBe(b);
  });
  it('reads campaigns from the Rule Book form shape too', () => {
    expect(stockScopeKey({ campaign_list: '{}', filtered_by: { campaign_list: [{ campaign_id: '9' }] } })).toBe('c:9|a:');
  });
  it('flags two rules on the same products (That Mouse: two identical rules, both on)', () => {
    const sub = { rule_type: 'products', criteria: '[{"attribute":"days_of_stock","operator":"<","value":14}]', campaign_list: '{}', asin_included: '[]' };
    const r1 = { id: 1, ...summarizeStockRule([sub]) };
    const r2 = { id: 2, ...summarizeStockRule([sub]) };
    const r3 = { id: 3, ...summarizeStockRule([{ ...sub, asin_included: '["B0Z"]' }]) };
    const same = sameScopeRules([r1, r2, r3]);
    expect(same.get(1)!.map((r) => r.id)).toEqual([2]);
    expect(same.get(3)).toEqual([]);
    expect(r1.pause_below_days).toBe(14);
    expect(r1.resume_at_days).toBeNull();
  });
});
