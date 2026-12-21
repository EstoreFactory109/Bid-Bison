import { stripeClient } from '../lib/stripe.client.js';
import { resolveOffer } from '../lib/stripe-offers.js';
import {
  getEnvPlanByPriceId,
  getEnvPlanByKey,
  getEnvPlans,
  isEnvPlanPrice,
  getFormattedPlans,
  ensureDbPlans,
  ensureDbPlansForDisplay,
  resolvePlanKeyByPriceId,
  effectiveTrialDays,
  NO_CARD_TRIAL_DAYS,
  DEFAULT_TRIAL_PLAN_KEY,
  MANAGED_PLAN_KEY,
} from '../lib/stripe-plans.js';
import { subscriptionRepository } from '../repositories/subscription.repository.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import {
  matchPlanName,
  getPlanModules,
  getPlanFeatures,
  getPlanLimits,
  PLAN_DISPLAY_NAME,
} from '../utils/plan-access.util.js';
import { userSettingRepository } from '../repositories/user-setting.repository.js';
import { buildUsageSummary, dailyWindow, nowUnix } from '../utils/usage-metering.util.js';
import { isPausedNow } from '../utils/subscription-pause.util.js';
import { emailSequenceQueue } from '../queues/email-sequence.queue.js';
import { toPublic } from './auth.service.js';
import {
  sendSubscriptionCancelledNotification,
  sendSubscriptionPausedNotification,
  sendAccountAtRiskNotification,
  sendCardConnectedNotification,
  type AccountRiskKind,
} from './mail.service.js';
import { getTenantConnectionState } from '../lib/tenant-connection.js';
import { eventSeederService } from './event-seeder.service.js';
import { logger } from '../utils/logger.js';
import { USER_TYPE } from '../constants/user-types.js';
import { lifecycleActivationService } from './lifecycle-activation.service.js';
import { lifecycleCancelService } from './lifecycle-cancel.service.js';
import { conversionTrackingService, isTrackableUser, subscriptionValue } from './conversion-tracking.service.js';
import { paymentStatusService } from './payment-status.service.js';
import { userRepository } from '../repositories/user.repository.js';
import type Stripe from 'stripe';
import type { User } from '../models/user.model.js';
import type {
  PlanName,
  SubscriptionStatus,
  BillingInterval,
  CheckoutSessionResult,
  BillingPortalResult,
  SubscriptionStatusResult,
  UsageSummaryResult,
  PlanCapabilitiesResult,
  FormattedPlan,
  SubscriptionPlan,
  SubscriptionDetailsResult,
  ChangePlanRequest,
  UserSubscriptionRecord,
  PauseState,
  PauseIneligibleReason,
} from '../types/advertising.types.js';
import type { RawUsageRow } from '../utils/usage-metering.util.js';

/**
 * Statuses that grant product access. Mirrored by the client-side gate in
 * `client/src/modules/pages/index.tsx` — keep the two in sync.
 */
export const ACTIVE_SUBSCRIPTION_STATUSES = new Set(['trialing', 'active', 'canceling']);

export function isSubscriptionActive(status: string | null | undefined): boolean {
  return ACTIVE_SUBSCRIPTION_STATUSES.has(String(status ?? '').toLowerCase());
}

/**
 * Statuses for a subscription that still *exists* at Stripe, whether or not it
 * currently grants access.
 *
 * Broader than ACTIVE_SUBSCRIPTION_STATUSES on purpose: `paused` and `past_due`
 * lock the account but must still surface as the user's current plan, so the
 * billing page offers "add a payment method" (which resumes it) instead of a
 * fresh Checkout — see the double-subscription guard in createCheckoutSession.
 */
const LIVE_SUBSCRIPTION_STATUSES = new Set<string>([
  'active',
  'trialing',
  'past_due',
  'paused',
]);

/**
 * Resolve the tier for a stored plan row.
 *
 * Order matters:
 *  1. The Stripe price ID is authoritative (registry, then legacy list).
 *  2. Failing that, the display name — catches a row whose price left the
 *     registry but which is still named after a current tier.
 *  3. Failing *that*, the top tier — not the entry tier.
 *
 * Step 3 is the important one. An unrecognized price on a stored subscription
 * means a paying customer on a retired package (the old Pro / Management plans)
 * whose price ID nobody put in STRIPE_LEGACY_PRICE_IDS. Defaulting such an
 * account to `starter` would retroactively cap it at one marketplace and block
 * further connections — silently degrading a customer who is paying more, on the
 * strength of a missing env var. Over-provisioning a grandfathered account is
 * the safe direction to fail.
 */
function planKeyFor(plan: { stripe_price_id?: string | null; name?: string | null } | null): PlanName {
  const byPrice = resolvePlanKeyByPriceId(plan?.stripe_price_id);
  if (byPrice) return byPrice;

  const byName = matchPlanName(plan?.name);
  if (byName) return byName;

  if (plan?.stripe_price_id) {
    logger.warn(
      `plan-resolution: unrecognized price ${plan.stripe_price_id} ("${plan.name ?? ''}"), ` +
        'treating as grandfathered (unlimited). Add it to STRIPE_LEGACY_PRICE_IDS.',
    );
  }
  return 'unlimited';
}

// ── Customer-requested pause ──────────────────────────────────────────────────

export const PAUSE_DURATIONS_DAYS = [30, 60, 90] as const;
export const MAX_PAUSES_PER_WINDOW = 3;
export const PAUSE_WINDOW_SECONDS = 365 * 86400;

/**
 * Whether this subscription may be paused right now. Only a paying, monthly,
 * Stripe-billed subscription qualifies: a yearly price's renewal rarely falls
 * inside the window, so pausing it would save the customer nothing.
 */
export function getPauseEligibility(input: {
  sub: Pick<UserSubscriptionRecord, 'status' | 'billing_interval' | 'cancel_at_period_end' | 'stripe_subscription_id'> | null;
  pausesInWindow: number;
  pausedUntil: number | null;
  now: number;
}): PauseState {
  const remaining = Math.max(0, MAX_PAUSES_PER_WINDOW - input.pausesInWindow);
  const paused = isPausedNow(input.pausedUntil, input.now);
  const result = (reason: PauseIneligibleReason | null): PauseState => ({
    paused_until: paused ? Number(input.pausedUntil) : null,
    can_pause: reason === null,
    pauses_remaining: remaining,
    reason,
  });

  const { sub } = input;
  if (!sub) return result('no_subscription');
  if (!sub.stripe_subscription_id?.startsWith('sub_')) return result('managed');
  if (paused) return result('already_paused');
  if (sub.status !== 'active' || sub.cancel_at_period_end) return result('not_paid');
  if (sub.billing_interval !== 'month') return result('not_monthly');
  if (remaining === 0) return result('limit_reached');
  return result(null);
}

async function loadPauseState(
  userId: string,
  sub: UserSubscriptionRecord | null,
  now = nowUnix(),
): Promise<PauseState> {
  const [userRow, pausesInWindow] = await Promise.all([
    subscriptionRepository.getUserRow(userId).catch(() => null),
    subscriptionRepository.countPausesSince(userId, now - PAUSE_WINDOW_SECONDS).catch(() => 0),
  ]);
  const pausedUntil = (userRow?.['subscription_paused_until'] as number | null | undefined) ?? null;
  return getPauseEligibility({ sub, pausesInWindow, pausedUntil, now });
}

// Compute the end of a billing period from anchor timestamp + interval
export function computeNextPeriod(anchor: number, interval: BillingInterval): number {
  const d = new Date(anchor * 1000);
  if (interval === 'year') {
    d.setFullYear(d.getFullYear() + 1);
  } else {
    d.setMonth(d.getMonth() + 1);
  }
  return Math.floor(d.getTime() / 1000);
}

/**
 * Map a Stripe subscription to the `users.stripe_status` value:
 *  - trialing                            → 'trialing'
 *  - active (paid)                       → 'active'
 *  - cancellation scheduled (period end) → 'canceling'
 *  - ended / immediately cancelled       → 'canceled'
 *  - payment problems                    → 'past_due'
 */
export function mapUserStripeStatus(stripeSub: Pick<Stripe.Subscription, 'status' | 'cancel_at_period_end'>): string {
  if (stripeSub.cancel_at_period_end && (stripeSub.status === 'active' || stripeSub.status === 'trialing')) {
    return 'canceling';
  }
  switch (stripeSub.status) {
    case 'active':
      return 'active';
    case 'trialing':
      return 'trialing';
    case 'canceled':
    case 'incomplete_expired':
      return 'canceled';
    case 'past_due':
    case 'unpaid':
      return 'past_due';
    default:
      return stripeSub.status;
  }
}

/** Sanitized main-DB user row for `user_data` responses (same shape as login). */
async function getPublicUserData(userId: string | number): Promise<Record<string, unknown> | null> {
  const row = await subscriptionRepository.getUserRow(userId);
  if (!row) return null;
  return toPublic(row as unknown as User) as unknown as Record<string, unknown>;
}

// ── Plans ─────────────────────────────────────────────────────────────────────

async function getPlans(): Promise<FormattedPlan[]> {
  // Mirror the four env-defined packages into the DB (idempotent), then serve
  // them with live Stripe pricing. The card-collection setting is read alongside
  // rather than after — the three used to run one after another.
  const [plans, collectCard] = await Promise.all([
    ensureDbPlansForDisplay().then(() => getFormattedPlans()),
    // Overlay the trial length the user would actually get. The registry carries
    // the card-collected length; with the toggle OFF the no-card length applies
    // instead, and every surface that quotes "N-day free trial" reads this field.
    appSettingsRepository.getStripeCollectCard(),
  ]);
  if (collectCard) return plans;

  // New objects — `plans` may be the module-level cache in stripe-plans.ts.
  return plans.map((plan) => ({
    ...plan,
    trial_period_days: NO_CARD_TRIAL_DAYS,
    has_trial: true,
  }));
}

// ── Checkout ──────────────────────────────────────────────────────────────────

