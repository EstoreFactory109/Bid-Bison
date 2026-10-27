import { afterEach, describe, expect, it, vi } from 'vitest';
import { capBid, maxBidAdType, maxBidProblem } from '../../utils/max-bid.util.js';
import { capBidsForAmazon, clearMaxBidCache, maxBidRepository, maxBidResolver } from '../../repositories/max-bid.repository.js';
import { AmazonAdvertisingClient } from '../../lib/amazon-advertising.client.js';

afterEach(() => { vi.restoreAllMocks(); clearMaxBidCache(); });

const limits = { SP: 0.25, SB: 0.15, SD: 0.15, lower_existing: false };

describe('capBid', () => {
  it('leaves bids at or under the max alone and holds higher ones at it', () => {
    expect(capBid(0.2, 0.25)).toBe(0.2);
    expect(capBid(0.25, 0.25)).toBe(0.25);
    expect(capBid(0.48, 0.25)).toBe(0.25);
    expect(capBid(0.48, null)).toBe(0.48);
  });
  it('rounds down, never back above the max', () => {
    expect(capBid(1, 0.259)).toBe(0.25);
    expect(capBid(500, 120.6, 0)).toBe(120);
  });
});

describe('maxBidAdType / maxBidProblem', () => {
  it('reads every spelling the app stores', () => {
    expect(maxBidAdType('SPONSORED_PRODUCTS')).toBe('SP');
    expect(maxBidAdType('sb')).toBe('SB');
    expect(maxBidAdType('SPONSORED_DISPLAY')).toBe('SD');
    expect(maxBidAdType('SPONSORED_TV')).toBeNull();
  });
  it('refuses a max under the marketplace minimum', () => {
    expect(maxBidProblem('', 0.02)).toBeNull();
    expect(maxBidProblem(0.25, 0.02)).toBeNull();
    expect(maxBidProblem(0.01, 0.02)).toMatch(/minimum/);
    expect(maxBidProblem(-1, 0.02)).toMatch(/above 0/);
  });
});

describe('capBidsForAmazon (the Ads client guard)', () => {
  type Item = { id: string; bid: number; c?: string };
  const opts = {
    bidOf: (i: Item) => i.bid,
    withBid: (i: Item, bid: number) => ({ ...i, bid }),
    idOf: (i: Item) => i.id,
    campaignOf: (i: Item) => i.c,
  };

  it('holds SP bids at the max and returns copies', async () => {
    vi.spyOn(maxBidRepository, 'get').mockResolvedValue(limits);
    const input: Item[] = [{ id: '1', bid: 0.48 }, { id: '2', bid: 0.2 }];
    const out = await capBidsForAmazon('esf_db_t', 'A1F83G8C2ARO7P', 'SP', input, opts);
    expect(out.map((i) => i.bid)).toEqual([0.25, 0.2]);
    expect(input[0].bid).toBe(0.48);
  });

  it('never caps an SB/SD bid in a vCPM campaign', async () => {
    vi.spyOn(maxBidRepository, 'get').mockResolvedValue(limits);
    vi.spyOn(maxBidRepository, 'vcpmCampaignIds').mockResolvedValue(new Set(['vc']));
    vi.spyOn(maxBidRepository, 'campaignOf').mockResolvedValue(new Map());
    const out = await capBidsForAmazon('esf_db_t', 'A1F83G8C2ARO7P', 'SD', [{ id: '1', bid: 3, c: 'vc' }, { id: '2', bid: 0.3, c: 'cpc' }] as Item[], opts);
    expect(out.map((i) => i.bid)).toEqual([3, 0.15]);
  });

  it('sends bids unchanged when the lookup fails (fails open)', async () => {
    vi.spyOn(maxBidRepository, 'get').mockRejectedValue(new Error('db down'));
    const out = await capBidsForAmazon('esf_db_t', 'A1F83G8C2ARO7P', 'SP', [{ id: '1', bid: 0.48 }] as Item[], opts);
    expect(out[0].bid).toBe(0.48);
  });

  it('the Ads client sends the capped bid to Amazon', async () => {
    vi.spyOn(maxBidRepository, 'get').mockResolvedValue(limits);
    const client = new AmazonAdvertisingClient('esf_db_t', 'A1F83G8C2ARO7P');
    const put = vi.spyOn(client, 'put').mockResolvedValue({ keywords: { success: [{ keywordId: '9', index: 0 }], error: [] } });
    await client.bulkUpdateKeywordBids([{ keywordId: '9', bid: 0.4 }]);
    expect(put).toHaveBeenCalledWith('/sp/keywords', { keywords: [{ keywordId: '9', bid: 0.25 }] }, 'application/vnd.spKeyword.v3+json');
  });
});

describe('maxBidResolver', () => {
  it('gives the max per ad type, none for vCPM campaigns or TV', async () => {
    vi.spyOn(maxBidRepository, 'get').mockResolvedValue(limits);
    vi.spyOn(maxBidRepository, 'vcpmCampaignIds').mockResolvedValue(new Set(['vc']));
    const maxOf = await maxBidResolver('esf_db_t', 'A1F83G8C2ARO7P');
    expect(maxOf('SPONSORED_PRODUCTS', 'x')).toBe(0.25);
    expect(maxOf('SB', 'x')).toBe(0.15);
    expect(maxOf('SD', 'vc')).toBeNull();
    expect(maxOf('SPONSORED_TV', 'x')).toBeNull();
  });
});
