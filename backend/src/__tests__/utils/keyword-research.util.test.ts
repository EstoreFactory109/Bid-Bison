/**
 * Keyword research for new campaigns (B Mate keyword_ideas): code merges, leaves out and
 * scores; the AI only picks from the shortlist, and every bid comes from code.
 */
import { describe, expect, it } from 'vitest';
import {
  applyAiPicks, bidFor, excludeReason, fallbackPicks, groupProducts, markHighBids, mergeCandidates, normalizeKeyword, shortlist, tokens,
  type Candidate, type MatchType,
} from '../../utils/keyword-research.util.js';

const bid = (c: Candidate, m: MatchType) => bidFor(c, m, 0.5, 0.02);

describe('normalizeKeyword', () => {
  it('lower case, single spaces, no stray punctuation', () => {
    expect(normalizeKeyword('  Jeep  Wrangler, Soft-Top!! ')).toBe('jeep wrangler soft-top');
    expect(normalizeKeyword('Kid’s Toys')).toBe("kid's toys");
  });
  it('title words leave out filler and numbers', () => {
    expect(tokens('MasterTop 3-Piece Soft Top for Jeep, 2 Pack')).toEqual(['mastertop', 'soft', 'top', 'jeep']);
  });
});

describe('what is left out', () => {
  const c = (key: string, st: Candidate['search_term'] = null) => ({ key, search_term: st });
  it('running, negative, made to read, ASINs, too long, already failed', () => {
    const existing = new Set(['soft top']), negs = new Set(['cheap soft top']);
    expect(excludeReason(c('soft top'), existing, negs)).toBe('already_running');
    expect(excludeReason(c('cheap soft top'), existing, negs)).toBe('negative');
    expect(excludeReason(c('how to install soft top'), existing, negs)).toBe('not_for_buyers');
    expect(excludeReason(c('soft top review'), existing, negs)).toBe('not_for_buyers');
    expect(excludeReason(c('b07wj75lcf'), existing, negs)).toBe('asin');
    expect(excludeReason(c('a b c d e f g h i j k'), existing, negs)).toBe('too_long');
    expect(excludeReason(c('bimini top', { term: 'bimini top', clicks: 20, spend: 15, orders: 0, sales: 0 }), existing, negs)).toBe('wasted_before');
    expect(excludeReason(c('bimini top', { term: 'bimini top', clicks: 20, spend: 15, orders: 1, sales: 40 }), existing, negs)).toBeNull();
  });
});

describe('merge and score', () => {
  const amazon = [
    { keyword: 'Bimini Top', rank: 1, bid_info: { PHRASE: { suggested_bid: 0.8 } } },
    { keyword: 'jeep cargo cover', rank: 2, bid_info: {} },
    { keyword: 'dog bed', rank: 3, bid_info: {} },
  ];
  const terms = [
    { term: 'bimini top', clicks: 10, spend: 4, orders: 2, sales: 80 },
    { term: 'tailgate bar', clicks: 10, spend: 4, orders: 2, sales: 90 },
  ];
  it('one row per keyword from both sources', () => {
    const m = mergeCandidates(amazon, terms);
    expect(m).toHaveLength(4);
    const b = m.find((x) => x.key === 'bimini top')!;
    expect(b).toMatchObject({ amazon_rank: 1, amazon_bids: { PHRASE: 0.8 }, search_term: { orders: 2 } });
  });
  it('proven and on-topic first; a sale that may have been another product counts half', () => {
    const { kept, excluded, total } = shortlist(mergeCandidates(amazon, terms), ['Bimini Top and Cargo Cover for Jeep'], new Set(), new Set());
    expect(total).toBe(4);
    expect(excluded).toEqual({});
    expect(kept[0]!.key).toBe('bimini top');
    expect(kept.at(-1)!.key).toBe('dog bed');
    const offTopic = kept.find((x) => x.key === 'tailgate bar')!;
    const cargo = kept.find((x) => x.key === 'jeep cargo cover')!;
    expect(cargo.score).toBeGreaterThan(offTopic.score);
  });
});