async function createCheckoutSession(
  userId: string,
  email: string,
  name: string,
  priceId: string,
  successUrl: string,
  cancelUrl: string,
  /** Offer code from a marketing link (`?offer=BISON50`); monthly prices only. */
  offerCode?: string | null,
): Promise<CheckoutSessionResult> {
  // Only the four env-defined packages are purchasable
  const envPlan = getEnvPlanByPriceId(priceId);
  if (!envPlan) {
    throw Object.assign(new Error('Invalid plan selected'), { statusCode: 400 });
  }

  // Keep the DB plan mirror fresh so webhook FK lookups resolve
  await ensureDbPlans();

  // Guard against double subscriptions.
  //
  // `paused` and `past_due` matter as much as active/trialing here: Stripe pauses
  // a subscription when its trial ends with no card on file, and a plain Checkout
  // would happily issue a *second* subscription with a fresh 14-day trial while
  // leaving the paused one behind — a free-trial refresh the user could repeat
  // indefinitely, accruing duplicate Stripe subscriptions. Those states are
  // resolved by attaching a payment method (payment-method-session), which
  // resumes the existing subscription, or by change-plan.
  const userRow = await subscriptionRepository.getUserRow(userId);
  const dbName = (userRow?.['db_name'] as string | null) ?? null;
  if (dbName) {
    const { record, readFailed } = await subscriptionRepository.readSubscription(dbName, userId);
    // When the tenant row cannot be read, fall back to the users-table mirror rather
    // than reading the error as "no subscription" and opening a second paid one.
    const mirrored = readFailed ? ((userRow?.['stripe_status'] as string | null) ?? null) : null;
    const existing = record ?? (mirrored
      ? { status: mirrored === 'canceling' ? 'active' : mirrored } as { status: string }
      : null);
    if (existing && (existing.status === 'active' || existing.status === 'trialing')) {
      throw Object.assign(
        new Error('You already have an active subscription. Use change plan instead.'),
        { statusCode: 400 },
      );
    }
    if (existing && (existing.status === 'paused' || existing.status === 'past_due')) {
      throw Object.assign(
        new Error('Add a payment method to restore your existing subscription.'),
        { statusCode: 400, code: 'PAYMENT_METHOD_REQUIRED' },
      );
    }
  }

  // Ensure Stripe customer exists
  let stripeCustomerId: string;
  const stripeInfo = await subscriptionRepository.getUserStripeInfo(userId);

  if (stripeInfo?.stripe_id) {
    stripeCustomerId = stripeInfo.stripe_id;
  } else {
    const customer = await stripeClient.createCustomer(email, name);
    stripeCustomerId = customer.id;
    await subscriptionRepository.updateUserStripeInfo(userId, stripeCustomerId, 'incomplete');
  }

  // Admin-controlled global toggle (master DB), which sets both the trial length
  // and whether a card is captured:
  //   ON  — 14-day trial, card collected, Stripe auto-charges at trial end.
  //   OFF — 90-day trial, no card; Stripe pauses the subscription at trial end,
  //         which locks the account until a card is added.
  const collectCard = await appSettingsRepository.getStripeCollectCard();

  // A link offer (lib/stripe-offers.ts) discounts MONTHLY prices only. A yearly
  // price, or a code that is unknown or expired, is full price: never an error, so a
  // stale link cannot block the purchase.
  let promotionCodeId: string | undefined;
  if (offerCode) {
    const offer = envPlan.interval === 'month' ? await resolveOffer(offerCode) : null;
    promotionCodeId = offer?.promotionCodeId;
    logger.info(
      `[checkout] user=${userId} offer=${String(offerCode).slice(0, 32)} interval=${envPlan.interval} ` +
        `applied=${promotionCodeId ? 'yes' : 'no'}`,
    );
  }

  const sessionParams = {
    customerId: stripeCustomerId,
    priceId,
    successUrl,
    cancelUrl,
    trialPeriodDays: effectiveTrialDays(collectCard, envPlan.trialPeriodDays),
    collectCard,
  };
  let session;
  try {
    session = await stripeClient.createCheckoutSession({ ...sessionParams, promotionCodeId });
  } catch (err) {
    // Stripe refuses the code here when the customer does not qualify (the offer is
    // for first-time customers only). Full price instead: an offer never blocks a purchase.
    if (!promotionCodeId || (err as { type?: string }).type !== 'StripeInvalidRequestError') throw err;
    logger.warn(
      `[checkout] user=${userId} offer=${String(offerCode).slice(0, 32)} refused by Stripe, ` +
        `continuing at full price: ${(err as Error).message}`,
    );
    session = await stripeClient.createCheckoutSession(sessionParams);
  }

  return { url: session.url ?? '', session_id: session.id };
}

// ── No-card mode: auto-start a trial at signup ────────────────────────────────

/**
 * When the admin "collect card at checkout" toggle is OFF, start the 90-day
 * no-card trial for a freshly signed-up user so they land in the app already
 * trialing — no Checkout, no card. The trial runs on the entry-level tier; the
 * user picks a package during onboarding (or later, from the billing page).
 *
 * Because no payment method is on file, Stripe cannot charge when the trial
 * ends — it pauses the subscription instead, which is what trips the
 * SUBSCRIPTION_REQUIRED lockout.
 *
 * No-op (and never throws to the caller's flow) when:
 *   - the toggle is ON (normal paid flow — user subscribes via Checkout),
 *   - no plan is configured,
 *   - the user already has a live (active/trialing) subscription.
 *
 * Returns true if a trial was started, false otherwise.
 */
async function startTrialIfNoCardMode(
  userId: string,
  dbName: string,
  email: string,
  name: string,
): Promise<boolean> {
  const collectCard = await appSettingsRepository.getStripeCollectCard();
  if (collectCard) return false; // normal flow, nothing to auto-provision

  const plan = getEnvPlanByKey(DEFAULT_TRIAL_PLAN_KEY);
  if (!plan) {
    logger.warn(`no-card-trial: ${DEFAULT_TRIAL_PLAN_KEY} plan not configured, skipping auto-trial`);
    return false;
  }

  // Keep the DB plan mirror fresh so the webhook/sync FK lookups resolve
  await ensureDbPlans();

  // Don't double-subscribe
  const existing = await subscriptionRepository.getSubscription(dbName, userId);
  if (existing && (existing.status === 'active' || existing.status === 'trialing')) {
    return false;
  }

  // Ensure a Stripe customer exists
  let stripeCustomerId: string;
  const stripeInfo = await subscriptionRepository.getUserStripeInfo(userId);
  if (stripeInfo?.stripe_id) {
    stripeCustomerId = stripeInfo.stripe_id;
  } else {
    const customer = await stripeClient.createCustomer(email, name);
    stripeCustomerId = customer.id;
    await subscriptionRepository.updateUserStripeInfo(userId, stripeCustomerId, 'incomplete');
  }

  // This path only runs with the toggle OFF, so the no-card length applies.
  const stripeSub = await stripeClient.createTrialSubscription(
    stripeCustomerId,
    plan.priceId,
    NO_CARD_TRIAL_DAYS,
  );

  await syncSubscriptionFromStripe({ userId, dbName }, stripeSub);
  logger.info(`no-card-trial: started ${NO_CARD_TRIAL_DAYS}-day trial userId=${userId} plan=${plan.key}`);
  return true;
}

// ── Managed plan (agency-created clients — no Stripe) ─────────────────────────

/**
 * Provision an internal top-tier subscription for an agency-created client.
 *
 * Agency billing is handled externally, so clients never go through Stripe
 * Checkout. This writes a self-managed `user_subscriptions` row directly into
 * the client's tenant DB (so `getPlanCapabilities` returns the unlimited tier —
 * agency clients must never hit the marketplace cap) and marks the master
 * `users.stripe_status` = 'active' so both access gates pass.
 *
 * Idempotent and non-fatal: if no plan is configured or the tenant DB is
 * missing, the account is still marked active and the caller's flow is never
 * blocked.
 */
async function provisionManagedProPlan(
  userId: string,
  opts: { source?: 'agency' | 'admin'; force?: boolean } = {},
): Promise<void> {
  // Always mark active so the client can use the app immediately.
  await subscriptionRepository.updateUserStripeStatus(userId, 'active');

  const userRow = await subscriptionRepository.getUserRow(userId);
  const dbName = (userRow?.['db_name'] as string | null) ?? null;
  if (!dbName) {
    logger.warn(`managed-plan: no db_name for userId=${userId}, marked active only`);
    return;
  }

  await ensureDbPlans();
  const plan = getEnvPlanByKey(MANAGED_PLAN_KEY);
  if (!plan) {
    logger.warn(`managed-plan: ${MANAGED_PLAN_KEY} plan not configured, marked active only`);
    return;
  }
  const dbPlan = await subscriptionRepository.getPlanByStripePrice(plan.priceId);
  if (!dbPlan) {
    logger.warn(`managed-plan: no subscription_plans row for ${plan.priceId}, marked active only`);
    return;
  }
  const planId = dbPlan.id;

  // Don't double-provision an already-live subscription. `force` is the admin grant,
  // which has just cancelled the Stripe subscription itself and must replace it.
  const existing = await subscriptionRepository.getSubscription(dbName, userId);
  if (!opts.force && existing && (existing.status === 'active' || existing.status === 'trialing')) {
    return;
  }

  const now = nowUnix();
  const periodEnd = computeNextPeriod(now, 'year');
  await subscriptionRepository.upsertSubscription(dbName, {
    user_id: userId,
    plan_id: planId,
    // Synthetic (non-Stripe) identifiers — unique per user for the ON DUPLICATE KEY.
    stripe_subscription_id: `managed_pro_${userId}`,
    stripe_customer_id: `managed_${userId}`,
    status: 'active',
    current_period_start: now,
    current_period_end: periodEnd,
    trial_start: null,
    trial_end: null,
    cancel_at_period_end: false,
    billing_interval: 'year',
    amount: '0',
    currency: 'usd',
    metadata: JSON.stringify({ managed: true, source: opts.source ?? 'agency' }),
  });
  // A re-grant updates the row left from an earlier one; make it the current row again.
  if (opts.force) {
    await subscriptionRepository.setSubscriptionRowStatus(dbName, `managed_pro_${userId}`, 'active', true);
  }

  // Seed usage rows for the tier's limits so metering works from day one.
  const limits = getPlanLimits(plan.key);
  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  if (sub) {
    for (const [feature, limit] of Object.entries(limits)) {
      await subscriptionRepository.upsertUsage(dbName, {
        user_id: userId,
        subscription_id: sub.id,
        feature: feature as never,
        usage_count: 0,
        limit: limit as number,
        period_start: now,
        period_end: periodEnd,
      });
    }
  }

  logger.info(`managed-plan: provisioned internal plan for userId=${userId} plan=${plan.key}`);
}

// ── Admin-granted ESF Pro plan ─────────────────────────────────────────────────

/** Thrown for a request the admin can fix (wrong account type); mapped to 400. */
export class ManagedPlanError extends Error {}

/**
 * Admin: put a self-serve seller on the ESF-managed Pro plan — for a customer who pays
 * eStore Factory directly rather than through Stripe.
 *
 * Order matters:
 *  1. Latch users.managed_plan_at FIRST, so the webhooks the cancellation below fires
 *     (subscription.deleted, …) are ignored instead of marking the account cancelled
 *     and telling the team the customer churned.
 *  2. Cancel every live Stripe subscription now, so the card is never charged on top of
 *     what was paid to ESF. If Stripe refuses, the latch is rolled back and nothing has
 *     changed — never leave an account "Pro" while Stripe can still bill it.
 *  3. Provision the same synthetic unlimited plan agency clients get.
 */
async function grantManagedPlan(userId: string): Promise<void> {
  const user = await subscriptionRepository.getUserRow(userId);
  if (!user || user['deleted_at']) throw new ManagedPlanError('User not found.');
  const userType = Number(user['user_type']);
  if (userType !== USER_TYPE.ROLE_SELLER && userType !== USER_TYPE.ROLE_ORGANIZATION) {
    throw new ManagedPlanError('Only seller and organization accounts can be put on the Pro plan.');
  }
  if (Number(user['parent'] ?? 0) !== 0) {
    throw new ManagedPlanError('This account is managed by an agency and already has the Pro plan.');
  }
  if (user['managed_plan_at'] != null) return;
  // A customer already paying through the app is cancelled first (adminCancelSubscription).
  // A trial has paid nothing yet, so it converts directly: its Stripe trial is cancelled below.
  if (PAYING_STATUSES.has(String(user['stripe_status'] ?? '').toLowerCase())) {
    throw new ManagedPlanError('This customer already has a live plan. Cancel their subscription first, then convert.');
  }

  await subscriptionRepository.setManagedPlanAt(userId, nowUnix());

  const customerId = (user['stripe_id'] as string | null) ?? null;
  const dbName = (user['db_name'] as string | null) ?? null;
  const cancelled: string[] = [];
  try {
    if (customerId) {
      for (const sub of await stripeClient.listSubscriptions(customerId)) {
        if (!LIVE_SUBSCRIPTION_STATUSES.has(sub.status)) continue;
        await stripeClient.cancelSubscription(sub.id, false);
        cancelled.push(sub.id);
      }
    }
  } catch (err) {
    await subscriptionRepository.setManagedPlanAt(userId, null);
    logger.error(
      `managed-plan: Stripe cancellation failed for userId=${userId}, grant rolled back` +
        (cancelled.length ? ` (already cancelled: ${cancelled.join(', ')})` : '') +
        `: ${String(err)}`,
    );
    throw new Error('Could not cancel the Stripe subscription, so the Pro plan was not applied. Try again.');
  }

  // The deleted webhooks are now ignored, so mirror the cancellation locally.
  if (dbName) {
    for (const id of cancelled) {
      await subscriptionRepository.setSubscriptionRowStatus(dbName, id, 'canceled');
    }
  }
  await provisionManagedProPlan(userId, { source: 'admin', force: true });
  await subscriptionRepository.setUserPausedUntil(userId, null);
  void eventSeederService.reconcileFetchState(userId).catch((err: unknown) => {
    logger.warn(`managed-plan: reconcileFetchState failed userId=${userId}: ${err instanceof Error ? err.message : String(err)}`);
  });

  logger.info(
    `managed-plan: admin granted ESF Pro plan userId=${userId}` +
      (cancelled.length ? `, cancelled Stripe ${cancelled.join(', ')}` : ''),
  );
}

