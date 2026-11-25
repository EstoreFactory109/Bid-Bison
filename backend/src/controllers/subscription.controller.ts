import type { Request, Response } from 'express';
import { subscriptionService } from '../services/subscription.service.js';
import { subscriptionRepository } from '../repositories/subscription.repository.js';
import { db } from '../config/db.js';
import { users } from '../db/schema.js';
import { eq } from 'drizzle-orm';
import { logger } from '../utils/logger.js';
import { parseUserId } from '../lib/user-id.js';
import { normalizeOfferCode, publicOffer, resolveOffer } from '../lib/stripe-offers.js';
import type {
  CreateCheckoutSessionRequest,
  CreateBillingPortalRequest,
  CancelSubscriptionRequest,
  ChangePlanRequest,
  SelectPlanRequest,
} from '../types/advertising.types.js';

async function getUserDbName(userId: string | number): Promise<string | null> {
  const id = parseUserId(userId);
  if (id === null) return null;
  const rows = await db
    .select({ db_name: users.db_name })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  return rows[0]?.db_name ?? null;
}

function serviceError(res: Response, err: unknown): void {
  const e = err as { statusCode?: number; message?: string; code?: unknown };
  const status = e.statusCode ?? 500;
  const message = e.message ?? 'Internal server error';
  // Machine-readable codes are ours (e.g. PAUSE_LIMIT_REACHED); never echo a driver's.
  const code = status < 500 && typeof e.code === 'string' ? e.code : undefined;
  res.status(status).json(code ? { message, code } : { message });
}

const FRONTEND_FALLBACK_URL = 'https://members.bidbison.com';

/** Base URL of the requesting frontend (for Stripe Checkout redirects). */
function frontendBaseUrl(req: Request): string {
  const origin = req.headers.origin;
  if (origin) return origin.replace(/\/$/, '');
  const referer = req.headers.referer;
  if (referer) {
    try {
      return new URL(referer).origin;
    } catch {
      /* fall through */
    }
  }
  return FRONTEND_FALLBACK_URL;
}

