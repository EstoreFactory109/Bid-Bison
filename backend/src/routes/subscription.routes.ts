import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { blockAccountManagerMiddleware } from '../middleware/account-manager.middleware.js';
import { esfBillingGuard, selfServeClosed } from '../middleware/esf-billing.middleware.js';

// Billing belongs to the account owner: an account manager inside the account may read
// the plan (the app shell does) but not change it, pay, or see invoices.
const ownerOnly = [authMiddleware, blockAccountManagerMiddleware];
// Changes a plan or a card: refused for accounts eStore Factory bills (esfBillingGuard).
const ownerBilling = [...ownerOnly, esfBillingGuard];
import { subscriptionController } from '../controllers/subscription.controller.js';

const router = Router();

// ── Public ────────────────────────────────────────────────────────────────────
// GET /api/v1/subscription/plans
router.get('/subscription/plans', subscriptionController.getPlans);

// GET /api/v1/subscription/offer?code=BISON50
// Display-only check of a link offer; the discount is applied (or not) at checkout.
router.get('/subscription/offer', subscriptionController.getOffer);

// NOTE: the Stripe webhook (POST /api/v1/subscription/webhook and the
// /stripe/webhook alias) is registered directly in app/app.ts BEFORE the
// global express.json() middleware — signature verification needs the raw body.

// ── Authenticated ─────────────────────────────────────────────────────────────
// POST /api/v1/subscription/checkout
router.post('/subscription/checkout', selfServeClosed('purchase'), ...ownerBilling, subscriptionController.createCheckout);

// POST /api/v1/subscription/payment-method-session
// Setup-mode Checkout: attach a card to an existing (trialing or paused) subscription.
router.post('/subscription/payment-method-session', ...ownerBilling, subscriptionController.createPaymentMethodSession);

// POST /api/v1/subscription/billing-portal
router.post('/subscription/billing-portal', ...ownerBilling, subscriptionController.createBillingPortal);

// GET /api/v1/subscription/status
router.get('/subscription/status', authMiddleware, subscriptionController.getStatus);

// GET /api/v1/subscription/usage
router.get('/subscription/usage', authMiddleware, subscriptionController.getUsage);

// GET /api/v1/subscription/capabilities
router.get('/subscription/capabilities', authMiddleware, subscriptionController.getCapabilities);

// POST /api/v1/subscription/cancel
router.post('/subscription/cancel', ...ownerBilling, subscriptionController.cancel);

// POST /api/v1/subscription/pause — { days: 30 | 60 | 90, reason? } (monthly paid plans only)
router.post('/subscription/pause', ...ownerBilling, subscriptionController.pause);

// POST /api/v1/subscription/resume — end a customer pause early
router.post('/subscription/resume', ...ownerBilling, subscriptionController.resumePause);

// POST /api/v1/subscription/reactivate
router.post('/subscription/reactivate', ...ownerBilling, subscriptionController.reactivate);

// POST /api/v1/subscription/pay-to-resume : paused after the trial, card on file, payment not through yet
router.post('/subscription/pay-to-resume', ...ownerBilling, subscriptionController.payToResume);

// GET /api/v1/subscription/details
router.get('/subscription/details', authMiddleware, subscriptionController.getDetails);

// GET /api/v1/subscription/upcoming-invoice
router.get('/subscription/upcoming-invoice', ...ownerOnly, subscriptionController.getUpcomingInvoice);

// POST /api/v1/subscription/change-plan
router.post('/subscription/change-plan', ...ownerBilling, subscriptionController.changePlan);

// POST /api/v1/subscription/select-plan
router.post('/subscription/select-plan', selfServeClosed('purchase'), ...ownerBilling, subscriptionController.selectPlan);

// GET /api/v1/subscription/check-plan-id
router.get('/subscription/check-plan-id', subscriptionController.checkPlanId);

// GET /api/v1/subscription/checkout-success
// Authenticated: it now answers whether the session belongs to the CALLER, which is
// meaningless -- and leaky -- without knowing who is asking.
router.get('/subscription/checkout-success', authMiddleware, subscriptionController.checkoutSuccess);

// GET /api/v1/subscription/checkout-cancel
router.get('/subscription/checkout-cancel', subscriptionController.checkoutCancel);

// GET /api/v1/subscription/invoices
router.get('/subscription/invoices', ...ownerOnly, subscriptionController.listInvoices);

// POST /api/v1/subscription/update-payment-method
router.post('/subscription/update-payment-method', ...ownerBilling, subscriptionController.updatePaymentMethod);

// POST /api/v1/subscription/cancel-subscription (alias of /cancel)
router.post('/subscription/cancel-subscription', ...ownerBilling, subscriptionController.cancel);

// POST /api/v1/subscription/add-plan
router.post('/subscription/add-plan', ...ownerBilling, subscriptionController.addPlan);

// GET /api/v1/subscription/current-subscription — alias for /details (legacy React path)
router.get('/subscription/current-subscription', authMiddleware, subscriptionController.getDetails);

// GET /api/v1/subscription/test — development only
if (process.env['NODE_ENV'] !== 'production') {
  router.get('/subscription/test', subscriptionController.test);
  router.get('/subscription/test-status-mapping', subscriptionController.testStatusMapping);
}

export default router;
