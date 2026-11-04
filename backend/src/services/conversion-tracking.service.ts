/**
 * Reports BidBison's business conversions to the ad platforms, server-side.
 *
 *   E1 signup        → Meta CompleteRegistration  (completeSignup)
 *   E2 Amazon linked → Meta StartTrial            (notifyAccountConnected, first connect)
 *   E3 card added    → Meta Subscribe + value     (Stripe checkout.session.completed)
 *   E3b first charge → Meta Purchase + real amount (Stripe invoice.payment_succeeded)
 *
 * The browser fires the same events (client/src/core/tracking) with the same event id;
 * Meta keeps one of each pair. Google Ads gets its conversions from the browser gtag.
 *
 * Event ids are deterministic (`signup_<userId>`, `connect_<userId>`, `sub_<sessionId>`)
 * so both sides can compute them without a round trip.
 *
 * Every event is latched on a users.tracked_*_at column and reported at most once per
 * user. Only self-serve sellers / organizations are reported: admins, agencies and
 * agency-managed clients (parent != 0) are not ad-driven signups.
 *
 * All methods are fire-and-forget safe: they log and resolve, never reject.
 */

import type Stripe from 'stripe';
import { userRepository } from '../repositories/user.repository.js';
import { isMetaCapiEnabled, sendMetaEvent } from '../lib/meta-capi.js';
import type { MetaEventName } from '../lib/meta-capi.js';
import { resolvePlanKeyByPriceId } from '../lib/stripe-plans.js';
import { USER_TYPE } from '../constants/user-types.js';
import { logger } from '../utils/logger.js';
import type { User } from '../models/user.model.js';

type TrackedFlag = 'tracked_signup_at' | 'tracked_trial_at' | 'tracked_card_at' | 'tracked_paid_at';

export interface SubscriptionValue {
  value: number;
  currency: string;
  plan_key: string | null;
}

export const signupEventId = (userId: number | string): string => `signup_${userId}`;
export const connectEventId = (userId: number | string): string => `connect_${userId}`;
export const cardEventId = (checkoutSessionId: string): string => `sub_${checkoutSessionId}`;

/** Self-serve accounts only — the ones an ad can have brought in. */
export function isTrackableUser(user: Pick<User, 'user_type' | 'parent'>): boolean {
  const selfServe = user.user_type === USER_TYPE.ROLE_SELLER || user.user_type === USER_TYPE.ROLE_ORGANIZATION;
  return selfServe && !user.parent;
}

/** The plan price a subscription bills at, in major units. Null for a synthetic one. */
export function subscriptionValue(sub: Stripe.Subscription | null | undefined): SubscriptionValue | null {
  const price = sub?.items?.data?.[0]?.price;
  if (!price || price.unit_amount == null) return null;
  return {
    value: price.unit_amount / 100,
    currency: (price.currency ?? 'usd').toUpperCase(),
    plan_key: resolvePlanKeyByPriceId(price.id),
  };
}

async function report(
  userId: number | string,
  flag: TrackedFlag,
  name: MetaEventName,
  eventId: string,
  customData?: Record<string, unknown>,
): Promise<void> {
  try {
    // Without a token there is nothing to send, and claiming the latch anyway would
    // mark the event reported when it never was.
    if (!isMetaCapiEnabled()) return;

    const user = await userRepository.findById(userId);
    if (!user || !isTrackableUser(user)) return;
    if (!(await userRepository.claimTrackedFlag(user.id, flag))) return;

    await sendMetaEvent({
      name,
      eventId,
      customData,
      user: {
        id: user.id,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        contact_no: user.contact_no,
        country: user.country_code,
        fbp: user.fbp,
        fbc: user.fbc,
        // Webhook-fired events have no request of their own; the signup request's
        // IP and browser are the best match Meta can get.
        ip: user.signup_ip,
        user_agent: user.signup_user_agent,
      },
    });
  } catch (err) {
    logger.warn(`conversion-tracking: ${name} userId=${userId} failed: ${String(err)}`);
  }
}

export const conversionTrackingService = {
  trackSignup(userId: number | string): Promise<void> {
    return report(userId, 'tracked_signup_at', 'CompleteRegistration', signupEventId(userId));
  },

  trackAmazonConnected(userId: number | string): Promise<void> {
    return report(userId, 'tracked_trial_at', 'StartTrial', connectEventId(userId));
  },

  /**
   * A card is on file for a plan: a subscription checkout, or a trial user adding a
   * card through the setup-mode checkout. Valued at the plan price, because with a
   * trial nothing is charged yet and a $0 conversion teaches the ad platforms nothing.
   */
  trackCardAdded(userId: number | string, checkoutSessionId: string, value: SubscriptionValue | null): Promise<void> {
    return report(userId, 'tracked_card_at', 'Subscribe', cardEventId(checkoutSessionId),
      value ? { value: value.value, currency: value.currency, predicted_ltv: value.value * 12, content_name: value.plan_key ?? undefined } : undefined);
  },

  /**
   * The first invoice that actually took money. `priorPaidInvoices` is how many paid
   * invoices the customer had before this one: an account that has paid before is
   * latched without sending, so the rollout does not report years-old customers as new.
   */
  async trackFirstCharge(userId: number | string, invoice: Stripe.Invoice, priorPaidInvoices: number): Promise<void> {
    if (!invoice.amount_paid || invoice.amount_paid <= 0) return;
    if (priorPaidInvoices > 0) {
      await userRepository.claimTrackedFlag(userId, 'tracked_paid_at').catch(() => false);
      return;
    }
    return report(userId, 'tracked_paid_at', 'Purchase', `paid_${invoice.id}`, {
      value: invoice.amount_paid / 100,
      currency: (invoice.currency ?? 'usd').toUpperCase(),
    });
  },
};