/** Statuses on which the admin list offers "Cancel subscription" (and refuses Convert). */
const ADMIN_CANCELLABLE_STATUSES = new Set(['active', 'trialing', 'past_due', 'canceling']);

/** Paying through the app: Convert is refused until the subscription is cancelled. */
const PAYING_STATUSES = new Set(['active', 'past_due', 'canceling']);

/**
 * Admin: cancel a customer's plan from Manage Users.
 *
 * Stripe-billed plans go through the same cancelSubscription the customer's own
 * cancel button uses — so it is recorded, the team is notified and the cancel emails
 * start exactly as for a self-service cancel — tagged as done by an admin.
 * `period_end` keeps access until the paid period ends; `now` ends it immediately.
 *
 * An ESF Pro plan has no billing period, so it can only end now (revokeManagedPlan).
 */
async function adminCancelSubscription(userId: string, when: 'period_end' | 'now'): Promise<void> {
  const user = await subscriptionRepository.getUserRow(userId);
  if (!user || user['deleted_at']) throw new ManagedPlanError('User not found.');

  if (user['managed_plan_at'] != null) {
    if (when !== 'now') throw new ManagedPlanError('The ESF Pro plan has no billing period, it can only be ended now.');
    await revokeManagedPlan(userId);
    return;
  }

  const status = String(user['stripe_status'] ?? '').toLowerCase();
  if (!ADMIN_CANCELLABLE_STATUSES.has(status)) {
    throw new ManagedPlanError('This account has no live subscription to cancel.');
  }
  if (status === 'canceling' && when === 'period_end') {
    throw new ManagedPlanError('This subscription is already set to end at the end of its billing period.');
  }
  const dbName = (user['db_name'] as string | null) ?? null;
  if (!dbName) throw new ManagedPlanError('This account has no subscription record.');

  await cancelSubscription(userId, dbName, when === 'period_end', 'Cancelled by admin');
  logger.info(`admin-cancel: userId=${userId} when=${when} (was ${status})`);
}

/**
 * Admin: take an account off the ESF-managed Pro plan. It goes back to Stripe billing
 * with no subscription (its Stripe one was cancelled at grant time), so it is locked
 * on "Choose a plan" until the customer subscribes again.
 */
async function revokeManagedPlan(userId: string): Promise<void> {
  const user = await subscriptionRepository.getUserRow(userId);
  if (!user || user['deleted_at']) throw new ManagedPlanError('User not found.');
  if (user['managed_plan_at'] == null) return;

  const dbName = (user['db_name'] as string | null) ?? null;
  if (dbName) {
    await subscriptionRepository.setSubscriptionRowStatus(dbName, `managed_pro_${userId}`, 'canceled');
  }
  // The latch goes first: a status write on an account that still has it is refused (updateUserStripeStatus).
  await subscriptionRepository.setManagedPlanAt(userId, null);
  await subscriptionRepository.updateUserStripeStatus(userId, 'canceled', null);
  void eventSeederService.reconcileFetchState(userId).catch((err: unknown) => {
    logger.warn(`managed-plan: reconcileFetchState failed userId=${userId}: ${err instanceof Error ? err.message : String(err)}`);
  });

  logger.info(`managed-plan: admin removed ESF Pro plan userId=${userId}`);
}

// ── Add a payment method to an existing subscription ──────────────────────────

/**
 * Start a `setup`-mode Checkout Session so the user can attach a card to a
 * subscription they already have.
 *
 * This is the path out of no-card mode: `createCheckoutSession` refuses when a
 * live subscription exists, which is exactly the state a no-card trialist (or a
 * paused, trial-expired account) is in.
 */
async function createPaymentMethodSession(
  userId: string,
  email: string,
  name: string,
  successUrl: string,
  cancelUrl: string,
): Promise<CheckoutSessionResult> {
  let stripeCustomerId: string;
  const stripeInfo = await subscriptionRepository.getUserStripeInfo(userId);
  if (stripeInfo?.stripe_id) {
    stripeCustomerId = stripeInfo.stripe_id;
  } else {
    const customer = await stripeClient.createCustomer(email, name);
    stripeCustomerId = customer.id;
    await subscriptionRepository.updateUserStripeInfo(userId, stripeCustomerId, 'incomplete');
  }

  const session = await stripeClient.createSetupCheckoutSession({
    customerId: stripeCustomerId,
    successUrl,
    cancelUrl,
  });
  return { url: session.url ?? '', session_id: session.id };
}

/**
 * Finish a `setup`-mode Checkout: make the new card the default for the
 * customer and their subscription, and resume the subscription if Stripe had
 * paused it for want of a payment method.
 */
async function attachPaymentMethodFromSetup(
  ctx: { userId: string; dbName: string },
  customerId: string,
  session: Stripe.Checkout.Session,
): Promise<Stripe.Subscription | null> {
  const setupIntentId =
    typeof session.setup_intent === 'string' ? session.setup_intent : session.setup_intent?.id;
  if (!setupIntentId) {
    logger.warn(`setup-checkout: no setup_intent on session ${session.id}`);
    return null;
  }

  const setupIntent = await stripeClient.getSetupIntent(setupIntentId);
  const paymentMethodId =
    typeof setupIntent.payment_method === 'string'
      ? setupIntent.payment_method
      : setupIntent.payment_method?.id;
  if (!paymentMethodId) {
    logger.warn(`setup-checkout: no payment_method on setup_intent ${setupIntentId}`);
    return null;
  }

  const sub = await subscriptionRepository.getSubscription(ctx.dbName, ctx.userId);
  const subscriptionId = sub?.stripe_subscription_id;
  // Synthetic agency-managed subscriptions don't exist in Stripe.
  const isStripeSub = !!subscriptionId && subscriptionId.startsWith('sub_');

  await stripeClient.setDefaultPaymentMethod(
    customerId,
    paymentMethodId,
    isStripeSub ? subscriptionId : undefined,
  );

  let wasResumed = false;
  // The subscription as it stood before this card — the caller reads its status.
  let stripeSub: Stripe.Subscription | null = null;
  if (isStripeSub) {
    // Re-read from Stripe: the tenant row may lag behind a pause that happened
    // when the trial ended.
    stripeSub = await stripeClient.getSubscription(subscriptionId);
    let current = stripeSub;
    if (stripeSub.status === 'paused') {
      // Resume AND pay the invoice the resume opens: resume alone leaves the subscription
      // paused until that invoice is paid, and nothing paid it (user 370, Nov 2026).
      const r = await stripeClient.resumeAndCollect(subscriptionId);
      current = r.subscription;
      wasResumed = r.resumed;
      if (!r.resumed) {
        logger.warn(
          `setup-checkout: card added but subscription still paused userId=${ctx.userId} ` +
          `sub=${subscriptionId} reason=${r.reason} invoice=${r.invoice_id} pay_url=${r.invoice_url ?? '-'}`,
        );
      }
    }
    await syncSubscriptionFromStripe(ctx, current);
  }

  logger.info(`setup-checkout: payment method attached userId=${ctx.userId}`);
  await notifyCardConnected(ctx, paymentMethodId, 'existing_subscription', wasResumed);
  // Lifecycle emails: a card may have completed "card on file + automation on".
  void lifecycleActivationService.activationChanged(ctx.userId);
  return stripeSub;
}

// ── Billing portal ────────────────────────────────────────────────────────────

async function createBillingPortalSession(
  userId: string,
  returnUrl: string,
): Promise<BillingPortalResult> {
  const stripeInfo = await subscriptionRepository.getUserStripeInfo(userId);
  if (!stripeInfo?.stripe_id) {
    throw Object.assign(new Error('No billing account found'), { statusCode: 404 });
  }
  const session = await stripeClient.createBillingPortalSession(stripeInfo.stripe_id, returnUrl);
  return { url: session.url };
}

// ── Subscription status ───────────────────────────────────────────────────────

async function getSubscriptionStatus(
  userId: string,
  dbName: string,
): Promise<SubscriptionStatusResult> {
  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  if (!sub) {
    return {
      has_subscription: false,
      status: null,
      plan_name: null,
      plan_id: null,
      stripe_subscription_id: null,
      current_period_end: null,
      cancel_at_period_end: false,
      trial_end: null,
    };
  }

  const plan = await subscriptionRepository.getPlanById(sub.plan_id);
  const planName = planKeyFor(plan);

  return {
    has_subscription: true,
    status: sub.status,
    plan_name: planName,
    plan_id: sub.plan_id,
    stripe_subscription_id: sub.stripe_subscription_id,
    current_period_end: sub.current_period_end,
    cancel_at_period_end: Boolean(sub.cancel_at_period_end),
    trial_end: sub.trial_end ?? null,
  };
}

// ── Usage summary ─────────────────────────────────────────────────────────────

async function getUsageSummary(userId: string, dbName: string): Promise<UsageSummaryResult> {
  const rows = await subscriptionRepository.getUsageRows(dbName, userId);
  const { start, end } = dailyWindow();
  return buildUsageSummary(rows as RawUsageRow[], start, end);
}

// ── Plan capabilities ─────────────────────────────────────────────────────────

async function getPlanCapabilities(
  userId: string,
  dbName: string,
): Promise<PlanCapabilitiesResult> {
  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  let planName: PlanName = DEFAULT_TRIAL_PLAN_KEY;

  if (sub) {
    const plan = await subscriptionRepository.getPlanById(sub.plan_id);
    planName = planKeyFor(plan);
  }

  const limits = getPlanLimits(planName);
  const marketplacesUsed = await userSettingRepository
    .countActiveAdvertisingMarketplaces(dbName)
    .catch(() => 0);

  return {
    plan: planName,
    plan_label: PLAN_DISPLAY_NAME[planName],
    modules: getPlanModules(planName),
    features: getPlanFeatures(planName),
    limits,
    usage: {
      marketplaces_used: marketplacesUsed,
      marketplaces_remaining:
        limits.max_marketplaces === -1
          ? -1
          : Math.max(0, limits.max_marketplaces - marketplacesUsed),
    },
  };
}

// ── Marketplace allowance ─────────────────────────────────────────────────────

/**
 * Marketplace allowance for a user's current tier, and how much of it is used.
 *
 * `limit` is -1 for unlimited. Agency-managed clients are provisioned on the top
 * tier, so they always come back unlimited.
 */
async function getMarketplaceAllowance(
  userId: string,
  dbName: string,
): Promise<{ plan: PlanName; limit: number; used: number; remaining: number }> {
  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  const plan = sub
    ? planKeyFor(await subscriptionRepository.getPlanById(sub.plan_id))
    : DEFAULT_TRIAL_PLAN_KEY;

  const limit = getPlanLimits(plan).max_marketplaces;
  const used = await userSettingRepository.countActiveAdvertisingMarketplaces(dbName);
  return {
    plan,
    limit,
    used,
    remaining: limit === -1 ? -1 : Math.max(0, limit - used),
  };
}

/**
 * Throw 403 MARKETPLACE_LIMIT_REACHED if connecting one more marketplace would
 * exceed the user's tier. Call before persisting a *new* marketplace credential
 * — reconnecting an existing one is always allowed.
 */
async function assertCanConnectMarketplace(userId: string, dbName: string): Promise<void> {
  // A data-only account (eStore Factory's central fetch) has no plan: every marketplace is fetched for eStore Factory.
  const { esfAccountRepository } = await import('../repositories/esf-account.repository.js');
  if (await esfAccountRepository.isDataOnly(userId).catch(() => false)) return;
  // Agency-managed clients are billed outside Stripe, so a per-tier cap is
  // meaningless for them — exactly as they are exempt from the subscription
  // lockout. Checked structurally rather than via their provisioned plan, so it
  // holds even if the plan registry is misconfigured and they have no
  // subscription row to read a tier from.
  const { agencyAccessService } = await import('./agency-access.service.js');
  const agencyState = await agencyAccessService.resolveAccessStateById(userId).catch(() => null);
  if (agencyState !== null) return;

  const { plan, limit, used } = await getMarketplaceAllowance(userId, dbName);
  if (limit === -1 || used < limit) return;

  throw Object.assign(
    new Error(
      `Your ${PLAN_DISPLAY_NAME[plan]} plan includes ${limit} marketplace${limit === 1 ? '' : 's'}. ` +
        'Upgrade your plan to connect another one.',
    ),
    { statusCode: 403, code: 'MARKETPLACE_LIMIT_REACHED' },
  );
}

