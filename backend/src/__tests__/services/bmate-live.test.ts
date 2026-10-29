/**
 * B Mate's live keyword reads: auto group names, and "above" meaning strictly greater.
 * That Mouse (28 Oct) was told 3 bids were "above 25p" when all three were exactly 25p.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/amazon-advertising.client.js', () => ({ AmazonAdvertisingClient: class {} }));

const { filterLive, targetText } = await import('../../services/bmate-live.service.js');
const { cardLabel } = await import('../../services/bmate-tools.service.js');

const row = (id: string, bid: number | null, state = 'ENABLED', campaign_id = 'c1') => ({
  id, ad_type: 'SP' as const, kind: 'keyword' as const, text: id, match_type: 'EXACT', state, bid,
  bid_from_ad_group: false, campaign_id, ad_group_id: 'g1',
});

describe('targetText', () => {
  it('names the four auto groups as the console does', () => {
    expect(targetText([{ type: 'QUERY_HIGH_REL_MATCHES' }])).toBe('close-match');
    expect(targetText([{ type: 'QUERY_BROAD_REL_MATCHES' }])).toBe('loose-match');
    expect(targetText([{ type: 'ASIN_SUBSTITUTE_RELATED' }])).toBe('substitutes');
    expect(targetText([{ type: 'ASIN_ACCESSORY_RELATED' }])).toBe('complements');
  });
  it('writes product and category targets', () => {
    expect(targetText([{ type: 'ASIN_SAME_AS', value: 'B0FW6XS6B1' }])).toBe('asin="B0FW6XS6B1"');
    expect(targetText([{ type: 'asinCategorySameAs', value: '26907192031' }])).toBe('category="26907192031"');
  });
});

describe('filterLive', () => {
  const rows = [row('a', 0.25), row('b', 0.26), row('c', 0.3, 'PAUSED'), row('d', null), row('e', 0.4, 'ENABLED', 'c2')];
  it('"above" is strictly greater: a bid equal to the limit is not above it', () => {
    expect(filterLive(rows, { bid_above: 0.25 }).map((r) => r.id)).toEqual(['b', 'c', 'e']);
  });
  it('filters by state and by enabled campaigns', () => {
    expect(filterLive(rows, { state: 'ENABLED', bid_above: 0.25, campaigns: new Set(['c1']) }).map((r) => r.id)).toEqual(['b']);
  });
  it('ALL keeps every state', () => {
    expect(filterLive(rows, { state: 'ALL' })).toHaveLength(5);
  });
});

describe('cardLabel', () => {
  it('shows the match type, so EXACT and BROAD of one text can be told apart', () => {
    expect(cardLabel({ keyword: 'vitalura labs', match_type: 'BROAD' }, '1')).toBe('"vitalura labs" broad');
    expect(cardLabel({ keyword: 'close-match', match_type: 'TARGETING_EXPRESSION_PREDEFINED' }, '2')).toBe('"close-match"');
  });
});

describe('reading a change back from Amazon', async () => {
  const { compareWithAmazon, expectedAfter } = await import('../../services/bmate-tools.service.js');

  it('expects only what Amazon accepted, at the value really sent', () => {
    const args = { updates: [{ keyword_id: '1', bid: 0.8 }, { keyword_id: '2', bid: 0.5 }, { keyword_id: '3', bid: 0.9 }] };
    const result = { actions: [
      { entity_id: '1', status: 'success', new_value: 0.8 },
      { entity_id: '2', status: 'failed', error: 'INVALID_ARGUMENT' },
      { entity_id: '3', status: 'success', new_value: 0.25 }, // held at the account max
    ] };
    expect(expectedAfter('change_keyword_bids', args, result)).toEqual([{ id: '1', bid: 0.8 }, { id: '3', bid: 0.25 }]);
    expect(expectedAfter('pause_or_enable_keywords', { updates: [{ keyword_id: '1', state: 'PAUSED' }] }, { actions: [] })).toEqual([{ id: '1', state: 'PAUSED' }]);
  });

  it('says which values show on Amazon, which do not, and which could not be read', () => {
    const live = new Map([
      ['1', { bid: 0.8, state: 'ENABLED' }],
      ['2', { bid: 1, state: 'ENABLED' }],
      ['4', { bid: 1, state: 'paused' }],
    ]);
    const r = compareWithAmazon([{ id: '1', bid: 0.8 }, { id: '2', bid: 0.8 }, { id: '3', bid: 0.5 }, { id: '4', state: 'PAUSED' }], live);
    expect(r.matched).toEqual(['1', '4']);
    expect(r.differ).toEqual([{ id: '2', want: '0.80', got: '1.00' }]);
    expect(r.unread).toEqual(['3']);
  });
});
