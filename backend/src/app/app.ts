import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import authRoutes from '../routes/auth.routes.js';
import internalRoutes from '../routes/internal.routes.js';
import accountManagerRoutes from '../routes/account-manager.routes.js';
import userRoutes from '../routes/user.routes.js';
import marketplaceRoutes from '../routes/marketplace.routes.js';
import systemLogRoutes from '../routes/system-log.routes.js';
import userSettingRoutes from '../routes/user-setting.routes.js';
import advertisingRoutes from '../routes/advertising.routes.js';
import ruleRoutes from '../routes/rule.routes.js';
import rulePresetRoutes from '../routes/rule-preset.routes.js';
import autopilotRoutes from '../routes/autopilot.routes.js';
import changeHistoryRoutes from '../routes/change-history.routes.js';
import maxBidRoutes from '../routes/max-bid.routes.js';
import changeUndoRoutes from '../routes/change-undo.routes.js';
import aiActivityRoutes from '../routes/ai-activity.routes.js';
import aiActivityOpenRoutes from '../routes/ai-activity-open.routes.js';
import autopilotPauseRoutes from '../routes/autopilot-pause.routes.js';
import recommendationRoutes from '../routes/recommendation.routes.js';
import subscriptionRoutes from '../routes/subscription.routes.js';
import subscriptionDevRoutes from '../routes/subscription-dev.routes.js';
import { subscriptionController } from '../controllers/subscription.controller.js';
import adminRoutes from '../routes/admin.routes.js';
import bmateRoutes from '../routes/bmate.routes.js';
import healthRoutes from '../routes/health.routes.js'; 
import aiRoutes from '../routes/ai.routes.js';
import reportRoutes from '../routes/report.routes.js';
import targetingRoutes from '../routes/targeting.routes.js';
import dayPartingRoutes from '../routes/day-parting.routes.js';
import reportExportRoutes from '../routes/report-export.routes.js';
import scheduledReportRoutes from '../routes/scheduled-report.routes.js';
import agencyBrandingRoutes from '../routes/agency-branding.routes.js';
import supportRoutes from '../routes/support.routes.js';
import onboardingRoutes from '../routes/onboarding.routes.js';
import accountNoticeRoutes from '../routes/account-notice.routes.js';
import userActivityRoutes from '../routes/user-activity.routes.js';
import agencyBroadcastRoutes from '../routes/agency-broadcast.routes.js';
import agencyOverviewRoutes from '../routes/agency-overview.routes.js';
import profitRoutes from '../routes/profit.routes.js';
import emailPreferenceRoutes from '../routes/email-preference.routes.js';
import emailTrackRoutes from '../routes/email-track.routes.js';
import lifecycleActionRoutes from '../routes/lifecycle-action.routes.js';
import { correlationMiddleware } from '../utils/trace.util.js';
import { apiPoolMiddleware } from '../lib/tenant-db.js';
import { apiLimiter, exportLimiter } from '../middleware/rate-limit.middleware.js';
import { errorMiddleware } from '../middleware/error.middleware.js';
import { attributionWindowMiddleware } from '../middleware/attribution-window.middleware.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { agencyStatusMiddleware } from '../middleware/agency-status.middleware.js';
import { subscriptionStatusMiddleware } from '../middleware/subscription-status.middleware.js';

// Product/data routes are hard-gated on two independent conditions:
//   - a suspended agency (or a client of one) → 403 AGENCY_INACTIVE
//   - a seller without a live subscription    → 403 SUBSCRIPTION_REQUIRED
//
// Order matters. authMiddleware runs first so req.user is populated;
// agencyStatusMiddleware then loads the user row once and hands it to
// subscriptionStatusMiddleware via req.accessUser, which also skips anyone the
// agency guard already governs. The data routers additionally apply
// authMiddleware per-route, which simply re-verifies (idempotent, harmless).
//
// IMPORTANT: because these are mounted at the '/api/v1' prefix, Express runs
// them for every request under that prefix that reaches the mount — including
// requests handled by routers mounted *after* it. "Un-guarded" therefore means
// "mounted BEFORE the first dataGuard mount", not "not listed on it". Everything
// a locked-out user needs to fix their account (subscription, auth, user,
// user-setting, marketplace, support, onboarding) is mounted above.
const dataGuard = [authMiddleware, agencyStatusMiddleware, subscriptionStatusMiddleware];

const app = express();

// ── Security headers (helmet) ─────────────────────────────────────────────────
// Sets X-Content-Type-Options, X-Frame-Options, X-XSS-Protection, HSTS, etc.
// Content-Security-Policy is disabled here because the API serves JSON only
// (no HTML); the React SPA's own Nginx handles CSP for the frontend.
app.use(helmet({ contentSecurityPolicy: false }));