// ── Cancel / reactivate ───────────────────────────────────────────────────────

async function cancelSubscription(
  userId: string,
  dbName: string,
  atPeriodEnd = true,
  reason?: string,
): Promise<{ user_data: Record<string, unknown> | null }> {
  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  if (!sub) throw Object.assign(new Error('No active subscription'), { statusCode: 404 });
  if (sub.status === 'canceled') {
    throw Object.assign(new Error('Subscription is already cancelled'), { statusCode: 400 });
  }

  if (reason) {
    logger.info(`subscription cancel: userId=${userId} reason="${reason}"`);
  }

  // A paused customer can still reach the billing page and cancel from there.
  const userRowForPause = await subscriptionRepository.getUserRow(userId).catch(() => null);
  if (isPausedNow(userRowForPause?.['subscription_paused_until'] as number | null, nowUnix())) {
    await endPause(userId, sub.stripe_subscription_id);
  }

  // Captured before the cancel call, because the branches below overwrite the
  // stored status and this is what tells a churned trial from a lost customer.
  const wasTrialing = sub.status === 'trialing';

  // The returned subscription is the authoritative record of what the customer
  // was actually on. The stored plan_id can point at a retired catalogue row
  // (the old `?? 1` fallback left ~126 of them pointing at 'BidBison Yearly
  // Subscription'), so the package name must be resolved from this price, not that row.
  const canceled = await stripeClient.cancelSubscription(sub.stripe_subscription_id, atPeriodEnd);

  if (atPeriodEnd) {
    // Access continues until the paid period ends; the webhook flips the user
    // to 'inactive' when Stripe actually deletes the subscription.
    await subscriptionRepository.updateSubscriptionStatus(
      dbName,
      sub.stripe_subscription_id,
      sub.status,
      { cancel_at_period_end: true, canceled_at: nowUnix() },
    );
    await subscriptionRepository.updateUserStripeStatus(userId, 'canceling');
  } else {
    // Immediate cancel (e.g. during trial) — user becomes inactive right away
    await subscriptionRepository.updateSubscriptionStatus(
      dbName,
      sub.stripe_subscription_id,
      'canceled',
      { cancel_at_period_end: false, canceled_at: nowUnix() },
    );
    await subscriptionRepository.updateUserStripeStatus(userId, 'inactive');
  }

  // Fire-and-forget: the cancellation itself has already succeeded, so neither a
  // dead SMTP host nor a failed insert may turn it into a 500 the customer sees.
  void recordCancellation(userId, sub, canceled, wasTrialing, atPeriodEnd, reason).catch((err) => {
    logger.error(`cancel: recording cancellation failed for userId=${userId}: ${String(err)}`);
  });

  // Lifecycle flow 4 (the cancel emails). The cancellation above already counts
  // on its own; this only starts the emails, timed off when access ends — the
  // same rule recordCancellation uses for access_ends_at.
  const periodEnd = canceled.items?.data?.[0]?.current_period_end ?? sub.current_period_end;
  void lifecycleCancelService.cancelRequested(userId, atPeriodEnd && periodEnd ? Number(periodEnd) : nowUnix());

  return { user_data: await getPublicUserData(userId) };
}

/**
 * Persist the cancellation to the main DB and tell the team about it.
 *
 * The reason the customer picks in the cancel dialog is captured nowhere else —
 * not in the tenant `user_subscriptions` row, not at Stripe — so these two sinks
 * are its only record. They are deliberately independent: one failing must not
 * suppress the other, and neither may fail the cancellation, which has already
 * been committed at Stripe by the time this runs.
 */
async function recordCancellation(
  userId: string,
  sub: UserSubscriptionRecord,
  canceled: Stripe.Subscription,
  wasTrialing: boolean,
  atPeriodEnd: boolean,
  reason?: string,
): Promise<void> {
  const user = await subscriptionRepository.getUserRow(userId).catch(() => null);
  // plan_id is 0 when no catalogue row matched the price (see syncSubscriptionFromStripe).
  const plan = sub.plan_id
    ? await subscriptionRepository.getPlanById(sub.plan_id).catch(() => null)
    : null;

  const name = String(user?.['name'] ?? user?.['seller_name'] ?? '').trim() || 'Unknown';
  const email = String(user?.['email'] ?? '');

  // Everything billing-related comes off the live Stripe item, falling back to the
  // stored row only if Stripe returned an item-less subscription.
  const item = canceled.items?.data?.[0];
  const priceId = item?.price?.id ?? plan?.stripe_price_id ?? null;
  // planKeyFor resolves by price first and only then by name, so a stale plan row
  // can no longer mislabel the package.
  const planName = PLAN_DISPLAY_NAME[planKeyFor({ stripe_price_id: priceId, name: plan?.name ?? null })];

  const canceledAt = nowUnix();
  const periodEnd = item?.current_period_end ?? sub.current_period_end;
  // An immediate cancel ends access now; otherwise the paid period runs out first.
  const accessEndsAt = atPeriodEnd && periodEnd ? periodEnd : canceledAt;

  // Stripe reports `unit_amount` in the smallest currency unit — 9900 is $99.00.
  // The trailing || 0 coerces a NaN from a non-numeric stored amount; a Stripe
  // unit_amount of 0 (agency-managed plans) is a real value and must survive.
  const amountCents = item?.price?.unit_amount ?? (Math.round(Number(sub.amount ?? 0)) || 0);
  const currency = (item?.price?.currency ?? sub.currency ?? 'usd').toLowerCase();
  const interval = item?.price?.recurring?.interval ?? sub.billing_interval ?? 'month';

  // Falls back to 0 rather than NaN: a row with an unresolvable user id still
  // carries the reason, and the reason is the whole point of the record.
  const numericUserId = Number(user?.['id'] ?? userId) || 0;

  const [stored, mailed] = await Promise.allSettled([
    subscriptionRepository.insertCancellation({
      user_id: numericUserId,
      name,
      email,
      contact_no: String(user?.['contact_no'] ?? '') || null,
      user_type: Number(user?.['user_type'] ?? 0) || null,
      plan: planName,
      amount_cents: amountCents,
      currency,
      billing_interval: interval,
      stripe_subscription_id: sub.stripe_subscription_id,
      reason: reason?.trim() || null,
      was_trialing: wasTrialing,
      cancel_at_period_end: atPeriodEnd,
      access_ends_at: accessEndsAt,
      joined_at: Number(user?.['created_at'] ?? 0) || null,
      canceled_at: canceledAt,
    }),
    sendSubscriptionCancelledNotification({
      name,
      email,
      userId,
      // A trial reads as "Trial", not as a package it was never billed for.
      plan: wasTrialing ? 'Trial' : planName,
      reason,
      wasTrialing,
      immediate: !atPeriodEnd,
      accessEndsAt: atPeriodEnd
        ? new Date(accessEndsAt * 1000).toLocaleString('en-IN', {
            timeZone: 'Asia/Kolkata',
            dateStyle: 'long',
          })
        : null,
      price: wasTrialing
        ? null
        : `${currency.toUpperCase()} ${(amountCents / 100).toFixed(2)} / ${interval}`,
    }),
  ]);

  if (stored.status === 'rejected') {
    logger.error(`cancel: recording row failed for userId=${userId}: ${String(stored.reason)}`);
  }
  if (mailed.status === 'rejected') {
    logger.error(`cancel: team notification failed for userId=${userId}: ${String(mailed.reason)}`);
  }
}

async function reactivateSubscription(userId: string, dbName: string): Promise<void> {
  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  if (!sub) throw Object.assign(new Error('No subscription found'), { statusCode: 404 });
  if (sub.status === 'canceled') {
    throw Object.assign(new Error('Cancelled subscriptions cannot be reactivated; create a new one'), { statusCode: 400 });
  }

  await stripeClient.reactivateSubscription(sub.stripe_subscription_id);
  await subscriptionRepository.updateSubscriptionStatus(
    dbName,
    sub.stripe_subscription_id,
    sub.status,
    { cancel_at_period_end: false, canceled_at: null },
  );
  // Scheduled cancellation removed — user is fully active again
  await subscriptionRepository.updateUserStripeStatus(userId, 'active');
  // Lifecycle flow 4 ends on reactivation (the sweep re-checks before every send too).
  void lifecycleCancelService.reactivated(userId);
}

// ── Pause / resume (offered in place of cancelling) ───────────────────────────

/**
 * Pause billing for 30/60/90 days. Stripe voids any invoice that falls due in the
 * window and lifts the pause itself at `resumes_at`; the subscription stays
 * `active`, so the seller keeps read access and report syncing. Amazon-changing
 * automation stops via subscriptionPauseGate, keyed off users.subscription_paused_until.
 *
 * Deliberately not a cancellation: no cancellation record, no cancel email flow.
 */
async function pauseSubscription(
  userId: string,
  dbName: string,
  days: number,
  reason?: string,
): Promise<{ user_data: Record<string, unknown> | null; paused_until: number }> {
  if (!(PAUSE_DURATIONS_DAYS as readonly number[]).includes(days)) {
    throw Object.assign(new Error('Pause length must be 30, 60 or 90 days'), { statusCode: 400 });
  }

  const now = nowUnix();
  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  const state = await loadPauseState(userId, sub, now);
  if (!state.can_pause || !sub) {
    const message: Record<PauseIneligibleReason, string> = {
      no_subscription: 'No active subscription to pause',
      managed: 'This subscription is managed by your agency and cannot be paused',
      not_monthly: 'Only monthly plans can be paused',
      not_paid: 'Only an active paid subscription can be paused',
      already_paused: 'Your subscription is already paused',
      limit_reached: `You can pause at most ${MAX_PAUSES_PER_WINDOW} times in 12 months`,
    };
    const code = state.reason ?? 'no_subscription';
    throw Object.assign(new Error(message[code]), { statusCode: 400, code: `PAUSE_${code.toUpperCase()}` });
  }

  const requestedEnd = now + days * 86400;
  const paused = await stripeClient.pauseCollection(sub.stripe_subscription_id, requestedEnd);
  const pausedUntil = paused.pause_collection?.resumes_at ?? requestedEnd;

  await subscriptionRepository.setUserPausedUntil(userId, pausedUntil);
  await subscriptionRepository.insertPause({
    user_id: Number(userId),
    stripe_subscription_id: sub.stripe_subscription_id,
    duration_days: days,
    reason: reason?.trim() || null,
    paused_at: now,
    resumes_at: pausedUntil,
    created_at: now,
  });
  logger.info(`pause: userId=${userId} paused ${days}d until ${pausedUntil}`);

  // Fire-and-forget: the pause is already committed at Stripe.
  void (async () => {
    const user = await subscriptionRepository.getUserRow(userId);
    const plan = sub.plan_id ? await subscriptionRepository.getPlanById(sub.plan_id) : null;
    await sendSubscriptionPausedNotification({
      name: String(user?.['name'] ?? user?.['seller_name'] ?? '').trim() || 'Unknown',
      email: String(user?.['email'] ?? ''),
      userId,
      plan: PLAN_DISPLAY_NAME[planKeyFor(plan)],
      durationDays: days,
      resumesAt: pausedUntil,
      reason,
      pauseNumber: MAX_PAUSES_PER_WINDOW - state.pauses_remaining + 1,
    });
  })().catch((err) => logger.error(`pause: team notification failed for userId=${userId}: ${String(err)}`));

  return { user_data: await getPublicUserData(userId), paused_until: pausedUntil };
}

