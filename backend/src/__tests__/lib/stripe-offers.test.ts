/**
 * Link offers (`?offer=BISON50`): offers are defined in code (OFFERS), synced into
 * Stripe at startup (ensureOffers), and only a Promotion Code matching the offer's
 * own coupon and restriction is honoured. A failure to read Stripe means full price.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const stripe = {
  listActivePromotionCodes: vi.fn(),
  getCoupon: vi.fn(),
  createCoupon: vi.fn(),
  createPromotionCode: vi.fn(),
  deactivatePromotionCode: vi.fn(),
};
vi.mock('../../lib/stripe.client.js', () => ({ stripeClient: stripe }));

async function load() {
  vi.resetModules(); // fresh module-level cache per test
  return import('../../lib/stripe-offers.js');
}

const COUPON_ID = 'offer_bison50_p50_m3';
const coupon = (over: Record<string, unknown> = {}) => ({
  id: COUPON_ID, valid: true, duration: 'repeating', duration_in_months: 3, percent_off: 50, ...over,
});
const promo = (over: { id?: string; coupon?: Record<string, unknown>; firstTime?: boolean } = {}) => ({
  id: over.id ?? 'promo_123',
  promotion: { type: 'coupon', coupon: coupon(over.coupon) },
  restrictions: { first_time_transaction: over.firstTime ?? true },
});

describe('stripe-offers', () => {
  beforeEach(() => {
    for (const fn of Object.values(stripe)) fn.mockReset();
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_x');
  });

  it('defines BISON50 as 50% off for 3 months, first-time customers only', async () => {
    const { OFFERS, couponIdFor } = await load();
    expect(OFFERS['BISON50']).toEqual({ percentOff: 50, months: 3, firstTimeOnly: true, enabled: true });
    expect(couponIdFor('BISON50', OFFERS['BISON50']!)).toBe(COUPON_ID);
  });

  it('normalizes codes and rejects implausible ones', async () => {
    const { normalizeOfferCode } = await load();
    expect(normalizeOfferCode('  bison50 ')).toBe('BISON50');
    expect(normalizeOfferCode('')).toBeNull();
    expect(normalizeOfferCode('A'.repeat(33))).toBeNull();
    expect(normalizeOfferCode('bad code!')).toBeNull();
    expect(normalizeOfferCode(42)).toBeNull();
  });

  describe('resolveOffer', () => {
    it('resolves a defined code to its matching promotion code', async () => {
      stripe.listActivePromotionCodes.mockResolvedValue([promo()]);
      const { resolveOffer, publicOffer } = await load();
      const offer = await resolveOffer('bison50');
      expect(stripe.listActivePromotionCodes).toHaveBeenCalledWith('BISON50');
      expect(offer).toMatchObject({ promotionCodeId: 'promo_123', percentOff: 50, months: 3, firstTimeOnly: true });
      expect(publicOffer(offer)).toMatchObject({ valid: true, percent_off: 50, months: 3, first_time_only: true });
    });

    it('ignores codes not defined in OFFERS without calling Stripe', async () => {
      const { resolveOffer } = await load();
      expect(await resolveOffer('FREE100')).toBeNull();
      expect(stripe.listActivePromotionCodes).not.toHaveBeenCalled();
    });

    it('ignores a promotion code on a different coupon or restriction', async () => {
      stripe.listActivePromotionCodes.mockResolvedValueOnce([promo({ coupon: { id: 'manual_coupon' } })]);
      let mod = await load();
      expect(await mod.resolveOffer('BISON50')).toBeNull();

      stripe.listActivePromotionCodes.mockResolvedValueOnce([promo({ firstTime: false })]);
      mod = await load();
      expect(await mod.resolveOffer('BISON50')).toBeNull();
    });

    it('treats no promotion code or an invalid coupon as no offer', async () => {
      stripe.listActivePromotionCodes.mockResolvedValueOnce([]);
      let mod = await load();
      expect(await mod.resolveOffer('BISON50')).toBeNull();

      stripe.listActivePromotionCodes.mockResolvedValueOnce([promo({ coupon: { valid: false } })]);
      mod = await load();
      expect(await mod.resolveOffer('BISON50')).toBeNull();
    });

    it('returns null on a Stripe error and does not cache it', async () => {
      stripe.listActivePromotionCodes.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce([promo()]);
      const { resolveOffer } = await load();
      expect(await resolveOffer('BISON50')).toBeNull();
      expect(await resolveOffer('BISON50')).not.toBeNull();
    });

    it('caches a successful lookup', async () => {
      stripe.listActivePromotionCodes.mockResolvedValue([promo()]);
      const { resolveOffer } = await load();
      await resolveOffer('BISON50');
      await resolveOffer('bison50');
      expect(stripe.listActivePromotionCodes).toHaveBeenCalledTimes(1);
    });
  });

  describe('ensureOffers', () => {
    it('creates the coupon and promotion code when Stripe has neither', async () => {
      stripe.listActivePromotionCodes.mockResolvedValue([]);
      stripe.getCoupon.mockResolvedValue(null);
      stripe.createCoupon.mockResolvedValue(coupon());
      stripe.createPromotionCode.mockResolvedValue({ id: 'promo_new' });
      const { ensureOffers } = await load();
      await ensureOffers();
      expect(stripe.createCoupon).toHaveBeenCalledWith(expect.objectContaining({
        id: COUPON_ID, percent_off: 50, duration: 'repeating', duration_in_months: 3,
      }));
      expect(stripe.createPromotionCode).toHaveBeenCalledWith(expect.objectContaining({
        code: 'BISON50',
        promotion: { type: 'coupon', coupon: COUPON_ID },
        restrictions: { first_time_transaction: true },
      }));
    });

    it('changes nothing when Stripe already matches', async () => {
      stripe.listActivePromotionCodes.mockResolvedValue([promo()]);
      stripe.getCoupon.mockResolvedValue(coupon());
      const { ensureOffers } = await load();
      await ensureOffers();
      expect(stripe.createCoupon).not.toHaveBeenCalled();
      expect(stripe.createPromotionCode).not.toHaveBeenCalled();
      expect(stripe.deactivatePromotionCode).not.toHaveBeenCalled();
    });

    it('deactivates a stale BISON50 code before creating the right one', async () => {
      stripe.listActivePromotionCodes.mockResolvedValue([promo({ id: 'promo_old', coupon: { id: 'manual' } })]);
      stripe.getCoupon.mockResolvedValue(coupon());
      stripe.createPromotionCode.mockResolvedValue({ id: 'promo_new' });
      const { ensureOffers } = await load();
      await ensureOffers();
      expect(stripe.deactivatePromotionCode).toHaveBeenCalledWith('promo_old');
      const deactivatedAt = stripe.deactivatePromotionCode.mock.invocationCallOrder[0]!;
      const createdAt = stripe.createPromotionCode.mock.invocationCallOrder[0]!;
      expect(deactivatedAt).toBeLessThan(createdAt);
    });

    it('does not create a promotion code on a coupon that is no longer valid', async () => {
      stripe.listActivePromotionCodes.mockResolvedValue([]);
      stripe.getCoupon.mockResolvedValue(coupon({ valid: false }));
      const { ensureOffers } = await load();
      await expect(ensureOffers()).resolves.toBeUndefined();
      expect(stripe.createPromotionCode).not.toHaveBeenCalled();
    });

    it('is a no-op without a Stripe key', async () => {
      vi.stubEnv('STRIPE_SECRET_KEY', '');
      const { ensureOffers } = await load();
      await ensureOffers();
      expect(stripe.listActivePromotionCodes).not.toHaveBeenCalled();
    });
  });
});
