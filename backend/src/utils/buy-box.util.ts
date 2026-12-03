/**
 * Buy Box from the Product Pricing API (getCompetitiveSummary, v2022-05-01, includedData
 * featuredBuyingOptions). It replaced the Sales and Traffic report's buy_box_percentage (that
 * report needs the Brand Analytics role our app does not have; Dec 2026). Pure, for the tests.
 *
 * Amazon answers, per ASIN, the featured offer (the Buy Box) for each shopper segment (Prime,
 * non-Prime, sample locations) with the share of the product's page views that segment carries
 * (`glanceViewWeightPercentage`). The seller's Buy Box % is the sum of the shares of the segments
 * whose featured offer is theirs: the closest live figure to the old report's Buy Box percentage.
 * Probed on account 192 (US, 2 Dec 2026): 4 of the 5 top ASINs at 100%, one won by another seller.
 */

export interface BuyBoxReading {
  asin: string;
  /** Share of page views where the seller holds the Buy Box, 0 to 100, one decimal. */
  pct: number;
  /** The seller holding the Buy Box in the largest share of views, when it is not this seller. */
  winner_seller_id: string | null;
  /** That seller's listing price. */
  winner_price: number | null;
  /** True when Amazon shows no featured offer at all (Buy Box suppressed). */
  suppressed: boolean;
}

interface Money { amount?: number; currencyCode?: string }
interface Segment { segmentDetails?: { glanceViewWeightPercentage?: number } }
interface FeaturedOffer { sellerId?: string; listingPrice?: Money; featuredOfferSegments?: Segment[] }
interface BuyingOption { buyingOptionType?: string; segmentedFeaturedOffers?: FeaturedOffer[] }
export interface CompetitiveSummaryBody { asin?: string; featuredBuyingOptions?: BuyingOption[] }

const r1 = (n: number) => Math.round(n * 10) / 10;

/** The reading for one ASIN, or null when the answer has no ASIN. New condition only. */
export function buyBoxReading(body: CompetitiveSummaryBody | null | undefined, sellerId: string): BuyBoxReading | null {
  const asin = String(body?.asin ?? '').toUpperCase();
  if (!asin) return null;
  const options = (body?.featuredBuyingOptions ?? []).filter((o) => !o.buyingOptionType || o.buyingOptionType === 'New');
  const offers = options.flatMap((o) => o.segmentedFeaturedOffers ?? []);
  const weightOf = (o: FeaturedOffer) =>
    (o.featuredOfferSegments ?? []).reduce((n, s) => n + (Number(s.segmentDetails?.glanceViewWeightPercentage) || 0), 0);
  let mine = 0;
  let total = 0;
  const others = new Map<string, { weight: number; price: number | null }>();
  for (const o of offers) {
    const w = weightOf(o);
    total += w;
    if (o.sellerId === sellerId) { mine += w; continue; }
    const id = String(o.sellerId ?? '');
    const cur = others.get(id) ?? { weight: 0, price: null };
    others.set(id, { weight: cur.weight + w, price: cur.price ?? (o.listingPrice?.amount ?? null) });
  }
  // Shares are of all page views; when Amazon's segments do not add up to 100 (rounding, a
  // segment with no offer), scale to the views that had a featured offer.
  const pct = total > 0 ? Math.min(100, r1((mine / total) * 100)) : 0;
  const top = [...others.entries()].sort((a, b) => b[1].weight - a[1].weight)[0];
  return {
    asin,
    pct,
    winner_seller_id: pct < 100 && top ? top[0] || null : null,
    winner_price: pct < 100 && top ? top[1].price : null,
    suppressed: offers.length === 0,
  };
}
