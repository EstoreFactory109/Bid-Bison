/**
 * ai-activity.routes.ts
 *
 * What the AI's 48-hour checks did, for the seller-facing "AI is working" screens: the header
 * pill, the Check Report card, the timeline and the badge on keywords. Read-only. Mounted under
 * /api/v1 with dataGuard like the rest of the product.
 */

import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { aiActivityController } from '../controllers/ai-activity.controller.js';

const router = Router();

router.get('/ai-activity/summary', authMiddleware, (req, res) => aiActivityController.summary(req, res));
router.get('/ai-activity/entities', authMiddleware, (req, res) => aiActivityController.entities(req, res));
router.get('/ai-activity/timeline', authMiddleware, (req, res) => aiActivityController.timeline(req, res));
router.get('/ai-activity/impact', authMiddleware, (req, res) => aiActivityController.impact(req, res));
router.get('/ai-activity/scoreboard', authMiddleware, (req, res) => aiActivityController.scoreboard(req, res));
router.get('/ai-activity/checks', authMiddleware, (req, res) => aiActivityController.checks(req, res));
router.get('/ai-activity/checks/:id', authMiddleware, (req, res) => aiActivityController.check(req, res));
router.get('/ai-activity/settings', authMiddleware, (req, res) => aiActivityController.settings(req, res));
router.put('/ai-activity/settings', authMiddleware, (req, res) => aiActivityController.saveSettings(req, res));
router.put('/ai-activity/locks', authMiddleware, (req, res) => aiActivityController.setLocks(req, res));
router.post('/ai-activity/check-now', authMiddleware, (req, res) => aiActivityController.checkNow(req, res));

export default router;
