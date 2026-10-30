/**
 * Targets and auto groups in plain words. The inputs are the real shapes stored for test
 * account 192, including the one that reached a card as
 * `""rating=0.000000-4.000000 category="Jeep Soft Tops""`.
 */
import { describe, expect, it } from 'vitest';
import { looksLikeTarget, targetLabel } from '../../utils/target-label.util.js';

describe('targetLabel', () => {
  it('names a category target with its refinements, category first, numbers tidied', () => {
    expect(targetLabel('rating=0.000000-4.000000 category="Jeep Soft Tops"')).toBe('Category "Jeep Soft Tops", rating 0 to 4 stars');
    expect(targetLabel('category="Automotive Tops & Roofs" rating=0-3')).toBe('Category "Automotive Tops & Roofs", rating 0 to 3 stars');
    expect(targetLabel('category="Automotive Trays & Bags"')).toBe('Category "Automotive Trays & Bags"');
    expect(targetLabel('category="123" brand="456" price=10-25.5')).toBe('Category "123", brand 456, price 10 to 25.5');
    expect(targetLabel('category="1" rating>4 price<20')).toBe('Category "1", rating above 4 stars, price below 20');
  });

  it('names product targets and auto groups', () => {
    expect(targetLabel('asin="B000FPY59W"')).toBe('Product B000FPY59W');
    expect(targetLabel('asin-expanded="b0bwglqsfz"')).toBe('Products like B0BWGLQSFZ');
    expect(targetLabel('substitutes')).toBe('Substitutes (auto group)');
    expect(targetLabel('close-match')).toBe('Close match (auto group)');
    expect(targetLabel('Loose-Match')).toBe('Loose match (auto group)');
    // Sponsored Brands theme targets, as stored for account 192.
    expect(targetLabel('keyword-group="Keywords related to your brand"')).toBe('Theme "Keywords related to your brand"');
    expect(looksLikeTarget('keyword-group="Keywords related to your product category"')).toBe(true);
  });

  it('reads the live (Amazon API) form too, with quoted values after any operator', () => {
    expect(targetLabel('category="26907192031" rating="0-4" price<"20"')).toBe('Category "26907192031", rating 0 to 4 stars, price below 20');
  });

  it('leaves what it cannot read as it is', () => {
    expect(targetLabel('something odd')).toBe('something odd');
    expect(targetLabel('')).toBe('');
  });

  it('tells targets from keyword text', () => {
    expect(looksLikeTarget('asin="B000FPY59W"')).toBe(true);
    expect(looksLikeTarget('rating=0-4 category="x"')).toBe(true);
    expect(looksLikeTarget('complements')).toBe(true);
    expect(looksLikeTarget('jeep soft top')).toBe(false);
    expect(looksLikeTarget('price of jeep tops')).toBe(false);
  });
});
