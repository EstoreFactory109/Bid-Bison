/**
 * rule-preset.routes.ts — "AI Strategies" endpoints (additive).
 *
 * Mounted under /api/v1. Entirely separate from rule.routes.ts; the existing custom
 * rule endpoints are untouched. Activation/deactivation/delete are provided here for a
 * self-contained feature, but they reuse the same repository methods as custom rules.
 */

import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { rulePresetController } from '../controllers/rule-preset.controller.js';

const router = Router();

router.get('/rule-presets', authMiddleware, (req, res) =>
  rulePresetController.listPresets(req, res),
);
router.get('/rule-presets/active', authMiddleware, (req, res) =>
  rulePresetController.listActive(req, res),
);
// Before '/rule-presets/:id/...' so 'overlaps' is never read as an id.
router.get('/rule-presets/overlaps', authMiddleware, (req, res) =>
  rulePresetController.listOverlaps(req, res),
);
router.get('/rule-presets/campaign-owners', authMiddleware, (req, res) =>
  rulePresetController.listCampaignOwners(req, res),
);
router.post('/rule-presets/overlaps/resolve', authMiddleware, (req, res) =>
  rulePresetController.resolveOverlap(req, res),
);
router.post('/rule-presets/overlaps/resolve-all', authMiddleware, (req, res) =>
  rulePresetController.resolveOverlapAll(req, res),
);
router.post('/rule-presets/apply', authMiddleware, (req, res) =>
  rulePresetController.applyPreset(req, res),
);
router.post('/rule-presets/bulk-apply', authMiddleware, (req, res) =>
  rulePresetController.bulkApplyPreset(req, res),
);
router.post('/rule-presets/:id/preview', authMiddleware, (req, res) =>
  rulePresetController.previewStrategy(req, res),
);
router.get('/rule-presets/:id/insights', authMiddleware, (req, res) =>
  rulePresetController.insights(req, res),
);
router.put('/rule-presets/:id/change', authMiddleware, (req, res) =>
  rulePresetController.changeStrategy(req, res),
);
router.patch('/rule-presets/:id/status', authMiddleware, (req, res) =>
  rulePresetController.setStatus(req, res),
);
router.delete('/rule-presets/:id', authMiddleware, (req, res) =>
  rulePresetController.deleteStrategy(req, res),
);

export default router;
