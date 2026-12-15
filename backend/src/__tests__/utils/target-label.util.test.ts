/**
 * Targets and auto groups in plain words. The inputs are the real shapes stored for test
 * account 192, including the one that reached a card as
 * `""rating=0.000000-4.000000 category="Jeep Soft Tops""`.
 */
import { describe, expect, it } from 'vitest';
import { entityLabelFor, looksLikeTarget, targetLabel } from '../../utils/target-label.util.js';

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

  it('names Sponsored Display remarketing and audiences (report and API spellings)', () => {
    expect(targetLabel('views=(exact-product lookback=90)')).toBe('Views remarketing, 90 days');
    expect(targetLabel('purchases=(exactProduct lookback=365)')).toBe('Purchases remarketing, 365 days');
    expect(targetLabel('views=(similar-product lookback=30)')).toBe('Views remarketing, similar products, 30 days');
    expect(targetLabel('purchases=(related-product lookback=180)')).toBe('Purchases remarketing, related products, 180 days');
    expect(targetLabel('views=(category="Shoes" lookback=30)')).toBe('Views remarketing, category "Shoes", 30 days');
    expect(targetLabel('audience="414560813224617"')).toBe('Audience 414560813224617');
    expect(looksLikeTarget('views=(exact-product lookback=90)')).toBe(true);
  });

  it('tells targets from keyword text', () => {
    expect(looksLikeTarget('asin="B000FPY59W"')).toBe(true);
    expect(looksLikeTarget('rating=0-4 category="x"')).toBe(true);
    expect(looksLikeTarget('complements')).toBe(true);
    expect(looksLikeTarget('jeep soft top')).toBe(false);
    expect(looksLikeTarget('price of jeep tops')).toBe(false);
  });
});

describe('entityLabelFor (History)', () => {
  it('words product targets and capitalises a bare ASIN', () => {
    expect(entityLabelFor('target', 'asin="B0F7LRFLK3"')).toBe('Product B0F7LRFLK3');
    expect(entityLabelFor('negative_target', 'b0h8st9hgx')).toBe('Product B0H8ST9HGX');
    expect(entityLabelFor('target', 'views=(exact-product lookback=90)')).toBe('Views remarketing, 90 days');
    expect(entityLabelFor('target', 'close-match')).toBe('Close match (auto group)');
  });

  it('leaves keywords, campaigns and missing labels as they are', () => {
    expect(entityLabelFor('keyword', 'b0h8st9hgx')).toBe('b0h8st9hgx');
    expect(entityLabelFor('negative_keyword', 'pokemon cards')).toBe('pokemon cards');
    expect(entityLabelFor('campaign', 'asin="x"')).toBe('asin="x"');
    expect(entityLabelFor('target', null)).toBeNull();
  });
});
