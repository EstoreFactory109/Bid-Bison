import { describe, it, expect } from 'vitest';
import { buildMatchTypeBlock, normalizeMatchTypeLabel } from '../../utils/analytics-grouping.util.js';

describe('normalizeMatchTypeLabel', () => {
  it('names SP match types and keeps the ad types upper case', () => {
    expect(normalizeMatchTypeLabel('TARGETING_EXPRESSION')).toBe('PAT');
    expect(normalizeMatchTypeLabel('TARGETING_EXPRESSION_PREDEFINED')).toBe('Auto');
    expect(normalizeMatchTypeLabel('EXACT')).toBe('Exact');
    expect(normalizeMatchTypeLabel('SB')).toBe('SB');
    expect(normalizeMatchTypeLabel('SD')).toBe('SD');
    expect(normalizeMatchTypeLabel('ST')).toBe('ST');
  });
});

describe('buildMatchTypeBlock', () => {
  const rows = [
    { match_type: 'EXACT', spend: 100, sales: 400, ACoS_percentage: 25, ROAS: 4 },
    { match_type: 'BROAD', spend: 50, sales: 0, ACoS_percentage: 0, ROAS: 0 },
    { match_type: 'TARGETING_EXPRESSION', spend: 30, sales: 60, ACoS_percentage: 50, ROAS: 2 },
    { match_type: 'SB', spend: 20, sales: 100, ACoS_percentage: 20, ROAS: 5 },
    { match_type: 'SD', spend: 10.55, sales: 0, ACoS_percentage: 0, ROAS: 0 },
  ];

  it('gives SB and SD their own rows, and the rows add up to the totals', () => {
    const b = buildMatchTypeBlock(rows);
    expect(Object.keys(b.total_ad_spends)).toEqual(['Exact', 'Broad', 'PAT', 'SB', 'SD']);
    const sum = (o: Record<string, number>) => Object.values(o).reduce((a, x) => a + x, 0);
    expect(sum(b.total_ad_spends)).toBeCloseTo(b.all_performance_total.all_ad_spends_total, 2);
    expect(sum(b.total_ad_sales)).toBeCloseTo(b.all_performance_total.all_ad_sales_total, 2);
    expect(b.all_performance_total.all_ad_spends_total).toBe(210.55);
    expect(b.all_performance_total.all_ad_sales_total).toBe(560);
    expect(b.all_performance_total.all_ad_acos_total).toBe(37.6);
    expect(b.all_performance_total.all_ad_roas_total).toBe(2.66);
  });

  it("works each row's ACoS and RoAS out of its own spend and sales", () => {
    const b = buildMatchTypeBlock(rows);
    expect(b.total_acos).toEqual({ Exact: 25, Broad: 0, PAT: 50, SB: 20, SD: 0 });
    expect(b.total_roas).toEqual({ Exact: 4, Broad: 0, PAT: 2, SB: 5, SD: 0 });
  });

  it('merges two raw values with one label without adding their ratios', () => {
    const b = buildMatchTypeBlock([
      { match_type: 'TARGETING_EXPRESSION', spend: 10, sales: 40, ACoS_percentage: 25, ROAS: 4 },
      { match_type: 'targeting_expression', spend: 10, sales: 10, ACoS_percentage: 100, ROAS: 1 },
    ]);
    expect(b.total_ad_spends).toEqual({ PAT: 20 });
    expect(b.total_acos).toEqual({ PAT: 40 });
    expect(b.total_roas).toEqual({ PAT: 2.5 });
  });

  it('returns empty rows and zero totals with no data', () => {
    const b = buildMatchTypeBlock([]);
    expect(b.total_ad_spends).toEqual({});
    expect(b.all_performance_total).toEqual({
      all_ad_spends_total: 0, all_ad_sales_total: 0, all_ad_acos_total: 0, all_ad_roas_total: 0, all_sales_total: 0,
    });
  });
});
