import { Router } from 'express';
import { agencyOverviewController } from '../controllers/agency-overview.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';

const router = Router();

router.get('/agency/overview', authMiddleware, (req, res) => agencyOverviewController.getOverview(req, res));

export default router;
