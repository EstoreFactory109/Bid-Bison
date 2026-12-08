import { Router } from "express";
import { authMiddleware } from "../middleware/auth.middleware.js";
import { advertisingController } from "../controllers/advertising.controller.js";

const router = Router();

router.get(
  "/rule-management/get-create-rule-dd-values",
  authMiddleware,
  (req, res) => advertisingController.getRuleDropDownData(req, res),
);
router.get("/rule-management/get-rules", authMiddleware, (req, res) =>
  advertisingController.listRules(req, res),
);
router.get("/rule-management/get-rule/:id", authMiddleware, (req, res) =>
  advertisingController.getRule(req, res),
);
router.post("/rule-management/create-rule", authMiddleware, (req, res) =>
  advertisingController.createRule(req, res),
);
router.put("/rule-management/update-rule/:id", authMiddleware, (req, res) =>
  advertisingController.updateRule(req, res),
);
router.delete("/rule-management/master-rule/:id", authMiddleware, (req, res) =>
  advertisingController.deleteRule(req, res),
);
router.put(
  "/rule-management/update-status-rule/:id",
  authMiddleware,
  (req, res) => advertisingController.updateRuleStatus(req, res),
);
router.post("/rule-management/run-rule/:id", authMiddleware, (req, res) =>
  advertisingController.runRule(req, res),
);
router.get(
  "/rule-management/get-applied-rule-logs",
  authMiddleware,
  (req, res) => advertisingController.getAppliedRuleLogs(req, res),
);
router.get("/rule-management/get-action-logs", authMiddleware, (req, res) =>
  advertisingController.getActionLogs(req, res),
);
router.get("/rule-management/get-target-list", authMiddleware, (req, res) =>
  advertisingController.getTargetList(req, res),
);
// What other stock rules already watch (the stock rule form greys those products out).
router.get("/rule-management/stock-rule-taken", authMiddleware, (req, res) =>
  advertisingController.stockRuleTaken(req, res),
);
// Feeds the product picker on a 'products'-scoped (inventory guard) sub-rule.
router.get("/rule-management/get-advertised-asins", authMiddleware, (req, res) =>
  advertisingController.getAdvertisedAsinList(req, res),
);

router.post("/rule-management/budget/get-recommended-events", authMiddleware, (req, res) =>
  advertisingController.getBudgetRecommendedEvents(req, res),
);

router.post("/rule-management/:id/add-campaigns", authMiddleware, (req, res) =>
  advertisingController.addCampaignsToRule(req, res),
);

export default router;
