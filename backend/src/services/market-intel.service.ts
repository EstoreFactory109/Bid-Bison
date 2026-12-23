/**
 * Competitor prices, offers and Best Sellers Rank for up to 20 ASINs of any seller (Aakaar list
 * #49). Read only: Product Pricing API getItemOffersBatch (one request for all ASINs, Amazon allows
 * one every 10 seconds) plus Catalog Items API searchCatalogItems (one request, 20 ASINs). Both
 * need only the LWA token. Kept 10 minutes per ASIN and marketplace.
 */
import { openSpApiSession, spApiCall, type SpApiSession } from '../lib/sp-api.client.js';
import { marketRow, type CatalogItem, type MarketRow, type OffersPayload } from '../utils/market-intel.util.js';
import { TtlCache } from '../utils/memory-cache.util.js';
import { logger } from '../utils/logger.js';

export const MARKET_MAX_ASINS = 20;
const cache = new TtlCache<MarketRow>({ ttlMs: 10 * 60_000, maxEntries: 1000 });
const MAX_429_TRIES = 3;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface OffersBatch { responses?: Array<{ status?: { statusCode?: number }; body?: { payload?: OffersPayload }; request?: { Asin?: string } }> }

/** Amazon's answer, with 429s waited out. null = could not be read (the rows then say so). */
async function call<T>(s: SpApiSession, method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ data: T | null; denied: boolean }> {
  for (let attempt = 1; attempt <= MAX_429_TRIES; attempt++) {
    const a = await spApiCall<T>(s, method, path, body, 45_000);
    if (a.status === 429) { await sleep((a.retryAfter ?? 5 * attempt) * 1000); continue; }
    if (a.status === 401 || a.status === 403) return { data: null, denied: true };
    if (a.status < 200 || a.status >= 300) return { data: null, denied: false };
    return { data: a.data, denied: false };
  }
  return { data: null, denied: false };
}

export interface MarketResult {
  rows: MarketRow[];
  /** What could not be read, in words (never guessed as empty). */
  problems: string[];
}

export const marketIntelService = {
  async read(dbName: string, marketplaceId: string, asins: string[]): Promise<MarketResult> {
    const session = await openSpApiSession(dbName, marketplaceId);
    if (!session) throw new Error('This account has no live Seller Central (SP-API) connection in this marketplace.');
    const wanted = [...new Set(asins.map((a) => a.toUpperCase()))].slice(0, MARKET_MAX_ASINS);
    const keyOf = (asin: string) => `${dbName}|${marketplaceId}|${asin}`;
    const have = new Map<string, MarketRow>();
    for (const a of wanted) { const hit = cache.get(keyOf(a)); if (hit) have.set(a, hit); }
    const todo = wanted.filter((a) => !have.has(a));
    const problems: string[] = [];

    if (todo.length) {
      const [offers, catalog] = await Promise.all([
        call<OffersBatch>(session, 'POST', '/batches/products/pricing/v0/itemOffers', {
          requests: todo.map((asin) => ({ uri: `/products/pricing/v0/items/${asin}/offers`, method: 'GET', MarketplaceId: marketplaceId, ItemCondition: 'New', CustomerType: 'Consumer' })),
        }).catch((err: Error) => { logger.warn(`market-intel: offers failed: ${err.message}`); return { data: null, denied: false }; }),
        call<{ items?: CatalogItem[] }>(session, 'GET',
          `/catalog/2022-04-01/items?identifiers=${todo.join(',')}&identifiersType=ASIN&marketplaceIds=${marketplaceId}&includedData=summaries,salesRanks&pageSize=20`)
          .catch((err: Error) => { logger.warn(`market-intel: catalog failed: ${err.message}`); return { data: null, denied: false }; }),
      ]);
      if (offers.denied) problems.push('Amazon refused the Product Pricing read (the Pricing role or the connection).');
      else if (!offers.data) problems.push('Prices and offers could not be read right now.');
      if (catalog.denied) problems.push('Amazon refused the catalog read.');
      else if (!catalog.data) problems.push('Titles and ranks could not be read right now.');

      const payloadOf = new Map<string, OffersPayload>();
      for (const r of offers.data?.responses ?? []) {
        const asin = String(r.body?.payload?.ASIN ?? r.request?.Asin ?? '').toUpperCase();
        if (asin && r.status?.statusCode === 200 && r.body?.payload) payloadOf.set(asin, r.body.payload);
      }
      const itemOf = new Map((catalog.data?.items ?? []).map((i) => [String(i.asin ?? '').toUpperCase(), i]));
      for (const asin of todo) {
        const row = marketRow(asin, payloadOf.get(asin), itemOf.get(asin), session.sellerId);
        have.set(asin, row);
        // A row whose prices could not be read is not kept: the next ask tries again.
        if (row.offers_status !== 'not_read') cache.set(keyOf(asin), row);
      }
    }
    return { rows: wanted.map((a) => have.get(a)!), problems };
  },
};
