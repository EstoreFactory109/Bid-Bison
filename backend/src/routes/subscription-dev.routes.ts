import { Router, raw } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { subscriptionController } from '../controllers/subscription.controller.js';
import { subscriptionService } from '../services/subscription.service.js';
import { subscriptionRepository } from '../repositories/subscription.repository.js';
import { logger } from '../utils/logger.js';
import { db } from '../config/db.js';
import { users } from '../db/schema.js';
import { eq } from 'drizzle-orm';

const router = Router();

// ── Dev diagnostic endpoints ──────────────────────────────────────────────────

// GET /api/v1/subscription/dev/test
router.get('/subscription/dev/test', (_req, res) => {
  res.json({ message: 'Subscription service is running.', timestamp: Date.now() });
});

// GET /api/v1/subscription/dev/test-status-mapping
router.get('/subscription/dev/test-status-mapping', (_req, res) => {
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
});

// POST /api/v1/subscription/dev/test-webhook
router.post('/subscription/dev/test-webhook', (req, res) => {
  const eventType = (req.body as { type?: string }).type ?? 'test.event';
  logger.info(`dev webhook test: event=${eventType}`);
  res.json({ received: true, event_type: eventType, note: 'dev endpoint — no signature verification' });
});

// GET /api/v1/subscription/dev/check-webhook-logs
router.get('/subscription/dev/check-webhook-logs', (_req, res) => {
  res.json({ logs: [], note: 'In-memory logs are not persisted. Check server stdout/log files.' });
});

// POST /api/v1/subscription/dev/test-stripe-status-update
router.post('/subscription/dev/test-stripe-status-update', authMiddleware, async (req, res) => {
  try {
    const { user_id, status } = req.body as { user_id?: string; status?: string };
    if (!user_id || !status) {
      res.status(400).json({ message: 'user_id and status are required' });
      return;
    }
    await subscriptionRepository.updateUserStripeStatus(user_id, status);
    res.json({ message: `Status updated to ${status} for user ${user_id}` });
  } catch (err) {
    res.status(500).json({ message: String(err) });
  }
});

// GET /api/v1/subscription/dev/view-webhook-logs
router.get('/subscription/dev/view-webhook-logs', (_req, res) => {
  res.json({ logs: [], note: 'In-memory logs are not persisted. Check server stdout/log files.' });
});

// GET /api/v1/subscription/dev/test-logging
router.get('/subscription/dev/test-logging', (_req, res) => {
  logger.info('dev test-logging: endpoint hit');
  res.json({ message: 'Logger test complete. Check server logs.' });
});

// POST /api/v1/subscription/dev/test-webhook-no-sig
router.post('/subscription/dev/test-webhook-no-sig', (req, res) => {
  const event = req.body as { type?: string; id?: string };
  logger.info(`dev test-webhook-no-sig: type=${event.type ?? 'unknown'} id=${event.id ?? 'none'}`);
  res.json({ received: true, event_type: event.type ?? 'unknown', note: 'dev endpoint — no signature required' });
});

// GET /api/v1/subscription/dev/check-db-entries
router.get('/subscription/dev/check-db-entries', authMiddleware, async (req, res) => {
  try {
    const stripeInfo = await subscriptionRepository.getUserStripeInfo(req.user!.id);
    res.json({ stripe_info: stripeInfo });
  } catch (err) {
    res.status(500).json({ message: String(err) });
  }
});

// POST /api/v1/subscription/dev/create-stripe-table
router.post('/subscription/dev/create-stripe-table', authMiddleware, (_req, res) => {
  res.json({ message: 'Stripe-related tables are managed by the schema migration. No action required.' });
});

// GET /api/v1/subscription/dev/check-user-db
router.get('/subscription/dev/check-user-db', authMiddleware, async (req, res) => {
  try {
    const rows = await db
      .select({ db_name: users.db_name })
      .from(users)
      .where(eq(users.id, req.user!.id))
      .limit(1);
    const dbName = rows[0]?.db_name ?? null;
    res.json({ user_id: req.user!.id, db_name: dbName, configured: !!dbName });
  } catch (err) {
    res.status(500).json({ message: String(err) });
  }
});

// GET /api/v1/subscription/dev/test-stripe-connection
router.get('/subscription/dev/test-stripe-connection', async (_req, res) => {
  try {
    const plans = await subscriptionService.getPlans();
    res.json({ connected: true, plan_count: plans.length });
  } catch (err) {
    res.status(500).json({ connected: false, message: String(err) });
  }
});

// GET /api/v1/subscription/dev/test-get-user-active-subscription
router.get('/subscription/dev/test-get-user-active-subscription', authMiddleware, async (req, res) => {
  try {
    const rows = await db
      .select({ db_name: users.db_name })
      .from(users)
      .where(eq(users.id, req.user!.id))
      .limit(1);
    const dbName = rows[0]?.db_name ?? null;
    if (!dbName) {
      res.status(404).json({ message: 'User database not provisioned' });
      return;
    }
    const result = await subscriptionService.getSubscriptionStatus(req.user!.id, dbName);
    res.json({ data: result });
  } catch (err) {
    res.status(500).json({ message: String(err) });
  }
});

// ── Dev mirrors of production endpoints ──────────────────────────────────────

// GET /api/v1/subscription/dev/plans
router.get('/subscription/dev/plans', subscriptionController.getPlans);

// POST /api/v1/subscription/dev/checkout
router.post('/subscription/dev/checkout', authMiddleware, subscriptionController.createCheckout);

// POST /api/v1/subscription/dev/billing-portal
router.post('/subscription/dev/billing-portal', authMiddleware, subscriptionController.createBillingPortal);

// POST /api/v1/subscription/dev/cancel
router.post('/subscription/dev/cancel', authMiddleware, subscriptionController.cancel);

// POST /api/v1/subscription/dev/reactivate
router.post('/subscription/dev/reactivate', authMiddleware, subscriptionController.reactivate);

// GET /api/v1/subscription/dev/status
router.get('/subscription/dev/status', authMiddleware, subscriptionController.getStatus);

// POST /api/v1/subscription/dev/webhook
router.post(
  '/subscription/dev/webhook',
  raw({ type: 'application/json' }),
  subscriptionController.webhook,
);

export default router;