/** End a customer-requested pause now. Billing carries on from its normal schedule. */
async function resumePausedSubscription(
  userId: string,
  dbName: string,
): Promise<{ user_data: Record<string, unknown> | null }> {
  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  if (!sub) throw Object.assign(new Error('No subscription found'), { statusCode: 404 });
  await endPause(userId, sub.stripe_subscription_id);
  logger.info(`pause: userId=${userId} resumed early`);
  return { user_data: await getPublicUserData(userId) };
}

/**
 * "Pay and restore access" for a subscription Stripe paused when the trial ended, when a
 * card IS on file. Adding the card resumes it through `attachPaymentMethodFromSetup`, but if
 * that first payment did not go through (it was never attempted before Nov 2026, user 370;
 * or the card needs 3D Secure) the account stayed paused and the billing page could only
 * offer "Add payment method" again. This retries the resume and the payment with the card
 * on file. Not paid: `invoice_url` is Stripe's page where the customer can pay (3D Secure
 * included), which resumes the subscription through the usual webhooks.
 */
async function payToResume(
  userId: string,
  dbName: string,
): Promise<{
  resumed: boolean;
  reason: string | null;
  invoice_url: string | null;
  user_data: Record<string, unknown> | null;
}> {
  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  const subscriptionId = sub?.stripe_subscription_id;
  if (!subscriptionId || !subscriptionId.startsWith('sub_')) {
    throw Object.assign(new Error('No subscription to restore'), { statusCode: 404 });
  }
  const stripeInfo = await subscriptionRepository.getUserStripeInfo(userId);
  const hasCard = stripeInfo?.stripe_id ? await stripeClient.hasDefaultPaymentMethod(stripeInfo.stripe_id) : false;
  if (!hasCard) {
    throw Object.assign(new Error('Add a payment method first'), { statusCode: 400, code: 'NO_PAYMENT_METHOD' });
  }

  const current = await stripeClient.getSubscription(subscriptionId);
  if (current.status !== 'paused') {
    // Already live (a webhook may simply not have landed yet): bring our copy up to date.
    await syncSubscriptionFromStripe({ userId, dbName }, current);
    return { resumed: true, reason: null, invoice_url: null, user_data: await getPublicUserData(userId) };
  }

  const r = await stripeClient.resumeAndCollect(subscriptionId);
  await syncSubscriptionFromStripe({ userId, dbName }, r.subscription);
  if (r.resumed) {
    logger.info(`pay-to-resume: userId=${userId} resumed`);
    void notifyCardConnected({ userId, dbName }, null, 'existing_subscription', true);
  } else {
    logger.warn(`pay-to-resume: userId=${userId} still paused reason=${r.reason} invoice=${r.invoice_id}`);
  }
  return {
    resumed: r.resumed,
    reason: r.resumed ? null : r.reason ?? null,
    invoice_url: r.resumed ? null : r.invoice_url ?? null,
    user_data: await getPublicUserData(userId),
  };
}

async function endPause(userId: string, stripeSubscriptionId: string): Promise<void> {
  if (stripeSubscriptionId.startsWith('sub_')) {
    await stripeClient.clearPauseCollection(stripeSubscriptionId);
  }
  const now = nowUnix();
  await subscriptionRepository.setUserPausedUntil(userId, null);
  await subscriptionRepository.markLatestPauseResumed(userId, now);
}

// ── Webhook handling ──────────────────────────────────────────────────────────

async function handleWebhook(payload: Buffer, signature: string): Promise<void> {
  let event: Stripe.Event;
  try {
    event = stripeClient.verifyWebhook(payload, signature);
  } catch (err) {
    throw Object.assign(new Error(`Webhook signature verification failed: ${String(err)}`), { statusCode: 400 });
  }

  logger.info(`webhook: received ${event.type} id=${event.id}`);

  // Accounts on the admin-granted ESF plan are not billed by Stripe. Ignore everything
  // Stripe says about them — above all the subscription.deleted that grantManagedPlan
  // itself triggers, which would otherwise mark the account cancelled.
  const eventCustomer = (event.data.object as { customer?: string | { id: string } | null }).customer;
  const eventCustomerId = typeof eventCustomer === 'string' ? eventCustomer : eventCustomer?.id;
  if (eventCustomerId && (await subscriptionRepository.isManagedPlanCustomer(eventCustomerId))) {
    logger.info(`webhook: ignored ${event.type} for customer=${eventCustomerId} (ESF-managed plan)`);
    return;
  }
  // eStore Factory runs this account's subscription and pushes its state (internal.routes.ts). A linked account may
  // still carry its old Bid Bison customer id: nothing Stripe says about that customer may overwrite the pushed state.
  if (eventCustomerId) {
    const { esfAccountRepository } = await import('../repositories/esf-account.repository.js');
    if (await esfAccountRepository.isEsfBilledCustomer(eventCustomerId)) {
      logger.info(`webhook: ignored ${event.type} for customer=${eventCustomerId} (billed by eStore Factory)`);
      return;
    }
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed':
        await handleCheckoutCompleted(event.data.object as Stripe.Checkout.Session);
        break;
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
        await handleSubscriptionUpsert(event.data.object as Stripe.Subscription);
        break;
      case 'customer.subscription.deleted':
        await handleSubscriptionDeleted(event.data.object as Stripe.Subscription);
        break;
      case 'customer.subscription.paused':
        await handleSubscriptionStatusChange(event.data.object as Stripe.Subscription, 'paused');
        break;
      case 'customer.subscription.resumed':
        await handleSubscriptionStatusChange(event.data.object as Stripe.Subscription, 'active');
        break;
      case 'customer.subscription.trial_will_end':
        await handleTrialWillEnd(event.data.object as Stripe.Subscription);
        break;
      case 'invoice.payment_succeeded':
        await handleInvoicePaid(event.data.object as Stripe.Invoice);
        break;
      case 'invoice.payment_failed':
      case 'invoice.payment_action_required':
        await handleInvoiceFailed(event.data.object as Stripe.Invoice);
        break;
      case 'checkout.session.expired':
        logger.info(`webhook: checkout session expired id=${(event.data.object as Stripe.Checkout.Session).id}`);
        break;
      default:
        logger.info(`webhook: unhandled event type ${event.type}`);
    }
  } catch (err) {
    logger.error(`webhook: handler failed for ${event.type}: ${String(err)}`);
    // Re-throw so Stripe retries (non-2xx)
    throw err;
  }

  // Fire-and-forget: a resume seeds up to 60 days of events, which must not
  // hold Stripe's request open.
  void reconcileFetchStateForEvent(event);
}

/**
 * Re-rule the no-card data-fetch gate for the customer behind a webhook, so a
 * card that makes the subscription live resumes background fetching — and
 * starts back-filling the gap — within seconds instead of at the nightly seed.
 * The nightly seeder runs the same reconcile, so a miss here only delays it.
 *
 * Never throws: the webhook has already been acknowledged by this point.
 */
async function reconcileFetchStateForEvent(event: Stripe.Event): Promise<void> {
  try {
    const obj = event.data.object as { customer?: string | { id: string } | null };
    const customerId = typeof obj.customer === 'string' ? obj.customer : obj.customer?.id;
    if (!customerId) return;
    const ctx = await resolveUserByCustomer(customerId);
    if (!ctx) return;
    await eventSeederService.reconcileFetchState(ctx.userId);
  } catch (err) {
    logger.warn(`webhook: data-fetch reconcile failed for ${event.type}: ${String(err)}`);
  }
}

// ── Webhook sub-handlers ──────────────────────────────────────────────────────

/**
 * Tell the team a card is now on file, at the moment Stripe confirms it.
 *
 * Sent straight from the webhook rather than queued: the counterpart alerts (the
 * one-shot no-card nudge and the daily digest) both put an account on someone's
 * call list, and this is what takes it off. A day's delay would have someone
 * chasing a customer who has already paid.
 *
 * Every failure is swallowed. The webhook's job is to record a payment method;
 * letting an SMTP problem throw would make Stripe retry the whole event and
 * re-run everything around it, which is a far worse outcome than a missed email.
 */