// Trust the first proxy hop (Nginx/load-balancer) so that
// req.ip / rate-limit keys and secure cookies work correctly in production.
app.set('trust proxy', 1);

// ── CORS ──────────────────────────────────────────────────────────────────────
// Read extra origins from CORS_ALLOWED_ORIGINS (comma-separated) so new domains
// can be whitelisted via env without a code deploy....
const _envOrigins = (process.env['CORS_ALLOWED_ORIGINS'] ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const _prodOrigins = ['https://members.bidbison.com', 'https://api.bidbison.com'];
const _devOrigins  = ['http://localhost:3000', 'http://localhost:5173', 'http://localhost:4173'];

const _allowedOrigins = new Set([
  ..._prodOrigins,
  ..._envOrigins,
  ...(process.env['NODE_ENV'] !== 'production' ? _devOrigins : []),
]);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow no-origin requests (curl, server-to-server, Postman)
      if (!origin) return callback(null, true);
      if (_allowedOrigins.has(origin)) return callback(null, true);
      callback(new Error(`CORS: origin "${origin}" is not allowed`));
    },
    credentials:          true,
    methods:              ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders:       ['Content-Type', 'Authorization', 'X-Correlation-ID'],
    exposedHeaders:       ['X-Correlation-ID', 'X-Data-Through'],
    optionsSuccessStatus: 200,  // IE11 / older browser compatibility
  }),
);

// ── Stripe webhooks — MUST be registered before express.json() ───────────────
// Signature verification needs the raw request body; the global JSON parser
// would consume it first.
//
// All three spellings are accepted on purpose. The endpoint registered in the
// live Stripe dashboard uses the plural `/webhooks`, and a path that doesn't
// match here does not 404 — it falls through to the routers below and is
// answered by the catch-all auth middleware with a 401. Stripe then records a
// failed delivery, so trial-end charges and payment failures silently never
// reach the database. Accepting the alias is cheaper and safer than depending
// on a dashboard URL staying exactly right.
const stripeWebhookRaw = express.raw({ type: 'application/json' });
app.post('/stripe/webhook', stripeWebhookRaw, subscriptionController.webhook);
app.post('/api/v1/subscription/webhook', stripeWebhookRaw, subscriptionController.webhook);
app.post('/api/v1/subscription/webhooks', stripeWebhookRaw, subscriptionController.webhook);

// 16 MB body limit guards against oversized payloads that could spike memory or cause OOM.
app.use(express.json({ limit: '16mb' }));
app.use(express.urlencoded({ extended: true, limit: '16mb' }));

// eStore Factory -> Bid Bison (account and billing pushes). Own prefix: no user login, no /api/v1 guards; each call
// carries eStore Factory's signed service token (routes/internal.routes.ts).
app.use('/internal/v1', internalRoutes);

// Attach correlation ID to every request/response
app.use(correlationMiddleware);
// Page requests use their own tenant pools, so a long background job never makes a page wait.
app.use(apiPoolMiddleware);

// ── General API rate limiter (300 req / 1 min per IP) ────────────────────
// Applied once before all /api/v1 route groups.
// Auth-sensitive endpoints have an additional stricter limiter in auth.routes.ts.
// Export endpoints have an additional stricter limiter on their router below.
app.use('/api/v1', apiLimiter);

// ── Sponsored Products attribution window (7d / 14d, default 7d) ─────────
// Parsed once here, before any route's validate() can strip the query key, and
// scoped to the request (AsyncLocalStorage) so report repositories read it via
// spCols(). Never rejects; an invalid value is the default.
app.use('/api/v1', attributionWindowMiddleware);

// ── Email preference — MUST be first after rate limiter ───────────────────
// Several downstream routers (system-log, user-setting, support, onboarding…)
// call router.use(authMiddleware) which fires for EVERY path that reaches the
// router — not just their own routes. Registering here ensures GET /unsubscribe
// is handled before any of those routers can intercept the unauthenticated click.
app.use('/api/v1', emailPreferenceRoutes);
app.use('/api/v1', emailTrackRoutes);
app.use('/api/v1', lifecycleActionRoutes); // one-click cancel-flow email links (public, token-signed)

// ── Auth & shared ─────────────────────────────────────────────────────────
app.use('/api/v1', authRoutes);
// Account managers: admin management, the public invite acceptance, and the manager's own
// portal. Guards are per route; it must stay above routers that apply auth to every path.
app.use('/api/v1', accountManagerRoutes);

// ── Subscription (public endpoints first) ─────────────────────────────────
// Must register before any `app.use('/api/v1', router)` that calls `router.use(authMiddleware)`
// for the whole router (e.g. system-log), or public paths like GET /subscription/plans never reach here.
app.use('/api/v1', subscriptionRoutes);

