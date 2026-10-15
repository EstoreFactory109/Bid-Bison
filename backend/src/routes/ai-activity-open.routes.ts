/**
 * ai-activity-open.routes.ts
 *
 * The one AI-activity read that must work for a seller whose subscription has lapsed: the
 * locked screen shows what the AI was doing for them, and the cancel dialog shows what they
 * would lose. Mounted ABOVE the first dataGuard in app.ts, like the Autopilot pause route,
 * because behind dataGuard it would 403 exactly when it is needed. Read-only, own data only.
 */

import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { aiActivityController } from '../controllers/ai-activity.controller.js';

const router = Router();

router.get('/ai-activity/retention', authMiddleware, (req, res) => aiActivityController.retention(req, res));

export default router;
