import type { Request, Response } from 'express';
import { subscriptionService } from '../services/subscription.service.js';
import { db } from '../config/db.js';
import { users } from '../db/schema.js';
import { eq } from 'drizzle-orm';
import type {
  CreateCheckoutSessionRequest,
  CreateBillingPortalRequest,
  CancelSubscriptionRequest,
} from '../types/advertising.types.js';

async function getUserDbName(userId: string): Promise<string | null> {
  const rows = await db
    .select({ db_name: users.db_name })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0]?.db_name ?? null;
}

function serviceError(res: Response, err: unknown): void {
  const e = err as { statusCode?: number; message?: string };
  const status = e.statusCode ?? 500;
  const message = e.message ?? 'Internal server error';
  res.status(status).json({ message });
}

export const subscriptionController = {
  async getPlans(req: Request, res: Response): Promise<void> {
    try {
      const plans = await subscriptionService.getPlans();
      res.json({ data: plans });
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

      // Fetch name from DB for Stripe customer
      const rows = await db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      const name = rows[0]?.name ?? email;

      const result = await subscriptionService.createCheckoutSession(
        userId,
        email,
        name,
        body.price_id,
        body.success_url,
        body.cancel_url,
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
      const atPeriodEnd = body.at_period_end !== false;
      await subscriptionService.cancelSubscription(userId, dbName, atPeriodEnd);
      res.json({ message: 'Subscription cancelled successfully' });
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
};
