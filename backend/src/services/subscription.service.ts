import { stripeClient } from '../lib/stripe.client.js';
import { getEnvPlanByPriceId, getEnvPlans, getFormattedPlans, ensureDbPlans } from '../lib/stripe-plans.js';
import { subscriptionRepository } from '../repositories/subscription.repository.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { normalizePlanName, getPlanModules, getPlanFeatures, getPlanLimits } from '../utils/plan-access.util.js';
import { buildUsageSummary, dailyWindow, nowUnix } from '../utils/usage-metering.util.js';
import { toPublic } from './auth.service.js';
import { logger } from '../utils/logger.js';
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
} from '../types/advertising.types.js';
import type { RawUsageRow } from '../utils/usage-metering.util.js';

// Free-trial length (days) applied to every plan when the admin "collect card"
// toggle is OFF — i.e. the no-credit-card launch offer (3 months).
const LAUNCH_OFFER_TRIAL_DAYS = 90;

// Compute the end of a billing period from anchor timestamp + interval
function computeNextPeriod(anchor: number, interval: BillingInterval): number {
  const d = new Date(anchor * 1000);
  if (interval === 'year') {
    d.setFullYear(d.getFullYear() + 1);
  } else {
    d.setMonth(d.getMonth() + 1);
  }
  return Math.floor(d.getTime() / 1000);
}

/**
 * Map a Stripe subscription to the simplified `users.stripe_status` value:
 *  - purchased (active or trialing)      → 'active'
 *  - cancellation scheduled (period end) → 'canceling'
 *  - ended / immediately cancelled       → 'inactive'
 *  - payment problems                    → 'past_due'
 */
