/**
 * Fixes from the AI and monthly-cap audit (Nov 2026):
 *  - Amazon refusals that carry only `index` are matched to their entity (they were logged as
 *    "No response from Amazon for this entity", with the reason lost);
 *  - plain-array refusals keep Amazon's words (`description`);
 *  - two AI strategies are not switched on over the same campaigns;
 *  - a check that saw nothing says WHY (stopped data, empty strategy);
 *  - the monthly cap spreads what is left over the days whose reports have not arrived.
 */
import { describe, expect, it } from 'vitest';
import { AmazonAdvertisingClient, withIdsByIndex } from '../../lib/amazon-advertising.client.js';
import { strategyOverlaps } from '../../services/rule-preset.service.js';
import { dataIsStale, headlineWithContext } from '../../utils/ai-check.util.js';
import { paceMonth } from '../../services/budget-pacer.service.js';

describe('Amazon refusals reach their entity', () => {
  const batch = [{ keywordId: 'k1' }, { keywordId: 'k2' }, { keywordId: 'k3' }];
  it('a refusal with only an index gets the id from the request', () => {
    const out = withIdsByIndex([
      { code: 'SUCCESS', campaignId: 'k1', keywordId: 'k1', index: 0 },
      { code: 'INVALID_ARGUMENT', details: 'Bid is below the minimum', index: 2 },
    ], batch, (u) => u.keywordId);
    expect(out[1]).toMatchObject({ campaignId: 'k3', details: 'Bid is below the minimum' });
    expect(out[0]).toMatchObject({ campaignId: 'k1' });
  });
  it('a plain array as long as the request is matched by position; anything else is left alone', () => {
    expect(withIdsByIndex([{ code: 'SUCCESS' }, { code: 'ERROR' }, { code: 'SUCCESS' }], batch, (u) => u.keywordId).map((r) => r.campaignId)).toEqual(['k1', 'k2', 'k3']);
    expect(withIdsByIndex([{ code: 'ERROR' }], batch, (u) => u.keywordId)[0]!.campaignId).toBeUndefined();
  });
  it("a plain-array refusal keeps Amazon's reason", () => {
    const client = Object.create(AmazonAdvertisingClient.prototype) as { normalizeUpdateResponse: (r: unknown) => Array<Record<string, unknown>> };
    const out = client.normalizeUpdateResponse([{ code: 'INVALID_ARGUMENT', keywordId: 'k1', description: 'Bid must be at least 0.10' }]);
    expect(out[0]).toMatchObject({ code: 'INVALID_ARGUMENT', details: 'Bid must be at least 0.10' });
  });
});

describe('two strategies on one campaign', () => {
  const active = [
    { id: 1, name: 'Maintain ACoS', campaign_list: JSON.stringify({ c1: 'A', c2: 'B' }) },
    { id: 2, name: 'Scale Winners', campaign_list: { c3: 'C' } },
    { id: 3, name: 'Broken', campaign_list: 'not json' },
  ];
  it('finds the campaigns already run by another active strategy', () => {
    expect(strategyOverlaps(['c2', 'c3', 'c9'], active)).toEqual([
      { campaign_id: 'c2', strategy_id: 1, strategy_name: 'Maintain ACoS' },
      { campaign_id: 'c3', strategy_id: 2, strategy_name: 'Scale Winners' },
    ]);
  });
  it('a strategy never conflicts with itself', () => {
    expect(strategyOverlaps(['c1', 'c2'], active, 1)).toEqual([]);
  });
});

describe('a check that saw nothing says why', () => {
  const zero = { strategies: 2, campaigns: 0, seen: 0, raised: 0, lowered: 0, measuring: 0, kept: 0, left_alone: 0, judged_worked: 0, judged_flat: 0, judged_worse: 0 };
  it('stopped or missing report data', () => {
    expect(dataIsStale({ dataThrough: '2026-10-15', today: '2026-11-04' })).toBe(true);
    expect(dataIsStale({ dataThrough: '2026-11-02', today: '2026-11-04' })).toBe(false);
    expect(headlineWithContext(zero, { dataThrough: '2026-10-15', today: '2026-11-04', emptyStrategies: 0 }))
      .toBe('AI could not check your keywords: no new Amazon report data since 2026-10-15. Check the Amazon connection in Settings.');
    expect(headlineWithContext(zero, { dataThrough: null, today: '2026-11-04', emptyStrategies: 0 })).toMatch(/no Amazon advertising report data has arrived/);
  });
  it('strategies with no rules inside', () => {
    expect(headlineWithContext(zero, { dataThrough: '2026-11-02', today: '2026-11-04', emptyStrategies: 2 }))
      .toBe('AI could not check your keywords: 2 AI strategies have no rules inside, so nothing is changed. Apply them again on AI Strategies.');
  });
  it('fresh data and rules: the usual line', () => {
    expect(headlineWithContext(zero, { dataThrough: '2026-11-02', today: '2026-11-04', emptyStrategies: 0 })).toMatch(/no active keywords to look at yet/);
    expect(headlineWithContext({ ...zero, seen: 3, left_alone: 3 }, { dataThrough: '2026-10-01', today: '2026-11-04', emptyStrategies: 0 })).toMatch(/^AI checked 3 keywords/);
  });
});

describe('monthly cap and late reports', () => {
  const today = new Date(Date.UTC(2026, 9, 11, 3)); // 11 Oct, 03:00 UTC
  it('days whose reports are not in yet still draw on what is left', () => {
    // Reports through the 8th: the 9th, 10th and today onwards (23 days) share the rest.
    const p = paceMonth(3100, 1000, today, 0, '2026-10-08');
    expect(p.daysLeft).toBe(23);
    expect(p.allowedToday).toBe(91.3);
    // Complete through yesterday: from today (21 days), as before.
    expect(paceMonth(3100, 1000, today, 0).daysLeft).toBe(21);
    expect(paceMonth(3100, 1000, today, 0, '2026-10-10').daysLeft).toBe(21);
  });
  it('no report this month yet: the whole month', () => {
    expect(paceMonth(3100, 0, today, 0, '2026-09-30').daysLeft).toBe(31);
    expect(paceMonth(3100, 0, today, 0, null).daysLeft).toBe(31);
  });
});

describe('bids never under the marketplace minimum', () => {
  it('a rule set to 0.01 in the UK (minimum 0.02) sends 0.02', async () => {
    const { atLeastFloor } = await import('../../utils/max-bid.util.js');
    expect(atLeastFloor(0.01, 0.02)).toBe(0.02);
    expect(atLeastFloor(0.35, 0.02)).toBe(0.35);
  });
});
