import { describe, expect, it } from 'vitest';
import { googleAdsConfigFrom, readHistorical, readIdeas, seedsFor, targetFor, trendOf } from '../../utils/google-keywords.util.js';
import { normalizeKeyword, tokens, mergeCandidates, shortlist, fallbackPicks, bidFor, MAX_GOOGLE_IDEAS_IN_SHORTLIST } from '../../utils/keyword-research.util.js';

describe('Google Ads credentials', () => {
  const full = { developer_token: 'dev', client_id: 'cid', client_secret: 'sec', refresh_token: 'ref', customer_id: '123-456-7890', login_customer_id: '111-222-3333' };
  it('one JSON variable', () => {
    expect(googleAdsConfigFrom({ GOOGLE_KEYWORD_PLANNER_API: JSON.stringify(full) })).toEqual({
      developerToken: 'dev', clientId: 'cid', clientSecret: 'sec', refreshToken: 'ref', customerId: '1234567890', loginCustomerId: '1112223333', apiVersion: 'v26',
    });
  });
  it('or separate variables', () => {
    expect(googleAdsConfigFrom({
      GOOGLE_ADS_DEVELOPER_TOKEN: 'dev', GOOGLE_ADS_CLIENT_ID: 'cid', GOOGLE_ADS_CLIENT_SECRET: 'sec', GOOGLE_ADS_REFRESH_TOKEN: 'ref', GOOGLE_ADS_CUSTOMER_ID: '1234567890', GOOGLE_ADS_API_VERSION: 'v25',
    })).toMatchObject({ customerId: '1234567890', loginCustomerId: null, apiVersion: 'v25' });
  });
  it('anything missing (or a broken JSON) is off', () => {
    expect(googleAdsConfigFrom({})).toBeNull();
    expect(googleAdsConfigFrom({ GOOGLE_KEYWORD_PLANNER_API: '{not json' })).toBeNull();
    expect(googleAdsConfigFrom({ GOOGLE_KEYWORD_PLANNER_API: JSON.stringify({ ...full, refresh_token: '' }) })).toBeNull();
    expect(googleAdsConfigFrom({ GOOGLE_KEYWORD_PLANNER_API: JSON.stringify({ ...full, customer_id: '12345' }) })).toBeNull();
  });
});

describe('where to ask', () => {
  it('country and language per marketplace', () => {
    expect(targetFor('ATVPDKIKX0DER')).toEqual({ geo: 2840, lang: 1000 });
    expect(targetFor('A1PA6795UKMFR9')).toEqual({ geo: 2276, lang: 1001 });
    expect(targetFor('NOPE')).toBeNull();
  });
});

describe("reading Google's answers", () => {
  const months = (vals: number[]) => vals.map((v, i) => ({ year: 2026, month: ['APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER'][i], monthlySearches: String(v) }));
  it('trend: the last 3 months against the 3 before', () => {
    expect(trendOf(months([100, 100, 100, 150, 150, 150]))).toBe(50);
    expect(trendOf(months([100, 100, 100]))).toBeNull();
    expect(trendOf(months([0, 0, 0, 10, 10, 10]))).toBeNull();
  });
  it('historical metrics: every close variant gets the figures', () => {
    const m = readHistorical({ results: [
      { text: 'Soft Top', closeVariants: ['soft tops'], keywordMetrics: { avgMonthlySearches: '2400', competition: 'HIGH', monthlySearchVolumes: months([1, 1, 1, 2, 2, 2]) } },
      { text: 'bimini', keywordMetrics: {} },
    ] }, normalizeKeyword);
    expect(m.get('soft top')).toEqual({ volume: 2400, trend_pct: 100, competition: 'HIGH' });
    expect(m.get('soft tops')?.volume).toBe(2400);
    expect(m.get('bimini')).toEqual({ volume: null, trend_pct: null, competition: null });
  });
  it('ideas: once each, most searched first', () => {
    const ideas = readIdeas({ results: [
      { text: 'a', keywordIdeaMetrics: { avgMonthlySearches: '10' } },
      { text: 'B', keywordIdeaMetrics: { avgMonthlySearches: '900' } },
      { text: 'b', keywordIdeaMetrics: { avgMonthlySearches: '5' } },
    ] }, normalizeKeyword);
    expect(ideas.map((i) => [i.keyword, i.volume])).toEqual([['b', 900], ['a', 10]]);
  });
  it('seeds: shoppers\' words first, then title phrases, at most 20', () => {
    expect(seedsFor(['jeep soft top', 'jeep soft top', 'bimini top'], ['MasterTop Bimini Soft Top for Jeep Wrangler'], tokens))
      .toEqual(['jeep soft top', 'bimini top', 'mastertop bimini soft', 'soft top jeep']);
    expect(seedsFor(Array.from({ length: 30 }, (_, i) => `kw ${i}`), [], tokens)).toHaveLength(20);
  });
});

describe('Google in keyword research', () => {
  it('ideas join as Google-only candidates; known keywords just get the volume', () => {
    const m = mergeCandidates(
      [{ keyword: 'soft top', rank: 1, bid_info: {} }], [],
      new Map([['soft top', { volume: 5000, trend_pct: 12 }]]),
      [{ keyword: 'soft top', volume: 1, trend_pct: null }, { keyword: 'jeep bimini top', volume: 800, trend_pct: 30 }],
    );
    expect(m.find((c) => c.key === 'soft top')).toMatchObject({ google: { volume: 5000 } });
    expect(m.find((c) => c.key === 'soft top')?.google_idea).toBeFalsy();
    expect(m.find((c) => c.key === 'jeep bimini top')).toMatchObject({ google_idea: true, google: { volume: 800 } });
    const picks = fallbackPicks(m, (c, mt) => bidFor(c, mt, 0.5, 0.02));
    expect(picks.find((p) => p.keyword === 'jeep bimini top')).toMatchObject({ source: 'google', suggested_bid: 0.5, why: 'Idea from Google, about 800 Google searches a month, rising on Google' });
  });
  it('an off-topic Google idea sinks, and ideas never fill the shortlist', () => {
    const ideas = Array.from({ length: 60 }, (_, i) => ({ keyword: `jeep top ${i}x`, volume: 100000, trend_pct: null }));
    const m = mergeCandidates([{ keyword: 'jeep soft top', rank: 1, bid_info: {} }], [], new Map(), [...ideas, { keyword: 'garden hose', volume: 100000, trend_pct: null }]);
    const { kept } = shortlist(m, ['Jeep Soft Top'], new Set(), new Set());
    expect(kept.filter((c) => c.google_idea)).toHaveLength(MAX_GOOGLE_IDEAS_IN_SHORTLIST);
    expect(kept.some((c) => c.key === 'garden hose')).toBe(false);
    expect(kept.some((c) => c.key === 'jeep soft top')).toBe(true);
  });
});
