/**
 * Competitor prices, offers and Best Sellers Rank for any ASIN (Aakaar list #49), read from the
 * Product Pricing API (v0 getItemOffersBatch) and the Catalog Items API (2022-04-01). Pure: turns
 * Amazon's answers into one compact row per ASIN. Probed on account 192 (US, 16 Dec 2026): the
 * offers answer works for a competitor's ASIN as well as the seller's own, and carries the Buy Box
 * winner, every offer's seller / price / fulfilment, the lowest prices, the offer counts and the
 * list price; the catalog answer carries the title, brand and category ranks.
 */

interface Money { CurrencyCode?: string; Amount?: number }
interface RawOffer {
  SellerId?: string; IsBuyBoxWinner?: boolean; IsFulfilledByAmazon?: boolean;
  ListingPrice?: Money; Shipping?: Money; SubCondition?: string;
  PrimeInformation?: { IsPrime?: boolean };
  SellerFeedbackRating?: { FeedbackCount?: number; SellerPositiveFeedbackRating?: number };
}
export interface OffersPayload {
  ASIN?: string; status?: string;
  Summary?: {
    TotalOfferCount?: number; ListPrice?: Money;
    LowestPrices?: Array<{ condition?: string; fulfillmentChannel?: string; LandedPrice?: Money }>;
    BuyBoxPrices?: Array<{ LandedPrice?: Money }>;
    SalesRankings?: Array<{ Rank?: number; ProductCategoryId?: string }>;
  };
  Offers?: RawOffer[];
}
export interface CatalogItem {
  asin?: string;
  summaries?: Array<{ itemName?: string; brand?: string; manufacturer?: string; itemClassification?: string }>;
  salesRanks?: Array<{
    classificationRanks?: Array<{ title?: string; rank?: number }>;
    displayGroupRanks?: Array<{ title?: string; rank?: number }>;
  }>;
}