function mapUserStripeStatus(stripeSub: Pick<Stripe.Subscription, 'status' | 'cancel_at_period_end'>): string {
  if (stripeSub.cancel_at_period_end && (stripeSub.status === 'active' || stripeSub.status === 'trialing')) {
    return 'canceling';
  }
  switch (stripeSub.status) {
    case 'active':
    case 'trialing':
      return 'active';
    case 'canceled':
    case 'incomplete_expired':
      return 'inactive';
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
  // Mirror the env-defined PRO / MANAGEMENT plans into the DB (idempotent),
  // then serve them with live Stripe pricing.
  await ensureDbPlans();
  return getFormattedPlans();
}

// ── Checkout ──────────────────────────────────────────────────────────────────

async function createCheckoutSession(
  userId: string,
  email: string,
  name: string,
  priceId: string,
  successUrl: string,
  cancelUrl: string,
): Promise<CheckoutSessionResult> {
  // Only the env-defined packages (PRO / MANAGEMENT) are purchasable
  const envPlan = getEnvPlanByPriceId(priceId);
  if (!envPlan) {
    throw Object.assign(new Error('Invalid plan selected'), { statusCode: 400 });
  }

  // Keep the DB plan mirror fresh so webhook FK lookups resolve
  await ensureDbPlans();

  // Guard against double subscriptions
  const userRow = await subscriptionRepository.getUserRow(userId);
  const dbName = (userRow?.['db_name'] as string | null) ?? null;
  if (dbName) {
    const existing = await subscriptionRepository.getSubscription(dbName, userId);
    if (existing && (existing.status === 'active' || existing.status === 'trialing')) {
      throw Object.assign(
        new Error('You already have an active subscription. Use change plan instead.'),
        { statusCode: 400 },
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

  // Admin-controlled global toggle (master DB). When ON (default) the card is
  // collected at checkout and the trial follows the env plan definition
  // (PRO = 14, MANAGEMENT = 0). When OFF — the no-card launch offer — no card
  // is collected and every plan gets the LAUNCH_OFFER_TRIAL_DAYS free trial.
  const collectCard = await appSettingsRepository.getStripeCollectCard();
  const trialPeriodDays = collectCard ? envPlan.trialPeriodDays : LAUNCH_OFFER_TRIAL_DAYS;

  const session = await stripeClient.createCheckoutSession({
    customerId: stripeCustomerId,
    priceId,
    successUrl,
    cancelUrl,
    trialPeriodDays,
    collectCard,
  });

  return { url: session.url ?? '', session_id: session.id };
}

// ── Launch offer: auto-start a no-card trial at signup ─────────────────────────

/**
 * When the admin "collect card at checkout" toggle is OFF, start a 90-day
 * no-card trial for a freshly signed-up user so they land in the app already
 * trialing — no Checkout, no card.
 *
 * No-op (and never throws to the caller's flow) when:
 *   - the toggle is ON (normal paid flow — user subscribes via Checkout),
 *   - no Pro plan is configured,
 *   - the user already has a live (active/trialing) subscription.
 *
 * Returns true if a trial was started, false otherwise.
 */
async function startLaunchTrialIfEnabled(
  userId: string,
  dbName: string,
  email: string,
  name: string,
): Promise<boolean> {
  const collectCard = await appSettingsRepository.getStripeCollectCard();
  if (collectCard) return false; // normal flow — nothing to auto-provision

  // Use the Pro plan for the launch trial (fall back to the first env plan).
  const envPlans = getEnvPlans();
  const plan = envPlans.find((p) => p.key === 'pro') ?? envPlans[0];
  if (!plan) {
    logger.warn('launch-trial: no env plan configured — skipping auto-trial');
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

  const stripeSub = await stripeClient.createTrialSubscription(
    stripeCustomerId,
    plan.priceId,
    LAUNCH_OFFER_TRIAL_DAYS,
  );

  await syncSubscriptionFromStripe({ userId, dbName }, stripeSub);
  logger.info(`launch-trial: started ${LAUNCH_OFFER_TRIAL_DAYS}-day no-card trial userId=${userId} plan=${plan.key}`);
  return true;
}

// ── Managed Pro plan (agency-created clients — no Stripe) ──────────────────────

/**
 * Provision an internal Pro subscription for an agency-created client.
 *
 * Agency billing is handled externally, so clients never go through Stripe
 * Checkout. This writes a self-managed Pro `user_subscriptions` row directly
 * into the client's tenant DB (so `getPlanCapabilities` returns Pro) and marks
 * the master `users.stripe_status` = 'active' (so the frontend gate passes).
 *
 * Idempotent and non-fatal: if no Pro plan is configured or the tenant DB is
 * missing, the account is still marked active (capabilities degrade to basic)
 * and the caller's flow is never blocked.
 */
async function provisionManagedProPlan(userId: string): Promise<void> {
  // Always mark active so the client can use the app immediately.
  await subscriptionRepository.updateUserStripeStatus(userId, 'active');

  const userRow = await subscriptionRepository.getUserRow(userId);
  const dbName = (userRow?.['db_name'] as string | null) ?? null;
  if (!dbName) {
    logger.warn(`managed-pro: no db_name for userId=${userId} — marked active only`);
    return;
  }

  await ensureDbPlans();
  const envPlans = getEnvPlans();
  const plan = envPlans.find((p) => p.key === 'pro') ?? envPlans[0];
  if (!plan) {
    logger.warn('managed-pro: no env plan configured — marked active only');
    return;
  }
  const dbPlan = await subscriptionRepository.getPlanByStripePrice(plan.priceId);
  const planId = dbPlan?.id ?? 1;

  // Don't double-provision an already-live subscription.
  const existing = await subscriptionRepository.getSubscription(dbName, userId);
  if (existing && (existing.status === 'active' || existing.status === 'trialing')) {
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
    metadata: JSON.stringify({ managed: true, source: 'agency' }),
  });

  // Seed usage rows for the Pro limits so metering works from day one.
  const planName = normalizePlanName(dbPlan?.name ?? 'pro');
  const limits = getPlanLimits(planName);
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

  logger.info(`managed-pro: provisioned internal Pro plan for userId=${userId} plan=${plan.key}`);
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
  const planName = normalizePlanName(plan?.name);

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
  let planName: PlanName = 'basic';

  if (sub) {
    const plan = await subscriptionRepository.getPlanById(sub.plan_id);
    planName = normalizePlanName(plan?.name);
  }

  return {
    plan: planName,
    modules: getPlanModules(planName),
    features: getPlanFeatures(planName),
    limits: getPlanLimits(planName),
  };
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

  await stripeClient.cancelSubscription(sub.stripe_subscription_id, atPeriodEnd);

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

  return { user_data: await getPublicUserData(userId) };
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
      case 'invoice.payment_succeeded':
        await handleInvoicePaid(event.data.object as Stripe.Invoice);
        break;
      case 'invoice.payment_failed':
        await handleInvoiceFailed(event.data.object as Stripe.Invoice);
        break;
      default:
        logger.info(`webhook: unhandled event type ${event.type}`);
    }
  } catch (err) {
    logger.error(`webhook: handler failed for ${event.type}: ${String(err)}`);
    // Re-throw so Stripe retries (non-2xx)
    throw err;
  }
}

// ── Webhook sub-handlers ──────────────────────────────────────────────────────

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
  const subscriptionId = session.subscription as string | null;
  if (!customerId || !subscriptionId) return;

  const ctx = await resolveUserByCustomer(customerId);
  if (!ctx) {
    logger.warn(`webhook checkout.session.completed: no user found for customer=${customerId}`);
    return;
  }

  // Update stripe_status from session
  await subscriptionRepository.updateUserStripeInfo(ctx.userId, customerId, 'active');

  // Sync the full subscription right away rather than waiting for the
  // customer.subscription.created event (also covers a missed event)
  try {
    const stripeSub = await stripeClient.getSubscription(subscriptionId);
    await syncSubscriptionFromStripe(ctx, stripeSub);
  } catch (err) {
    logger.warn(`webhook checkout.session.completed: subscription sync failed (will rely on subscription.created): ${String(err)}`);
  }

  logger.info(`webhook: checkout completed userId=${ctx.userId} subscriptionId=${subscriptionId}`);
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
  const planId = plan?.id ?? 1;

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

  // Simplified status on the main users table: purchase (active OR trialing)
  // → 'active'; scheduled cancel → 'canceling'; ended → 'inactive'.
  await subscriptionRepository.updateUserStripeStatus(ctx.userId, mapUserStripeStatus(stripeSub));

  // Seed initial usage rows for the new plan
  if (plan) {
    const planName = normalizePlanName(plan.name);
    const limits = getPlanLimits(planName);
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
  logger.info(`webhook: subscription deleted userId=${ctx.userId}`);
}

async function handleSubscriptionStatusChange(
  stripeSub: Stripe.Subscription,
  status: SubscriptionStatus,
): Promise<void> {
  const customerId = stripeSub.customer as string;
  const ctx = await resolveUserByCustomer(customerId);
  if (!ctx) return;

  await subscriptionRepository.updateSubscriptionStatus(ctx.dbName, stripeSub.id, status);
  await subscriptionRepository.updateUserStripeStatus(ctx.userId, status);
  logger.info(`webhook: subscription status changed to ${status} userId=${ctx.userId}`);
}

async function handleInvoicePaid(invoice: Stripe.Invoice): Promise<void> {
  const customerId = invoice.customer as string;
  const ctx = await resolveUserByCustomer(customerId);
  if (!ctx) return;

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
}

async function handleInvoiceFailed(invoice: Stripe.Invoice): Promise<void> {
  const customerId = invoice.customer as string;
  const ctx = await resolveUserByCustomer(customerId);
  if (!ctx) return;

  const sub = await subscriptionRepository.getSubscription(ctx.dbName, ctx.userId);
  if (sub) {
    await subscriptionRepository.updateSubscriptionStatus(ctx.dbName, sub.stripe_subscription_id, 'past_due');
    await subscriptionRepository.updateUserStripeStatus(ctx.userId, 'past_due');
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
    !!s && (s.status === 'active' || s.status === 'trialing' || s.status === 'past_due');
  if (!isLive(sub)) {
    const stripeInfo = await subscriptionRepository.getUserStripeInfo(userId);
    if (stripeInfo?.stripe_id) {
      try {
        const stripeSubs = await stripeClient.listSubscriptions(stripeInfo.stripe_id);
        const live = stripeSubs
          .filter((s) => s.status === 'active' || s.status === 'trialing')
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

  // Fetched after the Stripe sync so user_data carries the fresh stripe_status
  const userData = await getPublicUserData(userId);

  const emptyResult: SubscriptionDetailsResult = {
    has_active_plan: false,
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
  if (sub.status !== 'active' && sub.status !== 'trialing' && sub.status !== 'past_due') {
    return emptyResult;
  }

  const plan = await subscriptionRepository.getPlanById(sub.plan_id);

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
  if (sub.status !== 'active' && sub.status !== 'trialing') {
    throw Object.assign(new Error('No active subscription to change'), { statusCode: 400 });
  }

  const updated = await stripeClient.updateSubscription(
    sub.stripe_subscription_id,
    priceId,
    body.prorate !== false,
  );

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
): Promise<CheckoutSessionResult> {
  return createCheckoutSession(userId, email, name, priceId, successUrl, cancelUrl);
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

async function checkoutSuccess(
  sessionId: string,
): Promise<Record<string, unknown>> {
  const session = await stripeClient.getCheckoutSession(sessionId);
  return {
    session_id: session.id,
    payment_status: session.payment_status,
    customer: session.customer,
    subscription: session.subscription,
    status: session.status,
  };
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
}

// ── Add plan ──────────────────────────────────────────────────────────────────

async function addPlan(data: Parameters<typeof subscriptionRepository.insertPlan>[0]): Promise<void> {
  await subscriptionRepository.insertPlan(data);
}

export const subscriptionService = {
  getPlans,
  createCheckoutSession,
  startLaunchTrialIfEnabled,
  provisionManagedProPlan,
  createBillingPortalSession,
  getSubscriptionStatus,
  getSubscriptionDetails,
  getUsageSummary,
  getPlanCapabilities,
  cancelSubscription,
  reactivateSubscription,
  handleWebhook,
  getUpcomingInvoice,
  changePlan,
  selectPlan,
  checkPlanId,
  checkoutSuccess,
  listInvoices,
  updatePaymentMethod,
  addPlan,
};
