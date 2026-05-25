import express from 'express';
import cors from 'cors';
import authRoutes from '../routes/auth.routes.js';
import userRoutes from '../routes/user.routes.js';
import marketplaceRoutes from '../routes/marketplace.routes.js';
import systemLogRoutes from '../routes/system-log.routes.js';
import userSettingRoutes from '../routes/user-setting.routes.js';
import advertisingRoutes from '../routes/advertising.routes.js';
import ruleRoutes from '../routes/rule.routes.js';
import recommendationRoutes from '../routes/recommendation.routes.js';
import subscriptionRoutes from '../routes/subscription.routes.js';
import subscriptionDevRoutes from '../routes/subscription-dev.routes.js';
import adminRoutes from '../routes/admin.routes.js';
import healthRoutes from '../routes/health.routes.js';
import aiRoutes from '../routes/ai.routes.js';
import reportRoutes from '../routes/report.routes.js';
import targetingRoutes from '../routes/targeting.routes.js';
import dayPartingRoutes from '../routes/day-parting.routes.js';
import reportExportRoutes from '../routes/report-export.routes.js';
import { correlationMiddleware } from '../utils/trace.util.js';

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Attach correlation ID to every request/response
app.use(correlationMiddleware);

// ── Auth & shared ─────────────────────────────────────────────────────────
app.use('/api/v1', authRoutes);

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

// ── Advertising foundation ────────────────────────────────────────────────
app.use('/api/v1', advertisingRoutes);

// ── Rule management ───────────────────────────────────────────────────────
app.use('/api/v1', ruleRoutes);

// ── Recommendation alerts ─────────────────────────────────────────────────
app.use('/api/v1', recommendationRoutes);

// ── Admin operations (Wave 9) ─────────────────────────────────────────────
app.use('/api/v1', adminRoutes);

// ── AI optimization (Wave 10) ─────────────────────────────────────────────
app.use('/api/v1', aiRoutes);

// ── Report endpoints (Wave 9) ─────────────────────────────────────────────
app.use('/api/v1', reportRoutes);

// ── Targeting endpoints (Wave 9) ──────────────────────────────────────────
app.use('/api/v1', targetingRoutes);

// ── Day-Parting legacy endpoints (Wave 9) ────────────────────────────────
app.use('/api/v1', dayPartingRoutes);

// ── Report export endpoints — no JWT auth, uses base64 userId param ──────
app.use('/advertising/advertising', reportExportRoutes);

// ── Health endpoints (Wave 9) — no auth, mounted at root ─────────────────
app.use('/', healthRoutes);

export default app;