async function notifyCardConnected(
  ctx: { userId: string; dbName: string },
  paymentMethodId: string | null,
  via: 'new_subscription' | 'existing_subscription',
  resumed: boolean,
): Promise<void> {
  try {
    const user = await subscriptionRepository.getUserRow(ctx.userId);
    if (!user) return;

    // Card detail is decoration — a failure here must not cost the whole alert.
    let card: string | null = null;
    if (paymentMethodId) {
      const pm = await stripeClient.getPaymentMethod(paymentMethodId).catch(() => null);
      if (pm?.card) {
        const brand = pm.card.brand ? pm.card.brand[0]!.toUpperCase() + pm.card.brand.slice(1) : 'Card';
        card = `${brand} ending ${pm.card.last4 ?? '????'}`;
      }
    }

    await sendCardConnectedNotification({
      name:   String(user['name'] ?? user['seller_name'] ?? 'Unknown'),
      email:  String(user['email'] ?? ''),
      userId: ctx.userId,
      card,
      via,
      resumed,
    });
  } catch (err) {
    logger.warn(
      `card-connected notification failed for userId=${ctx.userId}: ` +
      `${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function resolveUserByCustomer(
  customerId: string,
): Promise<{ userId: string; dbName: string } | null> {
  // Lookup user by stripe_id in main DB
  const { db } = await import('../config/db.js');
  const { users } = await import('../db/schema.js');
  const { eq } = await import('drizzle-orm');

  const rows = await db
    .select({ id: users.id, db_name: users.db_name })
    .from(users)
    .where(eq(users.stripe_id, customerId))
    .limit(1);

  const row = rows[0];
  if (!row?.db_name) return null;
  return { userId: String(row.id), dbName: row.db_name };
}

async function handleCheckoutCompleted(session: Stripe.Checkout.Session): Promise<void> {
  const customerId = session.customer as string;
  if (!customerId) return;

  const ctx = await resolveUserByCustomer(customerId);
  if (!ctx) {
    logger.warn(`webhook checkout.session.completed: no user found for customer=${customerId}`);
    return;
  }

  // `setup` mode adds a card to a subscription the user already has — it never
  // carries a `subscription` field of its own.
  if (session.mode === 'setup') {
    const before = await attachPaymentMethodFromSetup(ctx, customerId, session);
    // Admin "Paid" count: the card is now on file.
    void paymentStatusService.refresh(ctx.userId);
    // A trial (or a trial that ran out and paused) getting its first card is the
    // conversion. An active subscriber swapping cards is not.
    if (before && (before.status === 'trialing' || before.status === 'paused')) {
      void conversionTrackingService.trackCardAdded(ctx.userId, session.id, subscriptionValue(before));
    }
    return;
  }

  const subscriptionId = session.subscription as string | null;
  if (!subscriptionId) return;

  // Update stripe_status from session
  await subscriptionRepository.updateUserStripeInfo(ctx.userId, customerId, 'active');

  // Sync the full subscription right away rather than waiting for the
  // customer.subscription.created event (also covers a missed event)
  let stripeSub: Stripe.Subscription | null = null;
  try {
    stripeSub = await stripeClient.getSubscription(subscriptionId);
    await syncSubscriptionFromStripe(ctx, stripeSub);
  } catch (err) {
    logger.warn(`webhook checkout.session.completed: subscription sync failed (will rely on subscription.created): ${String(err)}`);
  }

  // Ad platforms (Meta Subscribe), valued at the plan price — a trial checkout
  // charges $0. The success page fires the browser copy with the same sub_<session> id.
  void conversionTrackingService.trackCardAdded(ctx.userId, session.id, subscriptionValue(stripeSub));
  // Admin "Paid" count: a subscription checkout usually leaves a card on file.
  void paymentStatusService.refresh(ctx.userId);

  logger.info(`webhook: checkout completed userId=${ctx.userId} subscriptionId=${subscriptionId}`);

  // A subscription checkout only reaches "completed" when Stripe collected a card
  // (payment_method_collection is 'always' in card mode; the no-card trial never goes
  // through Checkout at all). Confirm it against the customer rather than assume, so a
  // future checkout configured without collection cannot report a card that is not there.
  const defaultPm = await stripeClient
    .getCustomerDefaultPaymentMethod(customerId)
    .catch(() => null);
  if (defaultPm) {
    await notifyCardConnected(ctx, defaultPm, 'new_subscription', false);
    // Lifecycle emails: a card may have completed "card on file + automation on".
    void lifecycleActivationService.activationChanged(ctx.userId);
  }
}

async function handleSubscriptionUpsert(stripeSub: Stripe.Subscription): Promise<void> {
  const customerId = stripeSub.customer as string;
  const ctx = await resolveUserByCustomer(customerId);
  if (!ctx) {
    logger.warn(`webhook subscription upsert: no user found for customer=${customerId}`);
    return;
  }
  await syncSubscriptionFromStripe(ctx, stripeSub);
}

/**
 * Persist a Stripe subscription into the tenant DB and update the simplified
 * `users.stripe_status`. Shared by webhook handlers and inline plan changes.
 */
async function syncSubscriptionFromStripe(
  ctx: { userId: string; dbName: string },
  stripeSub: Stripe.Subscription,
): Promise<void> {
  const customerId = stripeSub.customer as string;
  const item = stripeSub.items.data[0];
  const priceId = item?.price?.id ?? '';

  await ensureDbPlans();
  const plan = await subscriptionRepository.getPlanByStripePrice(priceId);
  // 0 means "no catalogue row for this price", NOT "plan number 1".
  //
  // The old `?? 1` silently attached the subscription to whatever plan happens
  // to hold id 1 — in practice a retired Pro/Management row, since those were
  // seeded first. `getSubscriptionDetails` then read that row back and reported
  // `is_legacy_plan: true`, so a customer who had just started a 14-day trial on
  // a current package was told their plan was no longer offered.
  //
  // A missing row is a catalogue problem (see ensureDbPlans), never evidence
  // about which tier the customer is on, so it must not masquerade as one.
  const planId = plan?.id ?? 0;
  if (!plan) {
    logger.warn(
      `sync: no subscription_plans row for price ${priceId} (userId=${ctx.userId}), ` +
        'storing plan_id=0. The plan catalogue failed to mirror; see ensureDbPlans errors.',
    );
  }

  const status = stripeSub.status as SubscriptionStatus;
  const interval = (item?.price?.recurring?.interval ?? 'month') as BillingInterval;

  // Billing periods live on the subscription item in current API versions.
  // During a trial the period equals the trial window, so period_end is the
  // date of the first real charge.
  const periodStart = item?.current_period_start ?? stripeSub.billing_cycle_anchor;
  const periodEnd = item?.current_period_end ?? computeNextPeriod(periodStart, interval);

  await subscriptionRepository.upsertSubscription(ctx.dbName, {
    user_id: ctx.userId,
    plan_id: planId,
    stripe_subscription_id: stripeSub.id,
    stripe_customer_id: customerId,
    status,
    current_period_start: periodStart,
    current_period_end: periodEnd,
    trial_start: stripeSub.trial_start ?? null,
    trial_end: stripeSub.trial_end ?? null,
    cancel_at_period_end: stripeSub.cancel_at_period_end,
    billing_interval: interval,
    amount: String(item?.price?.unit_amount ?? 0),
    currency: stripeSub.currency,
  });

  // Read before the write: the stored value is the dedupe latch the at-risk
  // alert below compares against.
  const previousStatus =
    (await subscriptionRepository.getUserStripeInfo(ctx.userId).catch(() => null))?.stripe_status ?? null;
  const nextStatus = mapUserStripeStatus(stripeSub);

  await subscriptionRepository.updateUserStripeStatus(ctx.userId, nextStatus, periodEnd);

  // Mirror a customer pause from Stripe. Covers the automatic end at resumes_at
  // (Stripe clears pause_collection and fires subscription.updated) and pauses
  // set from the Stripe dashboard. An open-ended dashboard pause has no
  // resumes_at and is not treated as a customer pause.
  await subscriptionRepository.setUserPausedUntil(
    ctx.userId,
    stripeSub.pause_collection?.resumes_at ?? null,
  );

  // Stripe fires customer.subscription.updated alongside a pause, so this path
  // reaches the at-risk state as often as the dedicated handlers do. Both share
  // the latch, so whichever lands first sends and the other stays quiet.
  // Fire-and-forget: this function also runs inside user-facing requests
  // (checkout return, plan change), which must not wait on SMTP.
  void notifyRiskTransition(ctx.userId, previousStatus, nextStatus, {
    plan: PLAN_DISPLAY_NAME[planKeyFor({ stripe_price_id: priceId || null, name: plan?.name ?? null })],
    price: item?.price?.unit_amount
      ? `${(item.price.currency ?? 'usd').toUpperCase()} ${(item.price.unit_amount / 100).toFixed(2)} / ${interval}`
      : null,
  });

  // Seed initial usage rows for the new plan
  if (plan) {
    const limits = getPlanLimits(planKeyFor(plan));
    const sub = await subscriptionRepository.getSubscription(ctx.dbName, ctx.userId);
    if (sub) {
      for (const [feature, limit] of Object.entries(limits)) {
        await subscriptionRepository.upsertUsage(ctx.dbName, {
          user_id: ctx.userId,
          subscription_id: sub.id,
          feature: feature as never,
          usage_count: 0,
          limit: limit as number,
          period_start: periodStart,
          period_end: periodEnd,
        });
      }
    }
  }

  logger.info(`webhook: subscription upserted userId=${ctx.userId} status=${status}`);
}

/**
 * Team alert for the two ways an account churns without anyone clicking cancel:
 * a trial that ends with no card (Stripe pauses it and the account locks itself
 * out) and a renewal payment Stripe cannot collect. Neither reaches
 * recordCancellation, and in no-card launch mode the paused case is the ONLY
 * churn event there is — so without this the recovery call never happens.
 *
 * `previous` is the dedupe latch, and it has to be: Stripe retries a failed
 * invoice several times over ~3 weeks firing an event each time, and a pause
 * arrives as BOTH customer.subscription.updated and customer.subscription.paused.
 * Notifying only on the transition INTO the state (previous status was not
 * already that state) keeps one customer to one email, whichever event lands
 * first. A resume followed by a second failure notifies again, which is right —
 * that is a second churn event.
 *
 * Never throws. Every caller is a webhook, and Stripe retries a non-2xx by
 * re-running the status writes above — which must not happen for a failed email.
 */
async function notifyRiskTransition(
  userId: string,
  previous: string | null,
  next: string,
  detail: {
    plan: string | null;
    price: string | null;
    amountDue?: string | null;
    attemptCount?: number | null;
    nextAttemptAt?: number | null;
    invoiceUrl?: string | null;
  },
): Promise<void> {
  const kind: AccountRiskKind | null =
    next === 'paused'   && previous !== 'paused'   ? 'trial_ended_no_card' :
    next === 'past_due' && previous !== 'past_due' ? 'payment_failed'      : null;
  if (!kind) return;

  try {
    const userRow = await subscriptionRepository.getUserRow(userId);
    const email = String(userRow?.['email'] ?? '');
    if (!email) return;

    // Agency-managed clients are billed through their agency and their
    // stripe_status is an admin switch, not a Stripe state — there is nobody to
    // call about a card here.
    if (Number(userRow?.['parent'] ?? 0) > 0) {
      logger.info(`webhook: skipping at-risk alert for userId=${userId} (agency-managed)`);
      return;
    }

    const name = String(userRow?.['name'] ?? userRow?.['seller_name'] ?? '').trim() || 'Unknown';
    const phone = [userRow?.['country_code'], userRow?.['contact_no']]
      .filter((p) => p != null && String(p).trim() !== '')
      .join(' ')
      .trim();

    // Whether they ever got the product working is the most useful thing to know
    // before the call, and worth the one tenant-DB read: a connected account
    // churned on price or habit, an unconnected one never saw the product.
    const dbName = userRow?.['db_name'] ? String(userRow['db_name']) : null;
    const connection = await getTenantConnectionState(dbName);

    await sendAccountAtRiskNotification({
      kind,
      name,
      email,
      userId,
      phone: phone || 'Not provided',
      joinedAt: Number(userRow?.['created_at'] ?? 0) || null,
      plan:  detail.plan,
      price: detail.price,
      stripeStatus: next,
      amazonConnected: connection === null ? null : connection.both,
      amountDue:     detail.amountDue     ?? null,
      attemptCount:  detail.attemptCount  ?? null,
      nextAttemptAt: detail.nextAttemptAt ?? null,
      invoiceUrl:    detail.invoiceUrl    ?? null,
    });

    logger.info(`webhook: team notified of at-risk account userId=${userId} kind=${kind}`);
  } catch (err) {
    logger.error(`webhook: at-risk notification failed for userId=${userId}: ${String(err)}`);
  }
}

/**
 * Team notification for a cancellation that never went through our app — the
 * Stripe billing portal, or the Stripe dashboard. Those paths skip
 * recordCancellation entirely, so without this nobody hears about the churn and
 * the recovery call never happens.
 *
 * Suppressed when a cancellation row already exists for the subscription: an
 * in-app cancel notified up front and Stripe deletes that same subscription
 * afterwards (immediately, or when the paid period runs out). Fails CLOSED
 * (assumes already recorded) so a lookup error can never double-notify.
 */
async function notifyCancellationFromWebhook(
  userId: string,
  stripeSub: Stripe.Subscription,
): Promise<void> {
  const alreadyRecorded = await subscriptionRepository
    .hasCancellationRecord(stripeSub.id)
    .catch((err: unknown) => {
      logger.warn(`webhook: cancellation-record lookup failed for ${stripeSub.id}: ${String(err)}`);
      return true;
    });
  if (alreadyRecorded) return;

  const userRow = await subscriptionRepository.getUserRow(userId).catch(() => null);
  const email = String(userRow?.['email'] ?? '');
  if (!email) return;
  const name = String(userRow?.['name'] ?? userRow?.['seller_name'] ?? '').trim() || 'Unknown';

  const item = stripeSub.items?.data?.[0];
  const priceId = item?.price?.id ?? null;
  const planName = PLAN_DISPLAY_NAME[planKeyFor({ stripe_price_id: priceId, name: null })];
  const amountCents = item?.price?.unit_amount ?? 0;
  const currency = (item?.price?.currency ?? 'usd').toLowerCase();
  const interval = item?.price?.recurring?.interval ?? 'month';
  // A trial_end still ahead of the cancellation means it was never billed.
  const canceledAt = stripeSub.canceled_at ?? nowUnix();
  const wasTrialing = stripeSub.trial_end != null && stripeSub.trial_end >= canceledAt;

  await sendSubscriptionCancelledNotification({
    name,
    email,
    userId,
    plan: wasTrialing ? 'Trial' : planName,
    reason: 'Not selected, cancelled outside the app (Stripe portal or dashboard)',
    wasTrialing,
    // Stripe has already deleted the subscription: access is gone now.
    immediate: true,
    accessEndsAt: null,
    price: wasTrialing || !amountCents
      ? null
      : `${currency.toUpperCase()} ${(amountCents / 100).toFixed(2)} / ${interval}`,
  }).catch((err: unknown) =>
    logger.error(`webhook: cancellation notification failed for userId=${userId}: ${String(err)}`),
  );

  logger.info(`webhook: notified team of an out-of-app cancellation userId=${userId}`);
}

async function handleSubscriptionDeleted(stripeSub: Stripe.Subscription): Promise<void> {
  const customerId = stripeSub.customer as string;
  const ctx = await resolveUserByCustomer(customerId);
  if (!ctx) return;

  await subscriptionRepository.updateSubscriptionStatus(
    ctx.dbName,
    stripeSub.id,
    'canceled',
    { cancel_at_period_end: false, canceled_at: nowUnix() },
  );
  // Tenant row keeps the raw Stripe status; the user-facing flag is 'inactive'
  await subscriptionRepository.updateUserStripeStatus(ctx.userId, 'inactive');
  // Never fails the webhook: Stripe retries on a non-2xx, which would re-run the
  // status writes above for an email that is not worth a retry.
  await notifyCancellationFromWebhook(ctx.userId, stripeSub).catch((err: unknown) =>
    logger.warn(`webhook: out-of-app cancellation notify failed for userId=${ctx.userId}: ${String(err)}`),
  );
  logger.info(`webhook: subscription deleted userId=${ctx.userId}`);
}

async function handleSubscriptionStatusChange(
  stripeSub: Stripe.Subscription,
  status: SubscriptionStatus,
): Promise<void> {
  const customerId = stripeSub.customer as string;
  const ctx = await resolveUserByCustomer(customerId);
  if (!ctx) return;

  // Read before the write — see notifyRiskTransition for why the previous
  // status is what makes this send exactly once.
  const previous =
    (await subscriptionRepository.getUserStripeInfo(ctx.userId).catch(() => null))?.stripe_status ?? null;

  await subscriptionRepository.updateSubscriptionStatus(ctx.dbName, stripeSub.id, status);
  await subscriptionRepository.updateUserStripeStatus(ctx.userId, status);
  logger.info(`webhook: subscription status changed to ${status} userId=${ctx.userId}`);

  const item = stripeSub.items?.data?.[0];
  const unitAmount = item?.price?.unit_amount ?? 0;
  await notifyRiskTransition(ctx.userId, previous, status, {
    plan: PLAN_DISPLAY_NAME[planKeyFor({ stripe_price_id: item?.price?.id ?? null, name: null })],
    price: unitAmount
      ? `${(item?.price?.currency ?? 'usd').toUpperCase()} ${(unitAmount / 100).toFixed(2)} / ${item?.price?.recurring?.interval ?? 'month'}`
      : null,
  });
}

/**
 * Stripe fires this ~3 days before a trial ends. Nudge the user — the copy
 * differs sharply depending on whether a card is on file, because without one
 * Stripe pauses the subscription and the account locks.
 */
async function handleTrialWillEnd(stripeSub: Stripe.Subscription): Promise<void> {
  const customerId = stripeSub.customer as string;
  const ctx = await resolveUserByCustomer(customerId);
  if (!ctx) return;

  const userRow = await subscriptionRepository.getUserRow(ctx.userId);
  const email = (userRow?.['email'] as string | null) ?? '';
  if (!email) return;
  const name = (userRow?.['name'] as string | null) ?? 'there';

  const hasPaymentMethod =
    stripeSub.default_payment_method != null ||
    (await stripeClient.hasDefaultPaymentMethod(customerId));

  const trialEnd = stripeSub.trial_end ?? 0;
  const daysLeft = trialEnd
    ? Math.max(1, Math.ceil((trialEnd - nowUnix()) / 86400))
    : 3;

  await emailSequenceQueue
    .add(
      'trial-ending',
      { type: 'trial-ending', userId: ctx.userId, email, name, trialDaysLeft: daysLeft, hasPaymentMethod },
      // Deterministic per subscription so a webhook retry can't double-send.
      { jobId: `email-trial-ending-${stripeSub.id}` },
    )
    .catch((err: Error) =>
      logger.warn(`webhook trial_will_end: failed to queue email for userId=${ctx.userId}: ${err.message}`),
    );

  logger.info(`webhook: trial ending in ${daysLeft}d userId=${ctx.userId} hasCard=${hasPaymentMethod}`);
}

async function handleInvoicePaid(invoice: Stripe.Invoice): Promise<void> {
  const customerId = invoice.customer as string;
  const ctx = await resolveUserByCustomer(customerId);
  if (!ctx) return;

  // Admin "Paid" count: money taken. Before the tenant lookup so a missing tenant row
  // never hides a real payment.
  if (invoice.amount_paid > 0) {
    void paymentStatusService.recordPayment(ctx.userId, invoice.status_transitions?.paid_at ?? invoice.created);
  }

  const sub = await subscriptionRepository.getSubscription(ctx.dbName, ctx.userId);
  if (!sub) return;

  await subscriptionRepository.saveInvoice(ctx.dbName, {
    user_id: ctx.userId,
    subscription_id: sub.id,
    stripe_invoice_id: invoice.id,
    stripe_payment_intent_id: null,
    number: invoice.number ?? null,
    amount_due: invoice.amount_due,
    amount_paid: invoice.amount_paid,
    currency: invoice.currency,
    status: invoice.status ?? 'paid',
    billing_reason: invoice.billing_reason ?? null,
    due_date: invoice.due_date ?? null,
    paid_at: invoice.status_transitions?.paid_at ?? null,
  });
  logger.info(`webhook: invoice paid userId=${ctx.userId} invoiceId=${invoice.id}`);

  // Ad platforms (Meta Purchase): the first invoice that actually took money.
  if (invoice.amount_paid > 0) {
    void stripeClient.listInvoices(customerId, 20)
      .then((list) => list.filter((i) => i.id !== invoice.id && i.status === 'paid' && i.amount_paid > 0).length)
      .then((prior) => conversionTrackingService.trackFirstCharge(ctx.userId, invoice, prior))
      .catch((err: unknown) => logger.warn(`webhook invoice paid: first-charge tracking failed userId=${ctx.userId}: ${String(err)}`));
  }
}

async function handleInvoiceFailed(invoice: Stripe.Invoice): Promise<void> {
  const customerId = invoice.customer as string;
  const ctx = await resolveUserByCustomer(customerId);
  if (!ctx) return;

  const sub = await subscriptionRepository.getSubscription(ctx.dbName, ctx.userId);
  if (sub) {
    // Read before the write — the stored status is the dedupe latch, so Stripe
    // retrying this invoice for three weeks still costs the team one email.
    const previous =
      (await subscriptionRepository.getUserStripeInfo(ctx.userId).catch(() => null))?.stripe_status ?? null;

    await subscriptionRepository.updateSubscriptionStatus(ctx.dbName, sub.stripe_subscription_id, 'past_due');
    await subscriptionRepository.updateUserStripeStatus(ctx.userId, 'past_due');

    const plan = sub.plan_id
      ? await subscriptionRepository.getPlanById(sub.plan_id).catch(() => null)
      : null;
    // Stored amounts are in the smallest currency unit, as Stripe reports them.
    const subAmount = Math.round(Number(sub.amount ?? 0)) || 0;
    const subCurrency = (sub.currency ?? 'usd').toUpperCase();
    const invoiceCurrency = (invoice.currency ?? sub.currency ?? 'usd').toUpperCase();

    await notifyRiskTransition(ctx.userId, previous, 'past_due', {
      plan: PLAN_DISPLAY_NAME[planKeyFor({ stripe_price_id: plan?.stripe_price_id ?? null, name: plan?.name ?? null })],
      price: subAmount ? `${subCurrency} ${(subAmount / 100).toFixed(2)} / ${sub.billing_interval ?? 'month'}` : null,
      amountDue: invoice.amount_due != null ? `${invoiceCurrency} ${(invoice.amount_due / 100).toFixed(2)}` : null,
      attemptCount:  invoice.attempt_count ?? null,
      // null once Stripe has exhausted its retry schedule — that is the last
      // moment a call can still save the subscription.
      nextAttemptAt: invoice.next_payment_attempt ?? null,
      invoiceUrl:    invoice.hosted_invoice_url ?? null,
    });
  }
  logger.warn(`webhook: invoice payment failed userId=${ctx.userId} invoiceId=${invoice.id}`);
}

// ── Subscription details (richer than status) ─────────────────────────────────

async function getSubscriptionDetails(
  userId: string,
  dbName: string,
): Promise<SubscriptionDetailsResult> {
  let sub = await subscriptionRepository.getSubscription(dbName, userId);

  // Self-heal: if the local DB has no live subscription (e.g. the user just
  // returned from checkout and the webhook hasn't landed yet, or an event was
  // missed), check Stripe directly and sync the result.
  const isLive = (s: typeof sub): boolean =>
    !!s && LIVE_SUBSCRIPTION_STATUSES.has(s.status);

  /**
   * A local row claiming a live status whose window has already closed.
   *
   * This is what a missed `customer.subscription.paused` looks like: the trial
   * ended at Stripe (subscription paused for want of a card) but our column
   * still reads `trialing`, so every guard keeps waving the user through. The
   * ordinary self-heal below can't catch it — the row *looks* live, so it never
   * runs — and nothing else would ever correct it.
   */
  const isStale =
    !!sub &&
    isLive(sub) &&
    ((sub.status === 'trialing' && !!sub.trial_end && sub.trial_end < nowUnix()) ||
      (!!sub.current_period_end && sub.current_period_end < nowUnix()));

  if (isStale && sub?.stripe_subscription_id?.startsWith('sub_')) {
    try {
      const fresh = await stripeClient.getSubscription(sub.stripe_subscription_id);
      if (fresh.status !== sub.status) {
        logger.info(
          `details: reconciling stale status for userId=${userId} local=${sub.status} stripe=${fresh.status}`,
        );
        await syncSubscriptionFromStripe({ userId, dbName }, fresh);
        sub = await subscriptionRepository.getSubscription(dbName, userId);
      }
    } catch (err) {
      logger.warn(`details: stale-status reconcile failed for userId=${userId}: ${String(err)}`);
    }
  }

  // Read once — the not-live self-heal and the card check below both need it.
  const stripeInfo = await subscriptionRepository.getUserStripeInfo(userId);

  if (!isLive(sub)) {
    if (stripeInfo?.stripe_id) {
      try {
        const stripeSubs = await stripeClient.listSubscriptions(stripeInfo.stripe_id);
        // Includes paused/past_due: a paused subscription is still the user's
        // subscription, and picking it up is what lets the billing page offer
        // "add a payment method" instead of a fresh Checkout.
        const live = stripeSubs
          .filter((s) => LIVE_SUBSCRIPTION_STATUSES.has(s.status))
          .sort((a, b) => b.created - a.created)[0];
        if (live) {
          logger.info(`details: syncing subscription ${live.id} from Stripe for userId=${userId} (webhook not yet processed)`);
          await syncSubscriptionFromStripe({ userId, dbName }, live);
          sub = await subscriptionRepository.getSubscription(dbName, userId);
        }
      } catch (err) {
        logger.warn(`details: Stripe fallback lookup failed for userId=${userId}: ${String(err)}`);
      }
    }
  }

  // The remaining reads are independent of each other, so they run together;
  // one after another they added a Stripe round trip (or two) plus three DB
  // queries to every billing-page load. All of them start after the Stripe sync
  // above, so user_data still carries the fresh stripe_status.
  const liveSub = sub && LIVE_SUBSCRIPTION_STATUSES.has(sub.status) ? sub : null;
  const [userData, paymentCard, pause, livePlan] = await Promise.all([
    getPublicUserData(userId),
    // Drives the "add your card" prompts — during a no-card trial the
    // subscription is live but has nothing Stripe could charge at trial end.
    // One read gives both whether there is a card and which one (shown on the page).
    stripeInfo?.stripe_id
      ? stripeClient.getDefaultCard(stripeInfo.stripe_id)
      : Promise.resolve(null),
    loadPauseState(userId, liveSub),
    liveSub ? subscriptionRepository.getPlanById(liveSub.plan_id) : Promise.resolve(null),
  ]);
  const hasPaymentMethod = paymentCard != null;

  const emptyResult: SubscriptionDetailsResult = {
    has_active_plan: false,
    pause,
    plan_key: null,
    is_legacy_plan: false,
    has_payment_method: hasPaymentMethod,
    payment_card: paymentCard,
    plan_id: null,
    plan_name: null,
    description: null,
    status: null,
    price: null,
    amount: null,
    currency: null,
    billing_interval: null,
    next_billing_date: null,
    cancel_at_period_end: false,
    user_data: userData,
    subscription_details: null,
  };

  if (!sub) return emptyResult;

  // Only a live subscription counts as an active plan (a scheduled cancel is
  // still live until the period actually ends)
  if (!LIVE_SUBSCRIPTION_STATUSES.has(sub.status)) {
    return emptyResult;
  }

  const plan = livePlan;

  // Tenant rows store the amount in cents (Stripe unit_amount)
  const amount = sub.amount !== null && sub.amount !== undefined ? Number(sub.amount) / 100 : null;
  const currency = (sub.currency ?? 'usd').toUpperCase();
  const price =
    amount !== null
      ? currency === 'USD' ? `$${amount.toFixed(2)}` : `${amount.toFixed(2)} ${currency}`
      : null;

  const nextBillingDate = sub.current_period_end
    ? new Date(sub.current_period_end * 1000).toISOString().slice(0, 10)
    : null;

  return {
    has_active_plan: true,
    pause,
    plan_key: planKeyFor(plan),
    // A retired package: a known price that the current registry doesn't sell.
    // Both guards matter — without the first, a subscription whose plan row is
    // missing a price would be mislabelled; without the second, an
    // unconfigured registry would flag every single subscriber as legacy.
    is_legacy_plan:
      !!plan?.stripe_price_id &&
      getEnvPlans().length > 0 &&
      !isEnvPlanPrice(plan.stripe_price_id),
    has_payment_method: hasPaymentMethod,
    payment_card: paymentCard,
    plan_id: plan?.stripe_price_id ?? null,
    plan_name: plan?.name ?? null,
    description: plan?.description ?? null,
    status: sub.status,
    price,
    amount,
    currency,
    billing_interval: sub.billing_interval ?? null,
    next_billing_date: nextBillingDate,
    cancel_at_period_end: Boolean(sub.cancel_at_period_end),
    user_data: userData,
    subscription_details: {
      id: sub.stripe_subscription_id,
      stripe_subscription_id: sub.stripe_subscription_id,
      status: sub.status,
      billing_interval: sub.billing_interval ?? null,
      current_period_start: sub.current_period_start ?? null,
      current_period_end: sub.current_period_end ?? null,
      trial_start: sub.trial_start ?? null,
      trial_end: sub.trial_end ?? null,
      canceled_at: sub.canceled_at ?? null,
      cancel_at_period_end: Boolean(sub.cancel_at_period_end),
      amount,
      currency,
    },
  };
}

// ── Upcoming invoice ──────────────────────────────────────────────────────────

async function getUpcomingInvoice(
  userId: string,
  dbName: string,
): Promise<Record<string, unknown>> {
  const stripeInfo = await subscriptionRepository.getUserStripeInfo(userId);
  if (!stripeInfo?.stripe_id) {
    throw Object.assign(new Error('No billing account found'), { statusCode: 404 });
  }
  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  return stripeClient.getUpcomingInvoice(
    stripeInfo.stripe_id,
    sub?.stripe_subscription_id ?? undefined,
  );
}

// ── Change plan ───────────────────────────────────────────────────────────────

async function changePlan(
  userId: string,
  dbName: string,
  body: ChangePlanRequest,
): Promise<void> {
  const priceId = body.new_plan_id || body.price_id || '';
  const envPlan = getEnvPlanByPriceId(priceId);
  if (!envPlan) {
    throw Object.assign(new Error('Invalid plan selected'), { statusCode: 400 });
  }

  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  if (!sub) throw Object.assign(new Error('No active subscription'), { statusCode: 404 });
  // `paused` and `past_due` are deliberately allowed. A subscriber whose trial
  // ended without a card is paused, and switching packages is exactly what they
  // need to do — most importantly the grandfathered cohort still on a retired
  // price, whose only other option would be resuming onto a package we no
  // longer sell. Stripe accepts a price change on a paused subscription; it
  // stays paused until a payment method appears (see the resume below).
  if (!LIVE_SUBSCRIPTION_STATUSES.has(sub.status)) {
    throw Object.assign(new Error('No active subscription to change'), { statusCode: 400 });
  }

  // Downgrades have to respect the marketplace allowance too — the connect-time
  // check in user-setting.service can't see this path, so without it a user
  // could move from Unlimited to Starter and keep five marketplaces running.
  const newLimit = getPlanLimits(envPlan.key).max_marketplaces;
  if (newLimit !== -1) {
    const connected = await userSettingRepository
      .countActiveAdvertisingMarketplaces(dbName)
      .catch(() => 0);
    if (connected > newLimit) {
      throw Object.assign(
        new Error(
          `You have ${connected} marketplaces connected, but the ${PLAN_DISPLAY_NAME[envPlan.key]} ` +
            `plan includes ${newLimit}. Disconnect ${connected - newLimit} before downgrading.`,
        ),
        { statusCode: 400, code: 'MARKETPLACE_LIMIT_EXCEEDED' },
      );
    }
  }

  // Switching monthly↔yearly resets the billing anchor, so without proration
  // the customer would pay the full new price with no credit for unused time.
  const intervalChanged = (sub.billing_interval ?? 'month') !== envPlan.interval;
  let updated = await stripeClient.updateSubscription(
    sub.stripe_subscription_id,
    priceId,
    intervalChanged || body.prorate !== false,
  );

  // A price change leaves a paused subscription paused. If the customer already
  // has a card on file, the pause has nothing left to wait for — resume so
  // picking a package actually restores access instead of silently leaving them
  // on the lockout screen.
  if (updated.status === 'paused') {
    const stripeInfo = await subscriptionRepository.getUserStripeInfo(userId);
    const hasCard = stripeInfo?.stripe_id
      ? await stripeClient.hasDefaultPaymentMethod(stripeInfo.stripe_id)
      : false;
    if (hasCard) {
      const r = await stripeClient.resumeAndCollect(sub.stripe_subscription_id);
      updated = r.subscription;
      if (r.resumed) {
        logger.info(`change-plan: resumed paused subscription userId=${userId} plan=${envPlan.key}`);
      } else {
        logger.warn(
          `change-plan: plan changed but subscription still paused userId=${userId} ` +
          `reason=${r.reason} invoice=${r.invoice_id} pay_url=${r.invoice_url ?? '-'}`,
        );
      }
    }
  }

  // Sync immediately so the client's follow-up details fetch reflects the new
  // plan without waiting for the customer.subscription.updated webhook.
  await syncSubscriptionFromStripe({ userId, dbName }, updated);
}

// ── Select plan (checkout session alias) ─────────────────────────────────────

async function selectPlan(
  userId: string,
  email: string,
  name: string,
  priceId: string,
  successUrl: string,
  cancelUrl: string,
  offerCode?: string | null,
): Promise<CheckoutSessionResult> {
  return createCheckoutSession(userId, email, name, priceId, successUrl, cancelUrl, offerCode);
}

// ── Check plan ID ─────────────────────────────────────────────────────────────

async function checkPlanId(
  priceId: string,
): Promise<{ exists: boolean; plan: SubscriptionPlan | null }> {
  await ensureDbPlans();
  const plan = await subscriptionRepository.getPlanByStripePrice(priceId);
  return { exists: !!plan, plan: plan ?? null };
}

// ── Checkout session lookup ───────────────────────────────────────────────────

/**
 * Confirms that a checkout session is real, finished, and belongs to the caller.
 *
 * The success page is a plain route, so anyone can type its URL with any session_id and
 * be shown "Payment Successful" — and, worse, fire the conversion pixel that sits on it.
 * A pixel that can be triggered by visiting a URL does not measure conversions, it
 * measures curiosity, so the page has to be able to tell a real return from Stripe apart
 * from a typed address.
 *
 * Ownership is the part that matters: retrieving the session alone only proves the id
 * exists somewhere in the Stripe account, which any of its sessions would. Comparing the
 * session's customer with this user's stripe_id is what ties it to the person looking at
 * the page.
 *
 * Returns a verdict rather than throwing, so the page can redirect quietly instead of
 * showing an error to someone who simply opened an old bookmark.
 */
async function verifyCheckoutSession(
  userId: string,
  sessionId: string,
): Promise<{
  verified: boolean;
  reason?: string;
  mode?: string;
  status?: string;
  /** Whether the browser should report this checkout to the ad platforms. */
  conversion?: boolean;
  value?: number;
  currency?: string;
  plan_key?: string | null;
}> {
  const session = await stripeClient.getCheckoutSession(sessionId).catch(() => null);
  if (!session) return { verified: false, reason: 'unknown_session' };

  // 'complete' covers both flows that land here: a subscription checkout and the
  // setup-mode session used to attach a card to an existing subscription.
  if (session.status !== 'complete') {
    return { verified: false, reason: 'incomplete', status: session.status ?? undefined };
  }

  const stripeInfo = await subscriptionRepository.getUserStripeInfo(userId);
  const customerId = typeof session.customer === 'string'
    ? session.customer
    : session.customer?.id ?? null;

  if (!stripeInfo?.stripe_id || !customerId || stripeInfo.stripe_id !== customerId) {
    return { verified: false, reason: 'not_yours' };
  }

  const conversion = await checkoutConversion(userId, session).catch((err: unknown) => {
    logger.warn(`verifyCheckoutSession: conversion lookup failed userId=${userId}: ${String(err)}`);
    return { conversion: false } as const;
  });

  return {
    verified: true,
    mode: session.mode ?? undefined,
    status: session.status ?? undefined,
    ...conversion,
  };
}

/**
 * Mirrors the webhook's rule for the browser copy of the card-added conversion:
 * every subscription checkout counts; a setup-mode card add counts only for a trial
 * (or a trial that paused), not for an active subscriber swapping cards.
 */
async function checkoutConversion(
  userId: string,
  session: Stripe.Checkout.Session,
): Promise<{ conversion: boolean; value?: number; currency?: string; plan_key?: string | null }> {
  const user = await userRepository.findById(userId);
  if (!user || !isTrackableUser(user)) return { conversion: false };

  let subscriptionId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id ?? null;
  if (!subscriptionId && session.mode === 'setup' && user.db_name) {
    subscriptionId = (await subscriptionRepository.getSubscription(user.db_name, userId))?.stripe_subscription_id ?? null;
  }
  const stripeSub = subscriptionId?.startsWith('sub_')
    ? await stripeClient.getSubscription(subscriptionId).catch(() => null)
    : null;

  let conversion = session.mode === 'subscription';
  if (session.mode === 'setup') {
    // The webhook may already have resumed a paused trial (now 'active'); its
    // freshly-claimed latch says this card add was the conversion.
    const claimedJustNow = !!user.tracked_card_at && nowUnix() - user.tracked_card_at < 15 * 60;
    conversion = stripeSub?.status === 'trialing' || stripeSub?.status === 'paused' || claimedJustNow;
  }

  const value = subscriptionValue(stripeSub);
  return conversion && value ? { conversion, ...value } : { conversion };
}

// ── Invoice list ──────────────────────────────────────────────────────────────

async function listInvoices(userId: string): Promise<Stripe.Invoice[]> {
  const stripeInfo = await subscriptionRepository.getUserStripeInfo(userId);
  if (!stripeInfo?.stripe_id) return [];
  return stripeClient.listInvoices(stripeInfo.stripe_id);
}

// ── Update payment method ─────────────────────────────────────────────────────

async function updatePaymentMethod(userId: string, paymentMethodId: string): Promise<void> {
  const stripeInfo = await subscriptionRepository.getUserStripeInfo(userId);
  if (!stripeInfo?.stripe_id) {
    throw Object.assign(new Error('No billing account found'), { statusCode: 404 });
  }
  await stripeClient.attachPaymentMethod(stripeInfo.stripe_id, paymentMethodId);
  // Lifecycle emails: a card may have completed "card on file + automation on".
  void lifecycleActivationService.activationChanged(userId);
}

// ── Add plan ──────────────────────────────────────────────────────────────────

async function addPlan(data: Parameters<typeof subscriptionRepository.insertPlan>[0]): Promise<void> {
  await subscriptionRepository.insertPlan(data);
}

export const subscriptionService = {
  getPlans,
  createCheckoutSession,
  createPaymentMethodSession,
  startTrialIfNoCardMode,
  provisionManagedProPlan,
  grantManagedPlan,
  revokeManagedPlan,
  adminCancelSubscription,
  createBillingPortalSession,
  getSubscriptionStatus,
  getSubscriptionDetails,
  getUsageSummary,
  getPlanCapabilities,
  getMarketplaceAllowance,
  assertCanConnectMarketplace,
  cancelSubscription,
  reactivateSubscription,
  pauseSubscription,
  resumePausedSubscription,
  payToResume,
  handleWebhook,
  getUpcomingInvoice,
  changePlan,
  selectPlan,
  checkPlanId,
  verifyCheckoutSession,
  listInvoices,
  updatePaymentMethod,
  addPlan,
};
