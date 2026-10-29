/**
 * Collects a paged Amazon listing (nextToken, or startIndex expressed as a token) into one
 * de-duplicated list, and says whether the listing is COMPLETE.
 *
 * Callers that replace a stored copy with the listing (the keyword mirror) must only do so
 * when `complete` is true: a listing cut short by the page cap, the item cap or a repeated
 * token would delete rows that still exist. An error from a page is not caught here; it
 * reaches the caller, which treats the whole listing as failed. Retries and backoff for a
 * single page happen below this, in the Ads client's request path.
 */
export type PageStop = 'done' | 'page_cap' | 'item_cap' | 'repeated_token';

export interface Paged<T> {
  items: T[];
  complete: boolean;
  stop: PageStop;
  pages: number;
  /** Items seen again (same key) on a later page, dropped. */
  duplicates: number;
}

export async function collectPages<T>(opts: {
  /** Fetches one page. `token` is undefined for the first page. */
  fetchPage: (token: string | undefined, page: number) => Promise<{ items: T[]; next?: string | null }>;
  /** Identity of an item; the first copy wins. */
  key: (item: T) => string;
  maxPages: number;
  maxItems?: number;
}): Promise<Paged<T>> {
  const seen = new Set<string>();
  const tokens = new Set<string>();
  const items: T[] = [];
  let duplicates = 0;
  let token: string | undefined;
  let pages = 0;

  for (;;) {
    if (pages >= opts.maxPages) return { items, complete: false, stop: 'page_cap', pages, duplicates };
    const res = await opts.fetchPage(token, pages);
    pages++;
    for (const it of res.items ?? []) {
      const k = opts.key(it);
      if (seen.has(k)) { duplicates++; continue; }
      seen.add(k);
      items.push(it);
      if (opts.maxItems != null && items.length >= opts.maxItems) {
        // Exactly at the cap with nothing after it is still complete.
        const more = !!res.next || (res.items ?? []).indexOf(it) < (res.items ?? []).length - 1;
        return { items, complete: !more, stop: more ? 'item_cap' : 'done', pages, duplicates };
      }
    }
    const next = res.next ? String(res.next) : undefined;
    if (!next) return { items, complete: true, stop: 'done', pages, duplicates };
    // Amazon handing back a token it already gave means the listing would loop forever.
    if (tokens.has(next)) return { items, complete: false, stop: 'repeated_token', pages, duplicates };
    tokens.add(next);
    token = next;
  }
}
