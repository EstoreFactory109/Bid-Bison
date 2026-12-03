/** Pure helpers of the search-term insights (utils/search-insights.util.ts). */
import { describe, it, expect } from 'vitest';
import { matchGroupLabel, monthEnd, trendStart } from '../../utils/search-insights.util.js';

describe('trendStart / monthEnd', () => {
  it('starts the given number of calendar months back, across a year end', () => {
    expect(trendStart('2026-11-29', 6)).toBe('2026-06-01');
    expect(trendStart('2026-02-10', 3)).toBe('2025-12-01');
    expect(trendStart('2026-11-29', 1)).toBe('2026-11-01');
  });

  it('knows the last day of each month, leap years included', () => {
    expect(monthEnd('2026-11')).toBe('2026-11-30');
    expect(monthEnd('2028-02')).toBe('2028-02-29');
    expect(monthEnd('2026-12')).toBe('2026-12-31');
  });
});

describe('matchGroupLabel', () => {
  it('names keyword match types, targets and automatic groups in plain words', () => {
    expect(matchGroupLabel('exact')).toBe('Exact keywords');
    expect(matchGroupLabel('product')).toBe('Product (ASIN) targets');
    expect(matchGroupLabel('auto:close-match')).toBe('Auto: close match');
    expect(matchGroupLabel('auto:')).toBe('Auto: unknown group');
  });
});
