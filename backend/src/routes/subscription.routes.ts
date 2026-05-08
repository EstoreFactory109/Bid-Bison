import { Router, raw } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { subscriptionController } from '../controllers/subscription.controller.js';

const router = Router();

// ── Public ────────────────────────────────────────────────────────────────────
// GET /api/v1/subscription/plans
router.get('/subscription/plans', subscriptionController.getPlans);

// Stripe webhook — raw body required for signature verification
// POST /api/v1/subscription/webhook
router.post(
  '/subscription/webhook',
  raw({ type: 'application/json' }),
  subscriptionController.webhook,
);

// ── Authenticated ─────────────────────────────────────────────────────────────
// POST /api/v1/subscription/checkout
router.post('/subscription/checkout', authMiddleware, subscriptionController.createCheckout);

// POST /api/v1/subscription/billing-portal
router.post('/subscription/billing-portal', authMiddleware, subscriptionController.createBillingPortal);

// GET /api/v1/subscription/status
router.get('/subscription/status', authMiddleware, subscriptionController.getStatus);

// GET /api/v1/subscription/usage
router.get('/subscription/usage', authMiddleware, subscriptionController.getUsage);

// GET /api/v1/subscription/capabilities
router.get('/subscription/capabilities', authMiddleware, subscriptionController.getCapabilities);

// POST /api/v1/subscription/cancel
router.post('/subscription/cancel', authMiddleware, subscriptionController.cancel);

// POST /api/v1/subscription/reactivate
router.post('/subscription/reactivate', authMiddleware, subscriptionController.reactivate);

export default router;
