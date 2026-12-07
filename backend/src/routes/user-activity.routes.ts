import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { userActivityController } from '../controllers/user-activity.controller.js';

/**
 * Activity monitoring: the browser's page-open and heartbeat pings
 * (services/user-activity.service.ts). Mounted above the data guards, so a locked
 * account's visits (locked screen, billing) are recorded too. The admin read routes
 * live in admin.routes.ts.
 */
const router = Router();

router.post('/activity/ping', authMiddleware, (req, res) => userActivityController.ping(req, res));

export default router;
