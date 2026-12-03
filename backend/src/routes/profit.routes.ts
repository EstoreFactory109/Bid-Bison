import { Router } from 'express';
import { profitController } from '../controllers/profit.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { switchedAdminMiddleware } from '../middleware/switched-admin.middleware.js';

const router = Router();

// Staff only while it is tested: an admin's "Login as user" (or an account manager) inside the
// account. A seller's own login is refused (403) until it is opened to everyone.
const guard = [authMiddleware, switchedAdminMiddleware] as const;

// Specific sub-paths before any parameter route.
router.get('/profit/costs', ...guard, (req, res) => profitController.costs(req, res));
router.put('/profit/costs', ...guard, (req, res) => profitController.saveCosts(req, res));
router.get('/profit', ...guard, (req, res) => profitController.report(req, res));

export default router;