export const subscriptionController = {
  async getPlans(req: Request, res: Response): Promise<void> {
    try {
      const plans = await subscriptionService.getPlans();
      // Bare array — the React client expects the response body itself to be
      // the plan list (legacy PHP contract)
      res.json(plans);
    } catch (err) {
      serviceError(res, err);
    }
  },

  /**
   * Public, display-only: is this link offer (`?offer=BISON50`) live, and what does
   * it give? Lets the plan cards show the discounted monthly price. Applying it is
   * decided again at checkout, so this answer grants nothing by itself.
   */
  async getOffer(req: Request, res: Response): Promise<void> {
    try {
      const offer = await resolveOffer(req.query['code']);
      res.json({ data: publicOffer(offer) });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async createCheckout(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const email = req.user!.email;
      const body = req.body as CreateCheckoutSessionRequest;

      if (!body.price_id || !body.success_url || !body.cancel_url) {
        res.status(400).json({ message: 'price_id, success_url, cancel_url are required' });
        return;
      }

      const id = parseUserId(userId);
      if (!id) {
        res.status(401).json({ message: 'Invalid user' });
        return;
      }
      // Fetch name from DB for Stripe customer
      const rows = await db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, id))
        .limit(1);
      const name = rows[0]?.name ?? email;

      const result = await subscriptionService.createCheckoutSession(
        userId,
        email,
        name,
        body.price_id,
        body.success_url,
        body.cancel_url,
        normalizeOfferCode(body.offer_code),
      );
      res.json({ data: result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  /**
   * Start a `setup`-mode Checkout so the user can attach a card to the
   * subscription they already have. This is how a no-card trialist (or a paused,
   * trial-expired account) gets back to a chargeable state — `createCheckout`
   * refuses outright when a live subscription exists.
   */
  async createPaymentMethodSession(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const email = req.user!.email;
      const body = (req.body ?? {}) as { success_url?: string; cancel_url?: string };

      const id = parseUserId(userId);
      if (!id) {
        res.status(401).json({ message: 'Invalid user' });
        return;
      }
      const rows = await db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, id))
        .limit(1);
      const name = rows[0]?.name ?? email;

      const base = frontendBaseUrl(req);
      const result = await subscriptionService.createPaymentMethodSession(
        userId,
        email,
        name,
        body.success_url || `${base}/subscription/checkout-success?session_id={CHECKOUT_SESSION_ID}`,
        body.cancel_url || `${base}/subscription/checkout-cancel`,
      );
      res.json({ data: result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async createBillingPortal(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const body = req.body as CreateBillingPortalRequest;

      if (!body.return_url) {
        res.status(400).json({ message: 'return_url is required' });
        return;
      }

      const result = await subscriptionService.createBillingPortalSession(userId, body.return_url);
      res.json({ data: result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async getStatus(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const dbName = await getUserDbName(userId);
      if (!dbName) {
        res.status(404).json({ message: 'User database not provisioned' });
        return;
      }
      const result = await subscriptionService.getSubscriptionStatus(userId, dbName);
      res.json({ data: result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async getUsage(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const dbName = await getUserDbName(userId);
      if (!dbName) {
        res.status(404).json({ message: 'User database not provisioned' });
        return;
      }
      const result = await subscriptionService.getUsageSummary(userId, dbName);
      res.json({ data: result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async getCapabilities(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const dbName = await getUserDbName(userId);
      if (!dbName) {
        res.status(404).json({ message: 'User database not provisioned' });
        return;
      }
      const result = await subscriptionService.getPlanCapabilities(userId, dbName);
      res.json({ data: result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async cancel(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const dbName = await getUserDbName(userId);
      if (!dbName) {
        res.status(404).json({ message: 'User database not provisioned' });
        return;
      }
      const body = req.body as CancelSubscriptionRequest;
      // Client sends `cancel_at_period_end`; legacy API callers `at_period_end`.
      // Default is true (keep access until the paid period ends).
      const atPeriodEnd = (body.cancel_at_period_end ?? body.at_period_end) !== false;
      const result = await subscriptionService.cancelSubscription(userId, dbName, atPeriodEnd, body.reason);
      // user_data carries the fresh stripe_status back into the client's localStorage
      res.json({
        status: true,
        message: 'Subscription cancelled successfully',
        user_data: result.user_data,
      });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async pause(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const dbName = await getUserDbName(userId);
      if (!dbName) {
        res.status(404).json({ message: 'User database not provisioned' });
        return;
      }
      const body = (req.body ?? {}) as { days?: unknown; reason?: unknown };
      const result = await subscriptionService.pauseSubscription(
        userId,
        dbName,
        Number(body.days),
        typeof body.reason === 'string' ? body.reason.slice(0, 255) : undefined,
      );
      res.json({
        status: true,
        message: 'Subscription paused',
        user_data: result.user_data,
        paused_until: result.paused_until,
      });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async resumePause(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const dbName = await getUserDbName(userId);
      if (!dbName) {
        res.status(404).json({ message: 'User database not provisioned' });
        return;
      }
      const result = await subscriptionService.resumePausedSubscription(userId, dbName);
      res.json({ status: true, message: 'Subscription resumed', user_data: result.user_data });
    } catch (err) {
      serviceError(res, err);
    }
  },

  /** POST /subscription/pay-to-resume : retry the first payment of a trial-ended pause with the card on file. */
  async payToResume(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const dbName = await getUserDbName(userId);
      if (!dbName) {
        res.status(404).json({ message: 'User database not provisioned' });
        return;
      }
      const result = await subscriptionService.payToResume(userId, dbName);
      res.json({ data: result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async reactivate(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const dbName = await getUserDbName(userId);
      if (!dbName) {
        res.status(404).json({ message: 'User database not provisioned' });
        return;
      }
      await subscriptionService.reactivateSubscription(userId, dbName);
      res.json({ message: 'Subscription reactivated successfully' });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async webhook(req: Request, res: Response): Promise<void> {
    const signature = req.headers['stripe-signature'] as string;
    if (!signature) {
      res.status(400).json({ message: 'Missing Stripe-Signature header' });
      return;
    }
    try {
      await subscriptionService.handleWebhook(req.body as Buffer, signature);
      res.json({ received: true });
    } catch (err) {
      const e = err as { statusCode?: number; message?: string };
      const status = e.statusCode ?? 500;
      res.status(status).json({ message: e.message ?? 'Webhook handling failed' });
    }
  },

  async getDetails(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const dbName = await getUserDbName(userId);
      if (!dbName) { res.status(404).json({ message: 'User database not provisioned' }); return; }
      const result = await subscriptionService.getSubscriptionDetails(userId, dbName);
      // Top-level body — the client reads body.has_active_plan / body.user_data;
      // note body.status is the SUBSCRIPTION status (displayed as a badge)
      res.json({ message: 'Subscription details retrieved', ...result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async getUpcomingInvoice(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const dbName = await getUserDbName(userId);
      if (!dbName) { res.status(404).json({ message: 'User database not provisioned' }); return; }
      const result = await subscriptionService.getUpcomingInvoice(userId, dbName);
      res.json({ data: result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async changePlan(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const dbName = await getUserDbName(userId);
      if (!dbName) { res.status(404).json({ message: 'User database not provisioned' }); return; }
      const body = req.body as ChangePlanRequest;
      // Client sends `new_plan_id`; API callers may send `price_id`
      if (!body.new_plan_id && !body.price_id) {
        res.status(400).json({ message: 'new_plan_id (or price_id) is required' });
        return;
      }
      await subscriptionService.changePlan(userId, dbName, body);
      res.json({ status: true, message: 'Plan changed successfully' });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async selectPlan(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const email = req.user!.email;
      const body = req.body as SelectPlanRequest;

      // The React client sends `plan_id`; API callers may send `price_id`
      const priceId = body.plan_id || body.price_id;
      if (!priceId) {
        res.status(400).json({ message: 'plan_id (or price_id) is required' });
        return;
      }

      // Redirect URLs default to the requesting frontend's checkout pages
      const base = frontendBaseUrl(req);
      const successUrl =
        body.success_url ?? `${base}/subscription/checkout-success?session_id={CHECKOUT_SESSION_ID}`;
      const cancelUrl = body.cancel_url ?? `${base}/subscription/checkout-cancel`;

      const id = parseUserId(userId);
      if (!id) {
        res.status(401).json({ message: 'Invalid user' });
        return;
      }
      const rows = await db.select({ name: users.name }).from(users).where(eq(users.id, id)).limit(1);
      const name = rows[0]?.name ?? email;
      const result = await subscriptionService.selectPlan(
        userId, email, name, priceId, successUrl, cancelUrl, normalizeOfferCode(body.offer_code),
      );
      // Top-level checkout_url — the client redirects to body.checkout_url
      res.json({
        status: true,
        message: 'Checkout session created successfully',
        checkout_url: result.url,
        session_id: result.session_id,
      });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async checkPlanId(req: Request, res: Response): Promise<void> {
    try {
      const { price_id } = req.query as { price_id?: string };
      if (!price_id) { res.status(400).json({ message: 'price_id is required' }); return; }
      const result = await subscriptionService.checkPlanId(price_id);
      res.json({ data: result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  /**
   * Answers whether this user really just completed this checkout session.
   *
   * The success page calls it before showing anything or reporting a conversion. It used
   * to return the raw Stripe session to anyone who asked, unauthenticated -- which both
   * leaked session detail and let the page be faked by typing its URL.
   */
  async checkoutSuccess(req: Request, res: Response): Promise<void> {
    try {
      const { session_id } = req.query as { session_id?: string };
      if (!session_id) { res.status(400).json({ message: 'session_id is required' }); return; }
      const result = await subscriptionService.verifyCheckoutSession(req.user!.id, session_id);
      res.json({ data: result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async checkoutCancel(_req: Request, res: Response): Promise<void> {
    res.json({ message: 'Checkout cancelled' });
  },

  async listInvoices(req: Request, res: Response): Promise<void> {
    try {
      const result = await subscriptionService.listInvoices(req.user!.id);
      res.json({ data: result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async updatePaymentMethod(req: Request, res: Response): Promise<void> {
    try {
      const { payment_method_id } = req.body as { payment_method_id?: string };
      if (!payment_method_id) {
        res.status(400).json({ message: 'payment_method_id is required' });
        return;
      }
      await subscriptionService.updatePaymentMethod(req.user!.id, payment_method_id);
      res.json({ message: 'Payment method updated successfully' });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async addPlan(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as { name?: string } & Record<string, unknown>;
      if (!body.name) {
        res.status(400).json({ message: 'name is required' });
        return;
      }
      await subscriptionService.addPlan({
        name: body.name,
        stripe_price_id: (body['stripe_price_id'] as string | undefined) ?? null,
        stripe_product_id: (body['stripe_product_id'] as string | undefined) ?? null,
        description: (body['description'] as string | undefined) ?? null,
        price_monthly: (body['price_monthly'] as string | undefined) ?? null,
        price_yearly: (body['price_yearly'] as string | undefined) ?? null,
        currency: (body['currency'] as string | undefined) ?? 'USD',
        billing_interval: (body['billing_interval'] as string | undefined) ?? null,
        trial_period_days: Number(body['trial_period_days'] ?? 0),
        features: (body['features'] as string | undefined) ?? null,
        max_users: Number(body['max_users'] ?? 1),
        max_projects: Number(body['max_projects'] ?? 10),
        is_active: body['is_active'] !== false,
        sort_order: Number(body['sort_order'] ?? 0),
      });
      res.status(201).json({ message: 'Plan created successfully' });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async test(_req: Request, res: Response): Promise<void> {
    res.json({ message: 'Subscription service is running.', timestamp: Date.now() });
  },

  async testStatusMapping(_req: Request, res: Response): Promise<void> {
    res.json({
      statuses: ['incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused'],
      mapping: {
        active: 'active',
        trialing: 'active',
        past_due: 'past_due',
        canceled: 'canceled',
        unpaid: 'past_due',
        incomplete: 'incomplete',
        incomplete_expired: 'inactive',
        paused: 'paused',
      },
    });
  },

  async devTestWebhook(req: Request, res: Response): Promise<void> {
    const eventType = (req.query as { type?: string }).type ?? 'test.event';
    logger.info(`dev webhook test: event=${eventType}`);
    res.json({ received: true, event_type: eventType, note: 'dev endpoint for webhook diagnostics' });
  },

  async devCheckWebhookLogs(_req: Request, res: Response): Promise<void> {
    res.json({ logs: [], note: 'Webhook logs are not persisted in memory. Check server logs.' });
  },

  async devTestStripeStatusUpdate(req: Request, res: Response): Promise<void> {
    try {
      const { user_id, status } = req.query as { user_id?: string; status?: string };
      if (!user_id || !status) {
        res.status(400).json({ message: 'user_id and status are required' });
        return;
      }
      await subscriptionRepository.updateUserStripeStatus(user_id, status);
      res.json({ message: `Status updated to ${status} for user ${user_id}` });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async devViewWebhookLogs(_req: Request, res: Response): Promise<void> {
    res.json({ logs: [], note: 'Webhook logs are not persisted in memory. Check server logs.' });
  },

  async devTestLogging(_req: Request, res: Response): Promise<void> {
    logger.info('dev test-logging: endpoint hit');
    res.json({ message: 'Logger test complete. Check server logs.' });
  },

  async devTestWebhookNoSig(req: Request, res: Response): Promise<void> {
    const event = req.body as { type?: string; id?: string };
    logger.info(`dev test-webhook-no-sig: type=${event.type ?? 'unknown'} id=${event.id ?? 'none'}`);
    res.json({ received: true, event_type: event.type ?? 'unknown', note: 'dev endpoint - no signature required' });
  },

  async devCheckDbEntries(req: Request, res: Response): Promise<void> {
    try {
      const stripeInfo = await subscriptionRepository.getUserStripeInfo(req.user!.id);
      res.json({ stripe_info: stripeInfo });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async devCreateStripeTable(_req: Request, res: Response): Promise<void> {
    res.json({ message: 'Stripe-related tables are managed by migrations. No action required.' });
  },

  async devCheckUserDb(req: Request, res: Response): Promise<void> {
    try {
      const dbName = await getUserDbName(req.user!.id);
      res.json({ user_id: req.user!.id, db_name: dbName, configured: !!dbName });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async devTestStripeConnection(_req: Request, res: Response): Promise<void> {
    try {
      const plans = await subscriptionService.getPlans();
      res.json({ connected: true, plan_count: plans.length });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async devTestGetUserActiveSubscription(req: Request, res: Response): Promise<void> {
    try {
      const dbName = await getUserDbName(req.user!.id);
      if (!dbName) {
        res.status(404).json({ message: 'User database not provisioned' });
        return;
      }
      const result = await subscriptionService.getSubscriptionStatus(req.user!.id, dbName);
      res.json({ data: result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async devCurrentSubscription(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const dbName = await getUserDbName(userId);
      if (!dbName) {
        res.status(404).json({ message: 'User database not provisioned' });
        return;
      }
      const result = await subscriptionService.getSubscriptionStatus(userId, dbName);
      res.json({ data: result });
    } catch (err) {
      serviceError(res, err);
    }
  },

  async devWebhooks(req: Request, res: Response): Promise<void> {
    const signature = req.headers['stripe-signature'] as string;
    if (!signature) {
      res.status(400).json({ message: 'Missing Stripe-Signature header' });
      return;
    }
    try {
      await subscriptionService.handleWebhook(req.body as Buffer, signature);
      res.json({ received: true });
    } catch (err) {
      const e = err as { statusCode?: number; message?: string };
      const status = e.statusCode ?? 500;
      res.status(status).json({ message: e.message ?? 'Webhook handling failed' });
    }
  },
};
