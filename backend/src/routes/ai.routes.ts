import { Router } from 'express';
import { aiController } from '../controllers/ai.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';

const router = Router();

router.use(authMiddleware);

// ── Campaign health scoring ───────────────────────────────────────────────────
router.get('/ai/campaigns/health',              (req, res) => aiController.getCampaignHealth(req, res));

// ── AI optimization recommendations ──────────────────────────────────────────
router.post('/ai/recommendations',              (req, res) => aiController.getRecommendations(req, res));
router.post('/ai/recommendations/explain',      (req, res) => aiController.explainRecommendation(req, res));

// ── Anomaly detection ─────────────────────────────────────────────────────────
router.get('/ai/anomalies',                     (req, res) => aiController.detectAnomalies(req, res));

// ── Optimization simulation ───────────────────────────────────────────────────
router.post('/ai/simulate',                     (req, res) => aiController.runSimulation(req, res));

// ── Strategic insights ────────────────────────────────────────────────────────
router.get('/ai/insights',                      (req, res) => aiController.getStrategicInsights(req, res));
router.get('/ai/insights/structural',           (req, res) => aiController.getStructuralInsight(req, res));

// ── Optimization history ──────────────────────────────────────────────────────
router.get('/ai/history',                       (req, res) => aiController.getOptimizationHistory(req, res));

// ── Trend prediction ──────────────────────────────────────────────────────────
router.get('/ai/trends/:campaignId/:metric',    (req, res) => aiController.predictTrend(req, res));

export default router;
