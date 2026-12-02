/** Buy Box share from getCompetitiveSummary (shape as Amazon answered on account 192, 2 Dec 2026). */
import { describe, it, expect } from 'vitest';
import { buyBoxReading } from '../../utils/buy-box.util.js';
import { spApiHostFor } from '../../lib/sp-api.client.js';

const ME = 'AAVETFWK018SL';
const seg = (w: number) => ({ customerMembership: 'PRIME', segmentDetails: { glanceViewWeightPercentage: w } });
const offer = (sellerId: string, price: number, weights: number[]) => ({
  condition: 'New', fulfillmentType: 'AFN', sellerId, listingPrice: { amount: price, currencyCode: 'USD' },
  featuredOfferSegments: weights.map(seg),
});
const body = (asin: string, offers: ReturnType<typeof offer>[]) => ({
  asin, marketplaceId: 'ATVPDKIKX0DER', featuredBuyingOptions: [{ buyingOptionType: 'New', segmentedFeaturedOffers: offers }],
});

describe('buyBoxReading', () => {
  it('100% when the seller holds every segment (B099FM7B1T on 192)', () => {
    expect(buyBoxReading(body('B099FM7B1T', [offer(ME, 90.99, [45.76, 7.63, 0.85, 45.76])]), ME))
      .toEqual({ asin: 'B099FM7B1T', pct: 100, winner_seller_id: null, winner_price: null, suppressed: false });
  });

  it('the share of page views where the seller holds it, and who holds the rest', () => {
    const r = buyBoxReading(body('B07WJ75LCF', [offer(ME, 20, [30]), offer('A2F8QH83YSA2LG', 18.5, [45.76, 24.24])]), ME)!;
    expect(r.pct).toBe(30);
    expect(r.winner_seller_id).toBe('A2F8QH83YSA2LG');
    expect(r.winner_price).toBe(18.5);
  });

  it('0% and suppressed when Amazon shows no featured offer', () => {
    expect(buyBoxReading({ asin: 'b0x', featuredBuyingOptions: [] }, ME))
      .toEqual({ asin: 'B0X', pct: 0, winner_seller_id: null, winner_price: null, suppressed: true });
  });

  it('only the New buying option counts, and an answer without an ASIN is skipped', () => {
    const used = { asin: 'B1', featuredBuyingOptions: [{ buyingOptionType: 'Used', segmentedFeaturedOffers: [offer('OTHER', 5, [100])] }] };
    expect(buyBoxReading(used, ME)!.suppressed).toBe(true);
    expect(buyBoxReading({}, ME)).toBeNull();
  });
});

describe('spApiHostFor', () => {
  it('picks the regional host', () => {
    expect(spApiHostFor('us-east-1')).toBe('sellingpartnerapi-na.amazon.com');
    expect(spApiHostFor('eu-west-1')).toBe('sellingpartnerapi-eu.amazon.com');
    expect(spApiHostFor('us-west-2')).toBe('sellingpartnerapi-fe.amazon.com');
    expect(spApiHostFor(undefined)).toBe('sellingpartnerapi-na.amazon.com');
  });
});
