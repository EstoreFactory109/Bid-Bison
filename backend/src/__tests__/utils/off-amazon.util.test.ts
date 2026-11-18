/**
 * "Adjust reach on and off Amazon" (That Mouse, Vitalura, Sleep Mate): what a campaign's stored
 * setting says, and the shapes sent (Amazon's enum: MAXIMIZE_REACH / MINIMIZE_SPEND).
 */
import { describe, expect, it } from 'vitest';
import { offAmazonReachOf, offAmazonSettingsFor, offAmazonWritable, OFF_AMAZON_WRITE } from '../../utils/off-amazon.util.js';
import { totalsByPlacement } from '../../utils/placement-cpc.util.js';

describe('offAmazonReachOf', () => {
  it("empty and MAXIMIZE_REACH are increase; MINIMIZE_SPEND is limit; unread is unknown", () => {
    expect(offAmazonReachOf('{}')).toBe('increase');
    expect(offAmazonReachOf({})).toBe('increase');
    expect(offAmazonReachOf('{"offAmazonBudgetControlStrategy":"MAXIMIZE_REACH"}')).toBe('increase');
    expect(offAmazonReachOf('{"offAmazonBudgetControlStrategy":"MINIMIZE_SPEND"}')).toBe('limit');
    expect(offAmazonReachOf(null)).toBeNull();
    expect(offAmazonReachOf('')).toBeNull();
    expect(offAmazonReachOf('not json')).toBeNull();
    expect(offAmazonReachOf('[]')).toBeNull();
  });
});

describe('sending the setting', () => {
  it('sends the values Amazon named, so the controls are on', () => {
    expect(OFF_AMAZON_WRITE).toEqual({
      increase: { offAmazonBudgetControlStrategy: 'MAXIMIZE_REACH' },
      limit: { offAmazonBudgetControlStrategy: 'MINIMIZE_SPEND' },
    });
    expect(offAmazonWritable()).toBe(true);
    expect(offAmazonSettingsFor('limit')).toEqual({ offAmazonBudgetControlStrategy: 'MINIMIZE_SPEND' });
  });

  it('needs both shapes', () => {
    expect(offAmazonWritable({ increase: {}, limit: null })).toBe(false);
    const w = { increase: {}, limit: { a: 1 } };
    expect(offAmazonWritable(w)).toBe(true);
    expect(offAmazonSettingsFor('limit', w)).toEqual({ a: 1 });
  });
});

describe('totalsByPlacement', () => {
  it('sums each placement, with ACoS and share of spend; every placement is present', () => {
    const t = totalsByPlacement([
      { placement_classification: 'Top of Search on-Amazon', spend: 30, sales: 100, orders: 4, clicks: 60, impressions: 900 },
      { placement_classification: 'Off Amazon', spend: 10, sales: 0, orders: 0, clicks: 25, impressions: 5000 },
      { placement_classification: 'Something new', spend: 99, sales: 1 },
    ]);
    expect(t.top).toMatchObject({ spend: 30, sales: 100, acos: 30, share_of_spend: 75 });
    expect(t.off).toMatchObject({ spend: 10, sales: 0, acos: null, share_of_spend: 25 });
    expect(t.rest).toMatchObject({ spend: 0, acos: null, share_of_spend: 0 });
    expect(t.product).toBeDefined();
  });
});
