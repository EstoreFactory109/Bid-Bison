/**
 * change-history.routes.ts
 *
 * The change-history screen, under /api/v1 with dataGuard — these are ordinary data reads
 * and one write, and a lapsed account has no business changing live bids. The one Autopilot
 * endpoint that must survive a lockout is Pause, and it already lives in its own
 * un-guarded file.
 *
 * Paths sit under /autopilot/history because that is where the screen lives: the Autopilot
 * page, below "What Autopilot is running".
 */

import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { changeHistoryController } from '../controllers/change-history.controller.js';

const UndoSchema = z.object({
  marketplace_id: z.string().min(1, 'marketplace_id is required'),
  // Sent by the client from the preview it just showed. It is not trusted for anything —
  // the server re-reads the summary — but it makes an undo issued against a stale screen
  // visible in the logs rather than silently acting on a different week.
  seen_week: z.string().optional(),
});

const router = Router();

// Registered before '/autopilot/history/:id/...' so neither literal is read as an id.
router.get('/autopilot/history', authMiddleware, (req, res) =>
  changeHistoryController.getHistory(req, res),
);
router.get('/autopilot/history/performance', authMiddleware, (req, res) =>
  changeHistoryController.getPerformance(req, res),
);
router.post('/autopilot/history/rebuild', authMiddleware, (req, res) =>
  changeHistoryController.rebuild(req, res),
);

router.get('/autopilot/history/:id/undo-preview', authMiddleware, (req, res) =>
  changeHistoryController.previewUndo(req, res),
);
router.get('/autopilot/history/:id/detail-target', authMiddleware, (req, res) =>
  changeHistoryController.getDetailTarget(req, res),
);
router.post('/autopilot/history/:id/undo', authMiddleware, validate({ body: UndoSchema }), (req, res) =>
  changeHistoryController.undo(req, res),
);

export default router;
