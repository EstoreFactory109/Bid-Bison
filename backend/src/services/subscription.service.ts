import { stripeClient } from '../lib/stripe.client.js';
import { subscriptionRepository } from '../repositories/subscription.repository.js';
import { normalizePlanName, getPlanModules, getPlanFeatures, getPlanLimits } from '../utils/plan-access.util.js';
import { buildUsageSummary, dailyWindow, nowUnix } from '../utils/usage-metering.util.js';
import { logger } from '../utils/logger.js';
import type Stripe from 'stripe';
import type {
  PlanName,
  SubscriptionStatus,
  BillingInterval,
  CheckoutSessionResult,
  BillingPortalResult,
  SubscriptionStatusResult,
  UsageSummaryResult,
  PlanCapabilitiesResult,
  SubscriptionPlan,
  SubscriptionDetailsResult,
  SelectPlanRequest,
  ChangePlanRequest,
} from '../types/advertising.types.js';
import type { RawUsageRow } from '../utils/usage-metering.util.js';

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

// ── Plans ─────────────────────────────────────────────────────────────────────

async function getPlans(): Promise<SubscriptionPlan[]> {
  return subscriptionRepository.getPlans();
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

  // Resolve trial days from plan record
  const plan = await subscriptionRepository.getPlanByStripePrice(priceId);

  const session = await stripeClient.createCheckoutSession({
    customerId: stripeCustomerId,
    priceId,
    successUrl,
    cancelUrl,
    trialPeriodDays: plan?.trial_period_days ?? 0,
  });

  return { url: session.url ?? '', session_id: session.id };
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
): Promise<void> {
  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  if (!sub) throw Object.assign(new Error('No active subscription'), { statusCode: 404 });
  if (sub.status === 'canceled') {
    throw Object.assign(new Error('Subscription is already cancelled'), { statusCode: 400 });
  }

  await stripeClient.cancelSubscription(sub.stripe_subscription_id, atPeriodEnd);

  if (atPeriodEnd) {
    await subscriptionRepository.updateSubscriptionStatus(
      dbName,
      sub.stripe_subscription_id,
      sub.status,
      { cancel_at_period_end: true, canceled_at: nowUnix() },
    );
  } else {
    await subscriptionRepository.updateSubscriptionStatus(
      dbName,
      sub.stripe_subscription_id,
      'canceled',
      { cancel_at_period_end: false, canceled_at: nowUnix() },
    );
    await subscriptionRepository.updateUserStripeStatus(userId, 'canceled');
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
  logger.info(`webhook: checkout completed userId=${ctx.userId} subscriptionId=${subscriptionId}`);
}

async function handleSubscriptionUpsert(stripeSub: Stripe.Subscription): Promise<void> {
  const customerId = stripeSub.customer as string;
  const ctx = await resolveUserByCustomer(customerId);
  if (!ctx) {
    logger.warn(`webhook subscription upsert: no user found for customer=${customerId}`);
    return;
  }

  const priceId = stripeSub.items.data[0]?.price?.id ?? '';
  const plan = await subscriptionRepository.getPlanByStripePrice(priceId);
  const planId = plan?.id ?? 1;

  const status = stripeSub.status as SubscriptionStatus;
  const interval = (stripeSub.items.data[0]?.price?.recurring?.interval ?? 'month') as BillingInterval;

  const periodStart = stripeSub.billing_cycle_anchor;
  const periodEnd = computeNextPeriod(periodStart, interval);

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
    amount: String(stripeSub.items.data[0]?.price?.unit_amount ?? 0),
    currency: stripeSub.currency,
  });

  await subscriptionRepository.updateUserStripeStatus(ctx.userId, status);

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
  await subscriptionRepository.updateUserStripeStatus(ctx.userId, 'canceled');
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
  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  if (!sub) {
    return {
      subscription_id: null,
      customer_id: null,
      status: null,
      plan_name: null,
      current_period_start: null,
      current_period_end: null,
      trial_start: null,
      trial_end: null,
      cancel_at_period_end: false,
      amount: null,
      currency: null,
    };
  }
  const plan = await subscriptionRepository.getPlanById(sub.plan_id);
  return {
    subscription_id: sub.stripe_subscription_id,
    customer_id: sub.stripe_customer_id,
    status: sub.status,
    plan_name: normalizePlanName(plan?.name),
    current_period_start: sub.current_period_start,
    current_period_end: sub.current_period_end,
    trial_start: sub.trial_start ?? null,
    trial_end: sub.trial_end ?? null,
    cancel_at_period_end: Boolean(sub.cancel_at_period_end),
    amount: sub.amount ? Number(sub.amount) : null,
    currency: sub.currency,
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
  const sub = await subscriptionRepository.getSubscription(dbName, userId);
  if (!sub) throw Object.assign(new Error('No active subscription'), { statusCode: 404 });
  await stripeClient.updateSubscription(sub.stripe_subscription_id, body.price_id);
}

// ── Select plan (checkout session alias) ─────────────────────────────────────

async function selectPlan(
  userId: string,
  email: string,
  name: string,
  body: SelectPlanRequest,
): Promise<CheckoutSessionResult> {
  return createCheckoutSession(userId, email, name, body.price_id, body.success_url, body.cancel_url);
}

// ── Check plan ID ─────────────────────────────────────────────────────────────

async function checkPlanId(
  priceId: string,
): Promise<{ exists: boolean; plan: SubscriptionPlan | null }> {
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