// Dev/debug subscription endpoints — only mounted in non-production environments
if (process.env['NODE_ENV'] !== 'production') {
  app.use('/api/v1', subscriptionDevRoutes);
}

// ── User management ───────────────────────────────────────────────────────
app.use('/api/v1/user', userRoutes);

// ── Marketplaces ──────────────────────────────────────────────────────────
app.use('/api/v1/marketplaces', marketplaceRoutes);

// ── System logs + data scheduler ─────────────────────────────────────────
app.use('/api/v1', systemLogRoutes);

// ── User credentials / settings ───────────────────────────────────────────
app.use('/api/v1', userSettingRoutes);

// ── Support contact ───────────────────────────────────────────────────────────
// ── Onboarding status check ───────────────────────────────────────────────────
// Both MUST stay above the first `app.use('/api/v1', dataGuard, …)` below.
// Express runs each handler of a prefix mount for *every* request under that
// prefix, so a guard mounted at '/api/v1' also executes for routers mounted
// later. A locked-out seller must still be able to read their onboarding state
// (or the frontend can't route them into the wizard) and contact support.
app.use('/api/v1', supportRoutes);
app.use('/api/v1', onboardingRoutes);
// One-off account notices: a locked account must still see its notice.
app.use('/api/v1', accountNoticeRoutes);
// Activity monitoring pings (admin User Activity page): a locked account's visits count too.
app.use('/api/v1', userActivityRoutes);
// The Autopilot kill switch belongs up here for the same reason: the account most likely
// to need the automation stopped is the one that just got locked out. Behind dataGuard it
// would 403 exactly when it is needed. Every other Autopilot route is guarded below.
app.use('/api/v1', autopilotPauseRoutes);
// What the AI did, for the locked screen and the cancel dialog — same reason as the line above.
app.use('/api/v1', aiActivityOpenRoutes);
// B Mate: an admin inside a seller's account ("Login as user"), guarded per route by
// switchedAdminMiddleware. Up here so it also works on a locked account.
app.use('/api/v1', bmateRoutes);

// ── Advertising foundation ────────────────────────────────────────────────
app.use('/api/v1', dataGuard, advertisingRoutes);

// ── Rule management ───────────────────────────────────────────────────────
app.use('/api/v1', dataGuard, ruleRoutes);

// ── AI Strategies (ready-made rule presets) — additive, reuses the rule engine ─
app.use('/api/v1', dataGuard, rulePresetRoutes);

// ── Autopilot — plans which preset goes on which campaign, then applies via the above ─
app.use('/api/v1', dataGuard, autopilotRoutes);
app.use('/api/v1', dataGuard, changeHistoryRoutes);
app.use('/api/v1', dataGuard, maxBidRoutes);
app.use('/api/v1', dataGuard, changeUndoRoutes);
app.use('/api/v1', dataGuard, aiActivityRoutes);

// ── Recommendation alerts ─────────────────────────────────────────────────
app.use('/api/v1', dataGuard, recommendationRoutes);

// ── Admin operations (Wave 9) ─────────────────────────────────────────────
app.use('/api/v1', adminRoutes);

// ── AI optimization (Wave 10) ─────────────────────────────────────────────
app.use('/api/v1', dataGuard, aiRoutes);

// ── Report endpoints (Wave 9) ─────────────────────────────────────────────
app.use('/api/v1', dataGuard, reportRoutes);

// ── Targeting endpoints (Wave 9) ──────────────────────────────────────────
app.use('/api/v1', dataGuard, targetingRoutes);

// ── Day-Parting legacy endpoints (Wave 9) ────────────────────────────────
app.use('/api/v1', dataGuard, dayPartingRoutes);

// ── Report export endpoints — JWT auth + export rate limit (20 req / 5 min) ─
app.use('/api/v1', dataGuard, scheduledReportRoutes);
app.use('/api/v1', dataGuard, agencyBrandingRoutes);
app.use('/api/v1', exportLimiter, dataGuard, reportExportRoutes);

// ── Agency broadcast — agencies apply rules/strategies to all their clients ──
app.use('/api/v1', dataGuard, agencyBroadcastRoutes);
app.use('/api/v1', dataGuard, agencyOverviewRoutes);

// ── Profit after ads (seller unit costs, P&L) ──
app.use('/api/v1', dataGuard, profitRoutes);

// ── Health endpoints (Wave 9) — no auth, mounted at root ─────────────────
app.use('/', healthRoutes);

// ── Global error handler — MUST be last middleware ────────────────────────
// Catches any error forwarded via next(err); returns { success, message } envelope.
app.use(errorMiddleware);

export default app;
