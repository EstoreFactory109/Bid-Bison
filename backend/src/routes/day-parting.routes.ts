import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { advertisingController } from '../controllers/advertising.controller.js';

const router = Router();

// GET /api/v1/day-parting/get-day-parting-configuration/:id
router.get('/day-parting/get-day-parting-configuration/:id', authMiddleware, (req, res) =>
  advertisingController.getDaypartingConfigurationById(req, res),
);

// GET /api/v1/day-parting/get-keyword-list
router.get('/day-parting/get-keyword-list', authMiddleware, (req, res) =>
  advertisingController.getDaypartingKeywordListLegacy(req, res),
);

// POST /api/v1/day-parting/get-keyword-list — same handler; POST avoids URL-length CORS failures
router.post('/day-parting/get-keyword-list', authMiddleware, (req, res) =>
  advertisingController.getDaypartingKeywordListLegacy(req, res),
);

// GET /api/v1/day-parting/action-logs
router.get('/day-parting/action-logs', authMiddleware, (req, res) =>
  advertisingController.getDaypartingActionLogsList(req, res),
);

export default router;
