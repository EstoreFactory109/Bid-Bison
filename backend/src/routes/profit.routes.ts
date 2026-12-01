import { Router } from 'express';
import { profitController } from '../controllers/profit.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';

const router = Router();

// Specific sub-paths before any parameter route.
router.get('/profit/costs', authMiddleware, (req, res) => profitController.costs(req, res));
router.put('/profit/costs', authMiddleware, (req, res) => profitController.saveCosts(req, res));
router.get('/profit', authMiddleware, (req, res) => profitController.report(req, res));

export default router;
