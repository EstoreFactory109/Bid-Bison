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

// Dashboard analytics endpoints
router.get(
  '/advertising/dashboard/cards',
  authMiddleware,
  (req, res) => advertisingController.getDashboardCards(req, res),
);
router.get(
  '/advertising/dashboard/performance-metrics',
  authMiddleware,
  (req, res) => advertisingController.getPerformanceMetrics(req, res),
);
router.get(
  '/advertising/dashboard/daily-trend',
  authMiddleware,
  (req, res) => advertisingController.getDailyTrend(req, res),
);
router.get(
  '/advertising/dashboard/active-campaigns',
  authMiddleware,
  (req, res) => advertisingController.getActiveCampaigns(req, res),
);
router.get(
  '/advertising/dashboard/targeting',
  authMiddleware,
  (req, res) => advertisingController.getTargetingData(req, res),
);
router.get(
  '/advertising/dashboard/top-search-term',
  authMiddleware,
  (req, res) => advertisingController.getTopSearchTerms(req, res),
);
router.get(
  '/advertising/dashboard/active-keywords',
  authMiddleware,
  (req, res) => advertisingController.getActiveKeywords(req, res),
);

// Campaign analytics endpoints
router.get(
  '/advertising/campaigns/analytics',
  authMiddleware,
  (req, res) => advertisingController.getCampaignAnalytics(req, res),
);
router.get(
  '/advertising/campaigns/list',
  authMiddleware,
  (req, res) => advertisingController.getCampaignsList(req, res),
);
router.get(
  '/advertising/campaigns/export',
  authMiddleware,
  (req, res) => advertisingController.exportCampaigns(req, res),
);

export default router;
