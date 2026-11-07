import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { subscriptionController } from '../controllers/subscription.controller.js';

const router = Router();

// ── Public ────────────────────────────────────────────────────────────────────
// GET /api/v1/subscription/plans
router.get('/subscription/plans', subscriptionController.getPlans);

// NOTE: the Stripe webhook (POST /api/v1/subscription/webhook and the
// /stripe/webhook alias) is registered directly in app/app.ts BEFORE the
// global express.json() middleware — signature verification needs the raw body.

// ── Authenticated ─────────────────────────────────────────────────────────────
// POST /api/v1/subscription/checkout
router.post('/subscription/checkout', authMiddleware, subscriptionController.createCheckout);

// POST /api/v1/subscription/payment-method-session
// Setup-mode Checkout: attach a card to an existing (trialing or paused) subscription.
router.post('/subscription/payment-method-session', authMiddleware, subscriptionController.createPaymentMethodSession);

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

// POST /api/v1/subscription/pause — { days: 30 | 60 | 90, reason? } (monthly paid plans only)
router.post('/subscription/pause', authMiddleware, subscriptionController.pause);

// POST /api/v1/subscription/resume — end a customer pause early
router.post('/subscription/resume', authMiddleware, subscriptionController.resumePause);

// POST /api/v1/subscription/reactivate
router.post('/subscription/reactivate', authMiddleware, subscriptionController.reactivate);

// POST /api/v1/subscription/pay-to-resume : paused after the trial, card on file, payment not through yet
router.post('/subscription/pay-to-resume', authMiddleware, subscriptionController.payToResume);

// GET /api/v1/subscription/details
router.get('/subscription/details', authMiddleware, subscriptionController.getDetails);

// GET /api/v1/subscription/upcoming-invoice
router.get('/subscription/upcoming-invoice', authMiddleware, subscriptionController.getUpcomingInvoice);

// POST /api/v1/subscription/change-plan
router.post('/subscription/change-plan', authMiddleware, subscriptionController.changePlan);

// POST /api/v1/subscription/select-plan
router.post('/subscription/select-plan', authMiddleware, subscriptionController.selectPlan);

// GET /api/v1/subscription/check-plan-id
router.get('/subscription/check-plan-id', subscriptionController.checkPlanId);

// GET /api/v1/subscription/checkout-success
// Authenticated: it now answers whether the session belongs to the CALLER, which is
// meaningless -- and leaky -- without knowing who is asking.
router.get('/subscription/checkout-success', authMiddleware, subscriptionController.checkoutSuccess);

// GET /api/v1/subscription/checkout-cancel
router.get('/subscription/checkout-cancel', subscriptionController.checkoutCancel);

// GET /api/v1/subscription/invoices
router.get('/subscription/invoices', authMiddleware, subscriptionController.listInvoices);

// POST /api/v1/subscription/update-payment-method
router.post('/subscription/update-payment-method', authMiddleware, subscriptionController.updatePaymentMethod);

// POST /api/v1/subscription/cancel-subscription (alias of /cancel)
router.post('/subscription/cancel-subscription', authMiddleware, subscriptionController.cancel);

// POST /api/v1/subscription/add-plan
router.post('/subscription/add-plan', authMiddleware, subscriptionController.addPlan);

// GET /api/v1/subscription/current-subscription — alias for /details (legacy React path)
router.get('/subscription/current-subscription', authMiddleware, subscriptionController.getDetails);

// GET /api/v1/subscription/test — development only
if (process.env['NODE_ENV'] !== 'production') {
  router.get('/subscription/test', subscriptionController.test);
  router.get('/subscription/test-status-mapping', subscriptionController.testStatusMapping);
}

export default router;
