/**
 * change-undo.routes.ts
 *
 * The History page: every change to the seller's ads, and one Undo per change. Mounted
 * under /api/v1 with dataGuard — Undo changes live bids, which a locked account must not do.
 */

import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { changeUndoController } from '../controllers/change-undo.controller.js';

const router = Router();

router.get('/history', authMiddleware, (req, res) => changeUndoController.list(req, res));
router.get('/history/activity', authMiddleware, (req, res) => changeUndoController.activity(req, res));
router.get('/history/:id/undo-options', authMiddleware, (req, res) => changeUndoController.undoOptions(req, res));
router.post('/history/:id/undo', authMiddleware, (req, res) => changeUndoController.undo(req, res));

export default router;
