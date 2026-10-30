/**
 * collectPages: a paged Amazon listing is collected once, de-duplicated, and marked complete
 * only when it really ended.
 */
import { describe, expect, it, vi } from 'vitest';
import { collectPages } from '../../utils/amazon-listing.util.js';

type It = { id: string };
const pages = (list: Array<{ items: It[]; next?: string | null }>) => {
  const fetchPage = vi.fn(async (_t: string | undefined, page: number) => list[page] ?? { items: [] });
  return fetchPage;
};
const key = (x: It) => x.id;

describe('collectPages', () => {
  it('follows tokens across several pages and ends complete', async () => {
    const fetchPage = pages([{ items: [{ id: 'a' }, { id: 'b' }], next: 't1' }, { items: [{ id: 'c' }], next: 't2' }, { items: [{ id: 'd' }] }]);
    const r = await collectPages({ fetchPage, key, maxPages: 10 });
    expect(r.items.map(key)).toEqual(['a', 'b', 'c', 'd']);
    expect(r).toMatchObject({ complete: true, stop: 'done', pages: 3, duplicates: 0 });
    expect(fetchPage.mock.calls.map((c) => c[0])).toEqual([undefined, 't1', 't2']);
  });

  it('an empty page that still carries a token is followed; an empty last page ends it', async () => {
    const r = await collectPages({ fetchPage: pages([{ items: [], next: 't1' }, { items: [{ id: 'a' }], next: 't2' }, { items: [] }]), key, maxPages: 10 });
    expect(r.items.map(key)).toEqual(['a']);
    expect(r.complete).toBe(true);
    const none = await collectPages({ fetchPage: pages([{ items: [] }]), key, maxPages: 10 });
    expect(none).toMatchObject({ items: [], complete: true, pages: 1 });
  });

  it('stops on a token it was already given, and says the listing is incomplete', async () => {
    const fetchPage = pages([{ items: [{ id: 'a' }], next: 't1' }, { items: [{ id: 'b' }], next: 't1' }, { items: [{ id: 'z' }] }]);
    const r = await collectPages({ fetchPage, key, maxPages: 10 });
    expect(r).toMatchObject({ complete: false, stop: 'repeated_token', pages: 2 });
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('keeps an item once when pages overlap', async () => {
    const r = await collectPages({ fetchPage: pages([{ items: [{ id: 'a' }, { id: 'b' }], next: 't1' }, { items: [{ id: 'b' }, { id: 'c' }] }]), key, maxPages: 10 });
    expect(r.items.map(key)).toEqual(['a', 'b', 'c']);
    expect(r.duplicates).toBe(1);
    expect(r.complete).toBe(true);
  });

  it('a page that fails mid-listing throws, so the caller never treats a part as the whole', async () => {
    const fetchPage = vi.fn(async (_t: string | undefined, page: number) => {
      if (page === 1) throw new Error('Amazon Ads API 500: x');
      return { items: [{ id: `p${page}` }], next: `t${page + 1}` };
    });
    await expect(collectPages({ fetchPage, key, maxPages: 10 })).rejects.toThrow('500');
  });

  it('the page cap and the item cap end the listing as incomplete', async () => {
    const endless = vi.fn(async (_t: string | undefined, page: number) => ({ items: [{ id: `p${page}` }], next: `t${page + 1}` }));
    const r = await collectPages({ fetchPage: endless, key, maxPages: 3 });
    expect(r).toMatchObject({ complete: false, stop: 'page_cap', pages: 3 });
    expect(r.items).toHaveLength(3);

    const capped = await collectPages({ fetchPage: pages([{ items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }]), key, maxPages: 10, maxItems: 2 });
    expect(capped).toMatchObject({ complete: false, stop: 'item_cap' });
    expect(capped.items).toHaveLength(2);
    // Exactly at the cap with nothing after it is complete.
    const exact = await collectPages({ fetchPage: pages([{ items: [{ id: 'a' }, { id: 'b' }] }]), key, maxPages: 10, maxItems: 2 });
    expect(exact).toMatchObject({ complete: true, stop: 'done' });
  });
});
