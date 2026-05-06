import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { advertisingController } from '../controllers/advertising.controller.js';

const router = Router();

// Campaign endpoints
router.get(
  '/advertising/get-campaigns',
  authMiddleware,
  (req, res) => advertisingController.getCampaigns(req, res),
);
router.get(
  '/advertising/get-all-campaigns',
  authMiddleware,
  (req, res) => advertisingController.getAllCampaigns(req, res),
);

// Portfolio endpoints
router.post(
  '/advertising/get-all-portfolios',
  authMiddleware,
  (req, res) => advertisingController.getPortfolios(req, res),
);
router.get(
  '/advertising/all-portfolios',
  authMiddleware,
  (req, res) => advertisingController.getAllPortfolios(req, res),
);

// Ad group endpoint
router.get(
  '/advertising/ad-group-list',
  authMiddleware,
  (req, res) => advertisingController.getAdGroups(req, res),
);

// Dashboard filter endpoint
router.get(
  '/advertising/dashboard/filters',
  authMiddleware,
  (req, res) => advertisingController.getDashboardFilters(req, res),
);

export default router;
