import { Router } from "express";
import { authMiddleware } from "../middleware/auth.middleware.js";
import { advertisingController } from "../controllers/advertising.controller.js";

const router = Router();

router.get("/recommendation-alerts", authMiddleware, (req, res) =>
  advertisingController.getRecommendationAlerts(req, res),
);
router.get("/recommendation-alerts/product-list", authMiddleware, (req, res) =>
  advertisingController.getRecommendationProductList(req, res),
);
router.get(
  "/recommendation-alerts/unread-notification",
  authMiddleware,
  (req, res) => advertisingController.getUnreadAlertCounts(req, res),
);
router.put(
  "/recommendation-alerts/update-unread-notification",
  authMiddleware,
  (req, res) => advertisingController.markAlertsRead(req, res),
);

export default router;
