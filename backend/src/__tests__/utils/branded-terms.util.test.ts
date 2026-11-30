/** Branded vs non-branded search terms (utils/branded-terms.util.ts). */
import { describe, it, expect } from 'vitest';
import { brandList, brandMatcher } from '../../utils/branded-terms.util.js';

describe('brandMatcher', () => {
  const isBranded = brandMatcher(['Master Tops', 'BB'], new Set(['B0ABC12345']));

  it('matches the brand as whole words in order, or run together', () => {
    expect(isBranded('master tops jeep wrangler')).toBe(true);
    expect(isBranded('Jeep MASTER-TOPS soft top')).toBe(true);
    expect(isBranded('mastertops')).toBe(true);
    expect(isBranded('tops master')).toBe(false);
    expect(isBranded('masters tops')).toBe(false);
    expect(isBranded('jeep soft top')).toBe(false);
  });

  it('matches a one-word brand written as separate words', () => {
    const m = brandMatcher(['MasterTop']);
    expect(m('master top bimini')).toBe(true);
    expect(m('mastertop bimini')).toBe(true);
    expect(m('master bimini top')).toBe(false);
  });

  it('does not use brand names under 3 letters (too many accidental matches)', () => {
    expect(isBranded('bb cream')).toBe(false);
  });

  it('counts the seller own ASIN as branded, any other ASIN not', () => {
    expect(isBranded('b0abc12345')).toBe(true);
    expect(isBranded('B0ZZZ99999')).toBe(false);
  });
});

describe('brandList', () => {
  it('splits on commas, trims and drops duplicates (case ignored)', () => {
    expect(brandList('Master Tops, master tops', ' MT Covers ,', null)).toEqual(['master tops', 'MT Covers']);
  });
});
