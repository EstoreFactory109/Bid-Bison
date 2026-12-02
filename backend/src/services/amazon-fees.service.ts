/**
 * Amazon's own fee per unit (referral + FBA + closing fees) for a product at a price, from the
 * Product Fees API (getMyFeesEstimates, Pricing role; probed on account 192, Dec 2026: an FBM
 * listing $204 = 12% referral, an FBA one $206.67 = referral $148.20 + FBA $58.47). It is Amazon's
 * estimate at that price, not the fee charged on each past order (that is the Finances API).
 *
 * Asked 20 ASINs a request, paced by Amazon's rate header (0.5 a second), within a time budget;
 * every answer is kept 24 hours per account, marketplace, ASIN, price and fulfilment, so a page
 * that needed several requests the first time is instant after. ASINs not answered (budget
 * reached, Amazon's error for that ASIN) are left out: the caller says so.
 */
import { openSpApiSession, spApiCall, type SpApiSession } from '../lib/sp-api.client.js';
import { TtlCache } from '../utils/memory-cache.util.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import { chunk } from '../utils/number.util.js';
import { logger } from '../utils/logger.js';

export interface FeeItem { asin: string; price: number; fba: boolean }
export interface UnitFee { total: number; referral: number; fba: number; other: number }

const BATCH = 20;
const DEFAULT_GAP_MS = 2000;
const cache = new TtlCache<UnitFee>({ ttlMs: 24 * 60 * 60 * 1000, maxEntries: 50_000 });

const keyOf = (dbName: string, marketplaceId: string, i: FeeItem) =>
  `${dbName}:${marketplaceId}:${i.asin}:${Math.round(i.price * 100)}:${i.fba ? 'fba' : 'fbm'}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const r2 = (n: number) => Math.round(n * 100) / 100;

interface FeeAnswer {
  Status?: string;
  FeesEstimateIdentifier?: { IdValue?: string };
  FeesEstimate?: { TotalFeesEstimate?: { Amount?: number }; FeeDetailList?: Array<{ FeeType?: string; FinalFee?: { Amount?: number } }> };
}

/** One Amazon answer as a unit fee, or null when Amazon gave no estimate. Pure, for the tests. */
export function unitFeeOf(a: FeeAnswer): UnitFee | null {
  if (a.Status !== 'Success') return null;
  const total = Number(a.FeesEstimate?.TotalFeesEstimate?.Amount);
  if (!Number.isFinite(total) || total < 0) return null;
  let referral = 0, fba = 0;
  for (const f of a.FeesEstimate?.FeeDetailList ?? []) {
    const v = Number(f.FinalFee?.Amount) || 0;
    if (f.FeeType === 'ReferralFee') referral += v;
    else if (f.FeeType === 'FBAFees') fba += v;
  }
  return { total: r2(total), referral: r2(referral), fba: r2(fba), other: r2(Math.max(0, total - referral - fba)) };
}

export const amazonFeesService = {
  /**
   * Fee per unit for each item (keyed by ASIN). Null when there is no SP-API connection; a map
   * without some ASINs when they could not be read within `budgetMs`.
   */
  async unitFees(dbName: string, marketplaceId: string, items: FeeItem[], budgetMs = 25_000): Promise<Map<string, UnitFee> | null> {
    const out = new Map<string, UnitFee>();
    const todo: FeeItem[] = [];
    for (const i of items) {
      if (!(i.price > 0)) continue;
      const hit = cache.get(keyOf(dbName, marketplaceId, i));
      if (hit) out.set(i.asin, hit); else todo.push(i);
    }
    if (!todo.length) return out;
    let session: SpApiSession | null;
    try {
      session = await openSpApiSession(dbName, marketplaceId);
    } catch (err) {
      logger.warn(`amazon-fees: SP-API session failed marketplace=${marketplaceId}: ${(err as Error).message}`);
      return out.size ? out : null;
    }
    if (!session) return out.size ? out : null;
    const currency = getMarketplaceById(marketplaceId)?.currency_code ?? 'USD';
    const started = Date.now();
    for (const batch of chunk(todo, BATCH)) {
      if (Date.now() - started > budgetMs) break;
      const byId = new Map(batch.map((i, n) => [`bb-${n}`, i]));
      const body = batch.map((i, n) => ({
        IdType: 'ASIN', IdValue: i.asin,
        FeesEstimateRequest: {
          MarketplaceId: marketplaceId, IsAmazonFulfilled: i.fba, Identifier: `bb-${n}`,
          PriceToEstimateFees: { ListingPrice: { CurrencyCode: currency, Amount: r2(i.price) } },
        },
      }));
      let gapMs = DEFAULT_GAP_MS;
      try {
        const a = await spApiCall<Array<FeeAnswer & { FeesEstimateIdentifier?: { SellerInputIdentifier?: string; IdValue?: string } }>>(
          session, 'POST', '/products/fees/v0/feesEstimate', body);
        if (a.rateLimit) gapMs = Math.ceil(1000 / a.rateLimit);
        if (a.status === 401 || a.status === 403) {
          logger.warn(`amazon-fees: Amazon refused the fees API marketplace=${marketplaceId} (${a.status})`);
          break;
        }
        if (a.status === 429) { await sleep((a.retryAfter ?? 2) * 1000); continue; }
        for (const r of Array.isArray(a.data) ? a.data : []) {
          const item = byId.get(String(r.FeesEstimateIdentifier?.SellerInputIdentifier ?? ''))
            ?? batch.find((i) => i.asin === String(r.FeesEstimateIdentifier?.IdValue ?? '').toUpperCase());
          const fee = unitFeeOf(r);
          if (!item || !fee) continue;
          cache.set(keyOf(dbName, marketplaceId, item), fee);
          out.set(item.asin, fee);
        }
      } catch (err) {
        logger.warn(`amazon-fees: request failed marketplace=${marketplaceId}: ${(err as Error).message}`);
      }
      await sleep(gapMs);
    }
    return out;
  },
};
