/** Harvesting review rules (utils/harvest-review.util.ts). */
import { describe, it, expect } from 'vitest';
import { suggestHarvest } from '../../utils/harvest-review.util.js';

const term = (over: Partial<Parameters<typeof suggestHarvest>[0]> = {}) =>
  ({ term: 'dog collar large', spend: 20, sales: 100, orders: 4, clicks: 40, targeting: 'not_found' as const, ...over });

describe('suggestHarvest', () => {
  it('adds a term that is not targeted and at or under the account ACoS, as exact at its own CPC', () => {
    expect(suggestHarvest(term(), 30)).toMatchObject({ action: 'add', match_type: 'EXACT', bid: 0.5, acos: 20, cvr: 10 });
  });
  it('adds and watches when its ACoS is above the account average', () => {
    expect(suggestHarvest(term({ spend: 50 }), 30)).toMatchObject({ action: 'add_watch', match_type: 'EXACT', acos: 50 });
  });
  it('an ASIN term is a product target', () => {
    expect(suggestHarvest(term({ term: 'b0abcdefgh' }), 30)).toMatchObject({ action: 'add', match_type: 'PRODUCT_TARGET' });
  });
  it('says nothing to add when a keyword exists', () => {
    expect(suggestHarvest(term({ targeting: 'already_targeted' }), 30)).toMatchObject({ action: 'already_targeted', match_type: null, bid: null });
  });
  it('never says add when the keyword list could not prove the term is missing', () => {
    expect(suggestHarvest(term({ targeting: 'unknown' }), 30).action).toBe('check_first');
    expect(suggestHarvest(term({ targeting: null }), 30).action).toBe('check_first');
  });
  it('without an account ACoS it still adds', () => {
    expect(suggestHarvest(term(), null).action).toBe('add');
  });
});
