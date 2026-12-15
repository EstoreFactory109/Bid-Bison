import { describe, it, expect } from 'vitest';
import { adTypeLabel, capitalizeWord, displaySearchTerm, formatDay, formatMoneyCents } from '../../utils/format';

describe('displaySearchTerm', () => {
  it('shows an ASIN search term in capitals', () => {
    expect(displaySearchTerm('b0h8st9hgx')).toBe('B0H8ST9HGX');
    expect(displaySearchTerm(' B0h8st9hgx ')).toBe('B0H8ST9HGX');
  });

  it('leaves every other term exactly as it is', () => {
    expect(displaySearchTerm('pokémon cards')).toBe('pokémon cards');
    expect(displaySearchTerm('b0h8st9hgx cards')).toBe('b0h8st9hgx cards');
    expect(displaySearchTerm('b0h8st9hg')).toBe('b0h8st9hg');
    expect(displaySearchTerm(null)).toBe('');
  });
});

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

describe('adTypeLabel', () => {
  it('names each ad type in plain words', () => {
    expect(adTypeLabel('SPONSORED_PRODUCTS')).toBe('Sponsored Products');
    expect(adTypeLabel('SPONSORED_BRANDS')).toBe('Sponsored Brands');
    expect(adTypeLabel('sponsored_display')).toBe('Sponsored Display');
    expect(adTypeLabel('SPONSORED_TV')).toBe('Sponsored TV');
    expect(adTypeLabel('sp')).toBe('Sponsored Products');
    expect(adTypeLabel('OTHER')).toBe('OTHER');
    expect(adTypeLabel(null)).toBe('');
  });
});

describe('capitalizeWord', () => {
  it('gives one spelling whatever case Amazon sent', () => {
    expect(capitalizeWord('DAILY')).toBe('Daily');
    expect(capitalizeWord('daily')).toBe('Daily');
    expect(capitalizeWord('LIFETIME')).toBe('Lifetime');
    expect(capitalizeWord(undefined)).toBe('');
  });
});

describe('formatDay', () => {
  it('shows a stored day in the app format without moving it a day', () => {
    expect(formatDay('2026-07-29T00:00:00.000Z')).toBe('Jul 29, 2026');
    expect(formatDay('2026-07-29')).toBe('Jul 29, 2026');
    expect(formatDay('20260105')).toBe('Jan 05, 2026');
    expect(formatDay('')).toBe('');
    expect(formatDay(null)).toBe('');
    expect(formatDay('not a date')).toBe('not a date');
  });
});
