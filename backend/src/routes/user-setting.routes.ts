import { Router } from "express";
import { authMiddleware } from "../middleware/auth.middleware.js";
import { blockAccountManagerMiddleware } from "../middleware/account-manager.middleware.js";
import { userSettingController } from "../controllers/user-setting.controller.js";

const router = Router();

router.get("/user-credentials", authMiddleware, (req, res) =>
  userSettingController.getUserCredentials(req, res),
);

router.post(
  "/user-credential/generate-refresh-token",
  authMiddleware, blockAccountManagerMiddleware,
  (req, res) => userSettingController.generateRefreshToken(req, res),
);

router.post(
  "/user-credential/update-sp-credential",
  authMiddleware, blockAccountManagerMiddleware,
  (req, res) => userSettingController.updateSpCredential(req, res),
);

router.post(
  "/user-credential/generate-refresh-ad-token",
  authMiddleware, blockAccountManagerMiddleware,
  (req, res) => userSettingController.generateAdRefreshToken(req, res),
);

router.post("/user-credential/save-ad-profile", authMiddleware, blockAccountManagerMiddleware, (req, res) =>
  userSettingController.saveAdProfile(req, res),
);

router.delete("/user-credential/:id", authMiddleware, blockAccountManagerMiddleware, (req, res) =>
  userSettingController.deleteCredential(req, res),
);

export default router;
