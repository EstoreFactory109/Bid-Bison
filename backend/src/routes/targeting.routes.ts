import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { advertisingController } from '../controllers/advertising.controller.js';

const router = Router();

// GET /api/v1/targeting/keyword-list
router.get('/targeting/keyword-list', authMiddleware, (req, res) =>
  advertisingController.getTargetingKeywordList(req, res),
);

// GET /api/v1/targeting/keyword-search-term
router.get('/targeting/keyword-search-term', authMiddleware, (req, res) =>
  advertisingController.getTargetingSearchTermList(req, res),
);

// GET /api/v1/targeting/product-search-term
router.get('/targeting/product-search-term', authMiddleware, (req, res) =>
  advertisingController.getTargetingProductSearchTermList(req, res),
);

// GET /api/v1/targeting/product-audience-list
// SP product/category/auto targets + SD product/audience targets (no keywords).
router.get('/targeting/product-audience-list', authMiddleware, (req, res) =>
  advertisingController.getTargetingProductAudienceList(req, res),
);

// POST /api/v1/targeting/sync
router.post('/targeting/sync', authMiddleware, (req, res) =>
  advertisingController.triggerTargetingSync(req, res),
);

export default router;
