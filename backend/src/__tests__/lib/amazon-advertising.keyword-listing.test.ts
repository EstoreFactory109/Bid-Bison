/**
 * The SP / SB keyword listings that feed bid-sync and the keyword mirror: pages are followed,
 * a keyword repeated across pages is kept once, and `status.complete` is false when the
 * listing did not really end (repeated nextToken), so the mirror is not replaced with part of
 * the list. Only the HTTP hop is replaced; the paging loop is the real one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AmazonAdvertisingClient, type KeywordEntity, type ListingStatus } from '../../lib/amazon-advertising.client.js';

let client: AmazonAdvertisingClient;
beforeEach(() => { client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER', 'p1'); });

const kw = (id: string, text = `kw ${id}`) => ({ keywordId: id, bid: 0.5, campaignId: 'c1', adGroupId: 'g1', keywordText: text, matchType: 'exact', state: 'enabled' });
const stub = (method: 'post' | 'get', pages: unknown[]) => {
  const fn = vi.fn(async () => pages[fn.mock.calls.length - 1] ?? []);
  (client as unknown as Record<string, unknown>)[method] = fn;
  return fn;
};

describe('listAllSpKeywords', () => {
  it('follows nextToken, keeps a repeated keyword once, and reports a complete listing', async () => {
    const post = stub('post', [{ keywords: [kw('1'), kw('2')], nextToken: 't1' }, { keywords: [kw('2'), kw('3')] }]);
    const entities: KeywordEntity[] = [];
    const status: ListingStatus = { complete: false };
    const bids = await client.listAllSpKeywords(entities, status);
    expect(bids.map((b) => b.keywordId)).toEqual(['1', '2', '3']);
    expect(entities.map((e) => e.keywordId)).toEqual(['1', '2', '3']);
    expect(entities[0]).toMatchObject({ matchType: 'EXACT', state: 'ENABLED' });
    expect(status).toEqual({ complete: true, stop: 'done' });
    expect((post.mock.calls as unknown[][])[1]![1]).toMatchObject({ nextToken: 't1' });
  });

  it('a repeated nextToken ends the listing as incomplete instead of looping', async () => {
    const post = stub('post', [{ keywords: [kw('1')], nextToken: 't1' }, { keywords: [kw('2')], nextToken: 't1' }, { keywords: [kw('9')] }]);
    const status: ListingStatus = { complete: true };
    const bids = await client.listAllSpKeywords([], status);
    expect(post).toHaveBeenCalledTimes(2);
    expect(bids).toHaveLength(2);
    expect(status).toEqual({ complete: false, stop: 'repeated_token' });
  });

  it('a page failing mid-listing throws, so bid-sync keeps the previous mirror', async () => {
    let n = 0;
    (client as unknown as Record<string, unknown>)['post'] = vi.fn(async () => {
      if (n++ === 1) throw new Error('Amazon Ads API 500: x');
      return { keywords: [kw('1')], nextToken: 't1' };
    });
    await expect(client.listAllSpKeywords([], { complete: false })).rejects.toThrow('500');
  });

  it('callers without a status keep working', async () => {
    stub('post', [{ keywords: [kw('1')] }]);
    expect(await client.listAllSpKeywords()).toEqual([{ keywordId: '1', bid: 0.5 }]);
  });
});

describe('listAllSbKeywords', () => {
  it('pages by startIndex until a short page, de-duplicating', async () => {
    const full = Array.from({ length: 100 }, (_, i) => kw(`s${i}`));
    const get = stub('get', [full, [kw('s99'), kw('s100')]]);
    const status: ListingStatus = { complete: false };
    const bids = await client.listAllSbKeywords([], status);
    expect(bids).toHaveLength(101);
    expect(status.complete).toBe(true);
    expect((get.mock.calls as unknown[][]).map((c) => String(c[0]))).toEqual([
      expect.stringContaining('startIndex=0&'), expect.stringContaining('startIndex=100&'),
    ]);
  });

  it('an empty first page is a complete, empty listing', async () => {
    stub('get', [[]]);
    const status: ListingStatus = { complete: false };
    expect(await client.listAllSbKeywords([], status)).toEqual([]);
    expect(status.complete).toBe(true);
  });
});
