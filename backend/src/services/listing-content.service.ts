/**
 * Reads a seller's own listing content (title, bullets, description, backend search terms) from
 * the SP-API Listings Items API, one SKU per request (5 a second). Read only. Kept 10 minutes.
 */
import { openSpApiSession, spApiCall, type SpApiSession } from '../lib/sp-api.client.js';
import { readListingItem, type ListingContent } from '../utils/listing-content.util.js';
import { TtlCache } from '../utils/memory-cache.util.js';
import { logger } from '../utils/logger.js';

const cache = new TtlCache<ListingContent>({ ttlMs: 10 * 60_000, maxEntries: 500 });
const DEFAULT_GAP_MS = 220;
const MAX_429_TRIES = 3;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export type ListingContentResult =
  | { sku: string; ok: true; content: ListingContent }
  | { sku: string; ok: false; reason: 'not_found' | 'refused' | 'throttled' | 'failed'; message: string };

const REFUSED = 'Amazon refused the listing read. The Listings access may be missing for this seller: reconnect Seller Central, or the SP-API app lacks the Product Listing role.';

async function readOne(s: SpApiSession, marketplaceId: string, sku: string): Promise<{ result: ListingContentResult; gapMs: number }> {
  const path = `/listings/2021-08-01/items/${encodeURIComponent(s.sellerId!)}/${encodeURIComponent(sku)}`
    + `?marketplaceIds=${marketplaceId}&includedData=summaries,attributes,issues`;
  let gapMs = DEFAULT_GAP_MS;
  for (let attempt = 1; attempt <= MAX_429_TRIES; attempt++) {
    const a = await spApiCall<Record<string, unknown>>(s, 'GET', path);
    gapMs = a.rateLimit ? Math.ceil(1000 / a.rateLimit) : DEFAULT_GAP_MS;
    if (a.status === 429) { await sleep((a.retryAfter ?? 2 ** attempt) * 1000); continue; }
    if (a.status === 404) return { gapMs, result: { sku, ok: false, reason: 'not_found', message: 'Amazon has no listing with this SKU for this seller in this marketplace.' } };
    if (a.status === 401 || a.status === 403) return { gapMs, result: { sku, ok: false, reason: 'refused', message: REFUSED } };
    if (a.status < 200 || a.status >= 300 || !a.data) return { gapMs, result: { sku, ok: false, reason: 'failed', message: `Amazon answered ${a.status}.` } };
    return { gapMs, result: { sku, ok: true, content: readListingItem({ sku, ...a.data }, marketplaceId) } };
  }
  return { gapMs, result: { sku, ok: false, reason: 'throttled', message: 'Amazon is limiting requests right now. Try again in a minute.' } };
}

export const listingContentService = {
  /** One result per SKU, in the order given. Throws only when there is no SP-API connection or seller id. */
  async read(dbName: string, marketplaceId: string, skus: string[]): Promise<ListingContentResult[]> {
    const session = await openSpApiSession(dbName, marketplaceId);
    if (!session) throw new Error('This account has no live Seller Central (SP-API) connection in this marketplace.');
    if (!session.sellerId) throw new Error('The stored Seller Central connection has no seller id; reconnect it.');
    const out: ListingContentResult[] = [];
    for (const sku of skus) {
      const key = `${dbName}|${marketplaceId}|${sku}`;
      const hit = cache.get(key);
      if (hit) { out.push({ sku, ok: true, content: hit }); continue; }
      try {
        const { result, gapMs } = await readOne(session, marketplaceId, sku);
        if (result.ok) cache.set(key, result.content);
        out.push(result);
        await sleep(gapMs);
      } catch (err) {
        logger.warn(`listing-content: ${sku} failed: ${(err as Error).message}`);
        out.push({ sku, ok: false, reason: 'failed', message: 'The read failed (network or timeout).' });
      }
    }
    return out;
  },
};
