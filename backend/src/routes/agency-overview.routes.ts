import { Router } from 'express';
import { agencyOverviewController } from '../controllers/agency-overview.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { switchedAdminMiddleware } from '../middleware/switched-admin.middleware.js';

const router = Router();

// Staff only while it is tested: an admin's "Login as user" into the agency.
router.get('/agency/overview', authMiddleware, switchedAdminMiddleware, (req, res) => agencyOverviewController.getOverview(req, res));

router.post('/agency/ask', authMiddleware, switchedAdminMiddleware, (req, res) => agencyOverviewController.ask(req, res));

export default router;
