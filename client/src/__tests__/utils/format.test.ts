import { describe, it, expect } from 'vitest';
import { formatMoneyCents } from '../../utils/format';

describe('formatMoneyCents', () => {
  it('always shows two decimals, thousands separators and no space after the sign', () => {
    expect(formatMoneyCents(35, '£')).toBe('£35.00');
    expect(formatMoneyCents(13.5, '£')).toBe('£13.50');
    expect(formatMoneyCents(9845.6, '£')).toBe('£9,845.60');
    expect(formatMoneyCents(1234567.891, '$')).toBe('$1,234,567.89');
    expect(formatMoneyCents(0, '$')).toBe('$0.00');
  });

  it('puts a minus before the sign and treats a missing number as 0', () => {
    expect(formatMoneyCents(-3.1, '$')).toBe('-$3.10');
    expect(formatMoneyCents(-0.001, '$')).toBe('$0.00');
    expect(formatMoneyCents(NaN, '$')).toBe('$0.00');
  });
});
