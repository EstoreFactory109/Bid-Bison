import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { advertisingController } from '../controllers/advertising.controller.js';

const router = Router();

// GET /api/v1/report/product-list
router.get('/report/product-list', authMiddleware, (req, res) =>
  advertisingController.getProductReportList(req, res),
);

// GET /api/v1/advertisement-report-type
router.get('/advertisement-report-type', authMiddleware, (req, res) =>
  advertisingController.getAdvertisementReportType(req, res),
);

export default router;
