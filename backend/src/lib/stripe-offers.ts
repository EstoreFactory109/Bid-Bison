import type Stripe from 'stripe';
import { stripeClient } from './stripe.client.js';
import { logger } from '../utils/logger.js';

/**
 * Discount offers carried in on a marketing link (`?offer=BISON50`).
 *
 * The offers are defined HERE, in code (`OFFERS`). At startup `ensureOffers()` makes
 * Stripe match: it creates each offer's Coupon and its customer-facing Promotion Code
 * when missing, and switches off any other active Promotion Code with the same code.
 * Nothing has to be set up by hand in the Stripe Dashboard.
 *
 * Rules:
 *  - Only codes in `OFFERS` with `enabled: true` are honoured, so a promo code made in
 *    Stripe for some other purpose cannot be redeemed from a URL.
 *  - Offers apply to MONTHLY prices only, and only on a new Checkout. Both prices of a
 *    tier share one Stripe Product, so Stripe cannot restrict the coupon to monthly
 *    prices: the caller (subscriptionService.createCheckoutSession) enforces it.
 *  - Never throws: an unknown, expired or unreadable code means full price, so a stale
 *    link never blocks a purchase.
 *
 * Changing an offer: Stripe never lets a coupon's percent or duration change, so the
 * coupon id is derived from the terms (`couponIdFor`). Edit the terms here and deploy:
 * a new coupon is created, the Promotion Code is moved to it, and customers who already
 * redeemed keep the terms they signed up with. Set `enabled: false` to switch an offer
 * off (its Promotion Code is deactivated on the next start).
 */

export interface OfferDefinition {
  percentOff: number;
  /** How many billed months the discount covers (Stripe `repeating` coupon). */
  months: number;
  /** Only for customers with no earlier successful payment or invoice (checked by Stripe). */
  firstTimeOnly: boolean;
  enabled: boolean;
}

export const OFFERS: Readonly<Record<string, OfferDefinition>> = {
  BISON50: { percentOff: 50, months: 3, firstTimeOnly: true, enabled: true },
};

export interface ResolvedOffer {
  code: string;
  promotionCodeId: string;
  /** e.g. 50. Null for an amount-off coupon. */
  percentOff: number | null;
  /** Amount off in minor units, for an amount-off coupon. */
  amountOff: number | null;
  currency: string | null;
  duration: Stripe.Coupon.Duration;
  /** For a `repeating` coupon: how many billed months it covers. */
  months: number | null;
  firstTimeOnly: boolean;
}

const MAX_CODE_LENGTH = 32;
const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; value: ResolvedOffer | null }>();

/** Uppercased, trimmed code, or null when it is not a plausible code. */
export function normalizeOfferCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  if (!code || code.length > MAX_CODE_LENGTH || !/^[A-Z0-9_-]+$/.test(code)) return null;
  return code;
}

/** Coupon id for an offer's terms, e.g. `offer_bison50_p50_m3`. New terms = new coupon. */
export function couponIdFor(code: string, def: OfferDefinition): string {
  return `offer_${code.toLowerCase()}_p${def.percentOff}_m${def.months}`;
}

function enabledOffer(code: string): OfferDefinition | null {
  const def = OFFERS[code];
  return def && def.enabled ? def : null;
}

function couponOf(promo: Stripe.PromotionCode): Stripe.Coupon | null {
  const coupon = promo.promotion?.coupon;
  return coupon && typeof coupon !== 'string' ? coupon : null;
}

/** The Promotion Code that matches the offer exactly (its coupon and restriction). */
function matchingPromo(
  promos: Stripe.PromotionCode[],
  code: string,
  def: OfferDefinition,
): Stripe.PromotionCode | null {
  const couponId = couponIdFor(code, def);
  return (
    promos.find(
      (p) =>
        couponOf(p)?.id === couponId &&
        Boolean(p.restrictions?.first_time_transaction) === def.firstTimeOnly,
    ) ?? null
  );
}

