import { describe, it, expect } from 'vitest';
import { catalogView, offersView, marketRow, MAX_OFFERS_SHOWN, type OffersPayload } from '../../utils/market-intel.util.js';

const usd = (a: number) => ({ CurrencyCode: 'USD', Amount: a });
const offer = (seller: string, price: number, extra: Record<string, unknown> = {}) => ({
  SellerId: seller, ListingPrice: usd(price), Shipping: usd(0), IsFulfilledByAmazon: false, IsBuyBoxWinner: false, ...extra,
});

describe('offersView', () => {
  const payload: OffersPayload = {
    ASIN: 'B092SZH4BP', status: 'Success',
    Summary: {
      TotalOfferCount: 2, ListPrice: usd(299.99),
      LowestPrices: [{ condition: 'new', fulfillmentChannel: 'Merchant', LandedPrice: usd(239.99) }],
      BuyBoxPrices: [{ LandedPrice: usd(239.99) }],
    },
    Offers: [offer('RIVAL', 239.99, { IsBuyBoxWinner: true }), offer('ME', 299.99)],
  };

  it('names the Buy Box winner and says whether it is the seller', () => {
    const v = offersView('B092SZH4BP', payload, 'RIVAL');
    expect(v.buy_box).toMatchObject({ seller_id: 'RIVAL', is_ours: true, price: 239.99 });
    expect(offersView('B092SZH4BP', payload, 'ME').buy_box?.is_ours).toBe(false);
  });

  it('works out how far the seller own offer is from the Buy Box price', () => {
    const v = offersView('B092SZH4BP', payload, 'ME');
    expect(v.our_offer).toEqual({ price: 299.99, is_buy_box: false, price_vs_buy_box_pct: 25 });
    expect(v.lowest_new_price).toBe(239.99);
    expect(v.list_price).toBe(299.99);
    expect(v.offer_count).toBe(2);
    expect(v.currency).toBe('USD');
  });

  it('has no our_offer when the seller does not sell it (a competitor ASIN)', () => {
    expect(offersView('B092SZH4BP', payload, 'SOMEONE').our_offer).toBeNull();
  });

  it('keeps the cheapest offers, plus the winner and the seller own offer however expensive', () => {
    const many: OffersPayload = {
      ASIN: 'X', Summary: { TotalOfferCount: 14 },
      Offers: [
        ...Array.from({ length: 12 }, (_, i) => offer(`S${i}`, 10 + i)),
        offer('WIN', 99, { IsBuyBoxWinner: true }), offer('ME', 120),
      ],
    };
    const v = offersView('X', many, 'ME');
    expect(v.offers.length).toBe(MAX_OFFERS_SHOWN + 2);
    expect(v.offers.some((o) => o.is_buy_box)).toBe(true);
    expect(v.offers.some((o) => o.is_ours)).toBe(true);
    expect(v.offers[0]!.price).toBe(10);
  });

  it('reports no buyable offers, and an unread answer, plainly', () => {
    expect(offersView('A', { ASIN: 'A', status: 'NoBuyableOffers', Summary: { TotalOfferCount: 0 }, Offers: [] }, null).offers_status).toBe('no_buyable_offers');
    expect(offersView('A', undefined, null)).toMatchObject({ offers_status: 'not_read', buy_box: null, offers: [] });
  });
});

describe('catalogView and marketRow', () => {
  const item = {
    asin: 'B092SZH4BP',
    summaries: [{ itemName: 'TACTIK Soft Top', brand: 'TACTIK' }],
    salesRanks: [{ classificationRanks: [{ title: 'Jeep Soft Tops', rank: 7 }], displayGroupRanks: [{ title: 'Automotive', rank: 89631 }] }],
  };
  it('reads title, brand and the ranks', () => {
    expect(catalogView(item)).toEqual({
      title: 'TACTIK Soft Top', brand: 'TACTIK',
      bsr: [{ category: 'Jeep Soft Tops', rank: 7 }], main_category_rank: { category: 'Automotive', rank: 89631 },
    });
  });
  it('an ASIN missing from the catalog answer has empty fields, not an error', () => {
    expect(catalogView(undefined)).toEqual({ title: null, brand: null, bsr: [], main_category_rank: null });
  });
  it('joins the two answers', () => {
    const row = marketRow('B092SZH4BP', { ASIN: 'B092SZH4BP', Summary: { TotalOfferCount: 1 }, Offers: [offer('ME', 5, { IsBuyBoxWinner: true })] }, item, 'ME');
    expect(row).toMatchObject({ asin: 'B092SZH4BP', title: 'TACTIK Soft Top', our_offer: { is_buy_box: true } });
  });
});
