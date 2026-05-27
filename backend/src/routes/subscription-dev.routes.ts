import { Router, raw } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { subscriptionController } from '../controllers/subscription.controller.js';

const router = Router();

// ── Dev diagnostic endpoints ──────────────────────────────────────────────────
router.get('/subscription/dev/test', subscriptionController.test);
router.get('/subscription/dev/test-status-mapping', subscriptionController.testStatusMapping);
router.get('/subscription/dev/test-webhook', subscriptionController.devTestWebhook);
router.get('/subscription/dev/check-webhook-logs', subscriptionController.devCheckWebhookLogs);
router.get('/subscription/dev/test-stripe-status-update', authMiddleware, subscriptionController.devTestStripeStatusUpdate);
router.get('/subscription/dev/view-webhook-logs', subscriptionController.devViewWebhookLogs);
router.get('/subscription/dev/test-logging', subscriptionController.devTestLogging);
router.post('/subscription/dev/test-webhook-no-sig', subscriptionController.devTestWebhookNoSig);
router.get('/subscription/dev/check-db-entries', authMiddleware, subscriptionController.devCheckDbEntries);
router.get('/subscription/dev/create-stripe-table', authMiddleware, subscriptionController.devCreateStripeTable);
router.get('/subscription/dev/check-user-db', authMiddleware, subscriptionController.devCheckUserDb);
router.get('/subscription/dev/test-stripe-connection', subscriptionController.devTestStripeConnection);
router.get(
  '/subscription/dev/test-get-user-active-subscription',
  authMiddleware,
  subscriptionController.devTestGetUserActiveSubscription,
);

// ── Dev mirrors of production endpoints ───────────────────────────────────────
router.get('/subscription/dev/plans', subscriptionController.getPlans);
router.get('/subscription/dev/checkout-success', subscriptionController.checkoutSuccess);
router.get('/subscription/dev/checkout-cancel', subscriptionController.checkoutCancel);
router.get('/subscription/dev/current-subscription', authMiddleware, subscriptionController.devCurrentSubscription);
router.get('/subscription/dev/details', authMiddleware, subscriptionController.getDetails);
router.get('/subscription/dev/upcoming-invoice', authMiddleware, subscriptionController.getUpcomingInvoice);
router.post('/subscription/dev/select-plan', authMiddleware, subscriptionController.selectPlan);
router.post('/subscription/dev/checkout', authMiddleware, subscriptionController.createCheckout);
router.post('/subscription/dev/change-plan', authMiddleware, subscriptionController.changePlan);
router.post('/subscription/dev/update-payment-method', authMiddleware, subscriptionController.updatePaymentMethod);
router.post('/subscription/dev/billing-portal', authMiddleware, subscriptionController.createBillingPortal);
router.post('/subscription/dev/cancel-subscription', authMiddleware, subscriptionController.cancel);
router.post('/subscription/dev/cancel', authMiddleware, subscriptionController.cancel);
router.post('/subscription/dev/reactivate', authMiddleware, subscriptionController.reactivate);
router.post(
  '/subscription/dev/webhooks',
  raw({ type: 'application/json' }),
  subscriptionController.devWebhooks,
);
router.post(
  '/subscription/dev/add-plan',
  authMiddleware,
  subscriptionController.addPlan,
);

export default router;
