import { describe, expect, it } from 'vitest';
import {
  autoDefaultBid, autoGroupChoices, autoGroupUpdates, groupKeywordRecommendations, parseAsinList,
} from '../../utils/campaign-create.util.js';

describe('SP auto targeting groups (Sleep Mate: every group went live at 2p)', () => {
  const groups = autoGroupChoices([
    { match_type: 'CLOSE_MATCH', bid: '0.60', state: 'ENABLED' },
    { match_type: 'LOOSE_MATCH', bid: '0.02', state: 'PAUSED' },
    { match_type: 'SUBSTITUTES', bid: 0.6 },
    { match_type: 'COMPLEMENTS', bid: 0.02, state: 'PAUSED' },
    { match_type: 'NOT_A_GROUP', bid: 1 },
  ]);

  it('keeps the four groups with their bid and on/off', () => {
    expect(groups.map((g) => [g.group, g.bid, g.state])).toEqual([
      ['CLOSE_MATCH', 0.6, 'ENABLED'], ['LOOSE_MATCH', 0.02, 'PAUSED'], ['SUBSTITUTES', 0.6, 'ENABLED'], ['COMPLEMENTS', 0.02, 'PAUSED'],
    ]);
  });

  it('the ad group default is the highest switched-on group bid, not 0.02, when the wizard sends 0', () => {
    expect(autoDefaultBid(0, groups)).toBe(0.6);
    expect(autoDefaultBid('0.45', groups)).toBe(0.45);
    expect(autoDefaultBid(0, [])).toBe(0.02);
  });

  it("maps each group onto Amazon's auto clause and only sends what differs", () => {
    const listed = [
      { targetId: 't1', type: 'QUERY_HIGH_REL_MATCHES', bid: 0.6, state: 'ENABLED' },
      { targetId: 't2', type: 'QUERY_BROAD_REL_MATCHES', bid: 0.6, state: 'ENABLED' },
      { targetId: 't3', type: 'ASIN_SUBSTITUTE_RELATED', bid: 0.6, state: 'ENABLED' },
    ];
    const u = autoGroupUpdates(groups, listed);
    expect(u.bids).toEqual([{ targetId: 't2', bid: 0.02 }]);
    expect(u.states).toEqual([{ targetId: 't2', state: 'PAUSED' }]);
    expect(u.missing).toEqual(['COMPLEMENTS']);
  });
});

describe('parseAsinList', () => {
  it('splits commas, spaces and lines, upper-cases, drops duplicates and reports bad entries', () => {
    expect(parseAsinList(['b0gttrj7kz, B0GTTRJ7KZ\nB08N5WRWNW', 'B0ABC'])).toEqual({ valid: ['B0GTTRJ7KZ', 'B08N5WRWNW'], invalid: ['B0ABC'] });
  });
});

describe('groupKeywordRecommendations', () => {
  it('v4: one row per keyword, bids per match type, minor units turned into pounds', () => {
    const rows = groupKeywordRecommendations({ keywordTargetList: [
      { keyword: 'mattress topper', bidInfo: [
        { matchType: 'BROAD', rank: 2, suggestedBid: { suggested: 94, rangeStart: 74, rangeEnd: 117 } },
        { matchType: 'EXACT', rank: 1, suggestedBid: { suggested: 120, rangeStart: 90, rangeEnd: 150 } },
      ] },
      { keyword: 'pillow', bidInfo: [{ matchType: 'PHRASE', rank: 3 }] },
    ] }, 0.4, 100);
    expect(rows[0]).toEqual({ keyword: 'mattress topper', bid_info: {
      BROAD: { suggested_bid: 0.94, range_start: 0.74, range_end: 1.17 },
      EXACT: { suggested_bid: 1.2, range_start: 0.9, range_end: 1.5 },
    } });
    // No bid from Amazon: the account's own CPC, not a flat 0.75.
    expect((rows[1].bid_info as any).PHRASE.suggested_bid).toBe(0.4);
  });
});
