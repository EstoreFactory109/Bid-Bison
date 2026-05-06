import express from 'express';
import cors from 'cors';
import authRoutes from '../routes/auth.routes.js';
import userRoutes from '../routes/user.routes.js';
import marketplaceRoutes from '../routes/marketplace.routes.js';
import systemLogRoutes from '../routes/system-log.routes.js';
import userSettingRoutes from '../routes/user-setting.routes.js';
import advertisingRoutes from '../routes/advertising.routes.js';

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ── Auth & shared ─────────────────────────────────────────────────────────
app.use('/api/v1', authRoutes);

// ── User management ───────────────────────────────────────────────────────
app.use('/api/v1/user', userRoutes);

// ── Marketplaces ──────────────────────────────────────────────────────────
app.use('/api/v1/marketplaces', marketplaceRoutes);

// ── System logs + data scheduler ─────────────────────────────────────────
// Mounted at /api/v1 so paths inside the router match PHP exactly
app.use('/api/v1', systemLogRoutes);

// ── User credentials / settings ───────────────────────────────────────────
app.use('/api/v1', userSettingRoutes);

// ── Advertising foundation ────────────────────────────────────────────────
app.use('/api/v1', advertisingRoutes);

// ── Health check ──────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

export default app;