export async function resolveOffer(raw: unknown): Promise<ResolvedOffer | null> {
  const code = normalizeOfferCode(raw);
  const def = code ? enabledOffer(code) : null;
  if (!code || !def) return null;

  const hit = cache.get(code);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  try {
    const promo = matchingPromo(await stripeClient.listActivePromotionCodes(code), code, def);
    const coupon = promo ? couponOf(promo) : null;
    const value: ResolvedOffer | null =
      promo && coupon && coupon.valid
        ? {
            code,
            promotionCodeId: promo.id,
            percentOff: coupon.percent_off ?? null,
            amountOff: coupon.amount_off ?? null,
            currency: coupon.currency ?? null,
            duration: coupon.duration,
            months: coupon.duration === 'repeating' ? coupon.duration_in_months ?? null : null,
            firstTimeOnly: def.firstTimeOnly,
          }
        : null;
    if (!value) logger.warn(`[offers] ${code} has no active Promotion Code matching its terms in Stripe`);
    cache.set(code, { at: Date.now(), value });
    return value;
  } catch (err) {
    // Not cached: a Stripe hiccup should not switch the offer off for 10 minutes.
    logger.warn(`[offers] could not read Promotion Code ${code}: ${(err as Error).message}`);
    return null;
  }
}

/** Public, display-only view of an offer (GET /subscription/offer). */
export function publicOffer(offer: ResolvedOffer | null) {
  if (!offer) return { valid: false };
  return {
    valid: true,
    code: offer.code,
    percent_off: offer.percentOff,
    amount_off: offer.amountOff,
    currency: offer.currency,
    duration: offer.duration,
    months: offer.months,
    first_time_only: offer.firstTimeOnly,
    applies_to: 'month' as const,
  };
}

/** Make Stripe match one offer. Returns what was done, for the log. */
async function ensureOffer(code: string, def: OfferDefinition): Promise<string> {
  const promos = await stripeClient.listActivePromotionCodes(code);

  if (!def.enabled) {
    for (const p of promos) await stripeClient.deactivatePromotionCode(p.id);
    return promos.length ? `disabled, deactivated ${promos.length} promotion code(s)` : 'disabled';
  }

  const couponId = couponIdFor(code, def);
  let coupon = await stripeClient.getCoupon(couponId);
  let createdCoupon = false;
  if (!coupon) {
    coupon = await stripeClient.createCoupon({
      id: couponId,
      name: `${code}: ${def.percentOff}% off for ${def.months} months`.slice(0, 40),
      percent_off: def.percentOff,
      duration: 'repeating',
      duration_in_months: def.months,
      metadata: { source: 'bid-bison-offers', offer_code: code },
    });
    createdCoupon = true;
  }
  if (!coupon.valid) {
    // A coupon cannot be made valid again (deleted, expired or used up in Stripe).
    throw new Error(`coupon ${couponId} exists but is no longer valid; change the offer's terms to create a new one`);
  }

  const keep = matchingPromo(promos, code, def);
  // A code must be unique among ACTIVE promotion codes, so stale ones go first.
  const stale = promos.filter((p) => p.id !== keep?.id);
  for (const p of stale) await stripeClient.deactivatePromotionCode(p.id);

  if (keep) {
    return `${createdCoupon ? 'created coupon, ' : ''}up to date (${keep.id})` +
      (stale.length ? `, deactivated ${stale.length} stale promotion code(s)` : '');
  }

  const promo = await stripeClient.createPromotionCode({
    promotion: { type: 'coupon', coupon: couponId },
    code,
    restrictions: { first_time_transaction: def.firstTimeOnly },
    metadata: { source: 'bid-bison-offers' },
  });
  return `${createdCoupon ? 'created coupon ' + couponId + ', ' : ''}created promotion code ${promo.id}` +
    (stale.length ? `, deactivated ${stale.length} stale promotion code(s)` : '');
}

/**
 * Startup sync (server.ts): make Stripe hold exactly the offers defined in `OFFERS`.
 * Idempotent; creates only what is missing, never deletes. One failing offer is logged
 * and does not stop the others. No-op without STRIPE_SECRET_KEY.
 */
export async function ensureOffers(): Promise<void> {
  if (!process.env['STRIPE_SECRET_KEY']) return;
  for (const [code, def] of Object.entries(OFFERS)) {
    try {
      const done = await ensureOffer(code, def);
      logger.info(`[offers] ${code}: ${done}`);
    } catch (err) {
      logger.error(`[offers] ${code}: Stripe sync failed: ${(err as Error).message}`);
    }
  }
  cache.clear();
}