export interface OfferRow {
  seller_id: string | null; is_ours: boolean; price: number | null; shipping: number | null;
  fulfilled_by_amazon: boolean; prime: boolean | null; is_buy_box: boolean; seller_rating_pct: number | null; seller_ratings: number | null;
}
export interface MarketRow {
  asin: string;
  title: string | null; brand: string | null;
  /** Best Sellers Rank: the category list (narrowest first) and the main category. */
  bsr: { category: string; rank: number }[];
  main_category_rank: { category: string; rank: number } | null;
  /** 'ok' | 'no_buyable_offers' | 'not_read'. */
  offers_status: 'ok' | 'no_buyable_offers' | 'not_read';
  currency: string | null;
  buy_box: { seller_id: string | null; is_ours: boolean; price: number | null; fulfilled_by_amazon: boolean | null } | null;
  lowest_new_price: number | null;
  list_price: number | null;
  offer_count: number | null;
  our_offer: { price: number | null; is_buy_box: boolean; price_vs_buy_box_pct: number | null } | null;
  offers: OfferRow[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (m: Money | undefined): number | null => (m && Number.isFinite(Number(m.Amount)) ? r2(Number(m.Amount)) : null);

/** How many offers are listed per ASIN (the cheapest, the Buy Box winner and the seller's own always are). */
export const MAX_OFFERS_SHOWN = 8;

export function catalogView(item: CatalogItem | undefined): Pick<MarketRow, 'title' | 'brand' | 'bsr' | 'main_category_rank'> {
  const s = item?.summaries?.[0];
  const rank = item?.salesRanks?.[0];
  const cls = (rank?.classificationRanks ?? []).filter((r) => r.title && Number.isFinite(Number(r.rank)));
  const main = (rank?.displayGroupRanks ?? []).find((r) => r.title && Number.isFinite(Number(r.rank)));
  return {
    title: s?.itemName ?? null,
    brand: s?.brand ?? s?.manufacturer ?? null,
    bsr: cls.map((r) => ({ category: String(r.title), rank: Number(r.rank) })),
    main_category_rank: main ? { category: String(main.title), rank: Number(main.rank) } : null,
  };
}

/** One row from Amazon's offers answer for an ASIN. `sellerId` marks the seller's own offer. */
export function offersView(asin: string, payload: OffersPayload | null | undefined, sellerId: string | null): Omit<MarketRow, 'title' | 'brand' | 'bsr' | 'main_category_rank'> {
  const empty = { asin, currency: null, buy_box: null, lowest_new_price: null, list_price: null, offer_count: null, our_offer: null, offers: [] as OfferRow[] };
  if (!payload) return { ...empty, offers_status: 'not_read' };
  const sum = payload.Summary ?? {};
  const raw = payload.Offers ?? [];
  const toRow = (o: RawOffer): OfferRow => ({
    seller_id: o.SellerId ?? null, is_ours: !!sellerId && o.SellerId === sellerId,
    price: num(o.ListingPrice), shipping: num(o.Shipping),
    fulfilled_by_amazon: !!o.IsFulfilledByAmazon, prime: o.PrimeInformation?.IsPrime ?? null, is_buy_box: !!o.IsBuyBoxWinner,
    seller_rating_pct: o.SellerFeedbackRating?.SellerPositiveFeedbackRating ?? null, seller_ratings: o.SellerFeedbackRating?.FeedbackCount ?? null,
  });
  const rows = raw.map(toRow);
  const landed = (o: OfferRow) => (o.price ?? Infinity) + (o.shipping ?? 0);
  // Cheapest first, but the winner and the seller's own offer are never cut.
  const ranked = [...rows].sort((a, b) => landed(a) - landed(b));
  const keep = new Set<OfferRow>(ranked.slice(0, MAX_OFFERS_SHOWN));
  for (const o of rows) if (o.is_buy_box || o.is_ours) keep.add(o);
  const shown = ranked.filter((o) => keep.has(o));

  const winner = rows.find((o) => o.is_buy_box) ?? null;
  const ours = rows.find((o) => o.is_ours) ?? null;
  const bbPrice = winner?.price ?? num(sum.BuyBoxPrices?.[0]?.LandedPrice);
  const lowest = (sum.LowestPrices ?? []).filter((l) => (l.condition ?? 'new').toLowerCase() === 'new').map((l) => num(l.LandedPrice)).filter((n): n is number => n != null);
  const currency = sum.ListPrice?.CurrencyCode ?? raw[0]?.ListingPrice?.CurrencyCode ?? sum.LowestPrices?.[0]?.LandedPrice?.CurrencyCode ?? null;
  const total = Number.isFinite(Number(sum.TotalOfferCount)) ? Number(sum.TotalOfferCount) : null;
  const noOffers = payload.status === 'NoBuyableOffers' || (total === 0 && !rows.length);

  return {
    asin, currency,
    offers_status: noOffers ? 'no_buyable_offers' : 'ok',
    buy_box: winner || bbPrice != null
      ? { seller_id: winner?.seller_id ?? null, is_ours: !!winner?.is_ours, price: bbPrice, fulfilled_by_amazon: winner ? winner.fulfilled_by_amazon : null }
      : null,
    lowest_new_price: lowest.length ? Math.min(...lowest) : null,
    list_price: num(sum.ListPrice),
    offer_count: total,
    our_offer: ours
      ? { price: ours.price, is_buy_box: ours.is_buy_box, price_vs_buy_box_pct: ours.price != null && bbPrice ? r2(((ours.price - bbPrice) / bbPrice) * 100) : null }
      : null,
    offers: shown,
  };
}

/** Joins the two answers for one ASIN. */
export function marketRow(asin: string, offers: OffersPayload | null | undefined, catalog: CatalogItem | undefined, sellerId: string | null): MarketRow {
  return { ...catalogView(catalog), ...offersView(asin, offers, sellerId) };
}
