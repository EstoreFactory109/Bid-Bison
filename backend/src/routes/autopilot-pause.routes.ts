/**
 * autopilot-pause.routes.ts — the kill switch, and ONLY the kill switch.
 *
 * This file exists separately from autopilot.routes.ts for one reason: it must be mounted
 * ABOVE the first `app.use('/api/v1', dataGuard, …)` in app/app.ts.
 *
 * Because those guards are prefix mounts, everything under /api/v1 that reaches them runs
 * them — so a seller whose subscription lapsed, or whose agency was suspended, gets a 403
 * on any route mounted below. That is correct for every other Autopilot endpoint and
 * exactly wrong for this one: the account most likely to need the automation stopped is
 * the account that just got locked out. Putting pause behind the guard would make the
 * kill switch fail precisely when it matters.
 *
 * Auth still applies — this is "reachable while locked out", not "reachable by anyone".
 */

import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { autopilotController } from '../controllers/autopilot.controller.js';
import { subscriptionStatusMiddleware } from '../middleware/subscription-status.middleware.js';

const router = Router();

router.post('/autopilot/pause', authMiddleware, (req, res) =>
  autopilotController.pause(req, res),
);
// Resuming starts Autopilot changing bids again, so it needs a card like every other change.
router.post('/autopilot/resume', authMiddleware, subscriptionStatusMiddleware, (req, res) =>
  autopilotController.resume(req, res),
);

export default router;