describe('bids', () => {
  const [c] = mergeCandidates([{ keyword: 'x top', rank: 1, bid_info: { EXACT: { suggested_bid: 1.2 } } }], []);
  it("Amazon's for the match type, then any match type, then the term's own CPC, then the account's", () => {
    expect(bidFor(c!, 'EXACT', 0.5, 0.02)).toBe(1.2);
    expect(bidFor(c!, 'BROAD', 0.5, 0.02)).toBe(1.2);
    const [t] = mergeCandidates([], [{ term: 'y top', clicks: 4, spend: 2, orders: 1, sales: 30 }]);
    expect(bidFor(t!, 'EXACT', 0.9, 0.02)).toBe(0.5);
    const [n] = mergeCandidates([{ keyword: 'z', rank: 1, bid_info: {} }], []);
    expect(bidFor(n!, 'EXACT', 0.37, 0.02)).toBe(0.37);
  });
  it('held under the account max bid and over the minimum', () => {
    expect(bidFor(c!, 'EXACT', 0.5, 0.02, 0.25)).toBe(0.25);
    const [low] = mergeCandidates([{ keyword: 'q', rank: 1, bid_info: { EXACT: { suggested_bid: 0.01 } } }], []);
    expect(bidFor(low!, 'EXACT', 0.5, 0.02)).toBe(0.02);
  });
  it('bids far above the usual CPC are marked', () => {
    const picks = fallbackPicks(mergeCandidates([
      { keyword: 'a', rank: 1, bid_info: { PHRASE: { suggested_bid: 6.98 } } },
      { keyword: 'b', rank: 2, bid_info: { PHRASE: { suggested_bid: 0.9 } } },
    ], []), bid);
    expect(markHighBids(picks, 0.5).map((p) => !!p.above_usual)).toEqual([true, false]);
  });
});

describe("the AI's choice", () => {
  const kept = mergeCandidates([
    { keyword: 'bimini top', rank: 1, bid_info: { EXACT: { suggested_bid: 0.9 } } },
    { keyword: 'jeep cargo cover', rank: 2, bid_info: {} },
  ], []);
  it('only shortlist keywords, each once, a valid match type, the bid from code', () => {
    const r = applyAiPicks(kept, { picks: [
      { keyword: 'Bimini Top', match_type: 'EXACT', reason: 'Core item' },
      { keyword: 'bimini top', match_type: 'BROAD', reason: 'again' },
      { keyword: 'made up keyword', match_type: 'EXACT', reason: 'x' },
      { keyword: 'jeep cargo cover', match_type: 'WRONG', reason: '' },
    ], not_relevant: ['made up keyword', 'jeep cargo cover'] }, bid)!;
    expect(r.picks.map((p) => [p.keyword, p.match_type, p.suggested_bid, p.why])).toEqual([
      ['bimini top', 'EXACT', 0.9, 'Core item'],
      ['jeep cargo cover', 'PHRASE', 0.5, "Amazon's suggestion #2"],
    ]);
    expect(r.not_relevant).toEqual([]);
  });
  it('nothing usable: null, and the scored order is used instead', () => {
    expect(applyAiPicks(kept, { picks: [{ keyword: 'nope', match_type: 'EXACT' }] }, bid)).toBeNull();
    expect(applyAiPicks(kept, null, bid)).toBeNull();
    expect(fallbackPicks(kept, bid).map((p) => p.match_type)).toEqual(['PHRASE', 'PHRASE']);
  });
});

describe('groupProducts', () => {
  it('variations stay together, similar titles join, unlike ones stand alone', () => {
    const g = groupProducts([
      { asin: 'A1', title: 'Jeep Wrangler Soft Top Black', parent_asin: 'P1' },
      { asin: 'A2', title: 'Jeep Wrangler Soft Top Tan', parent_asin: 'P1' },
      { asin: 'A3', title: 'Jeep Wrangler Soft Top Sailcloth', parent_asin: null },
      { asin: 'A4', title: 'Memory Foam Dog Bed Large', parent_asin: null },
    ]);
    expect(g.map((x) => [...x.asins].sort())).toEqual([['A1', 'A2', 'A3'], ['A4']]);
    expect(g[0]!.name).toContain('jeep');
    expect(g[1]!.name).toBe('Memory Foam Dog Bed Large');
  });
  it('never more than the group size', () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ asin: `B${String(i).padStart(9, '0')}`, title: 'Jeep Soft Top', parent_asin: 'P' }));
    expect(groupProducts(many, 0.3, 50).map((x) => x.asins.length)).toEqual([50, 50, 20]);
  });
});
