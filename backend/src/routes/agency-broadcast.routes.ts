import { Router } from 'express';
import { agencyBroadcastController } from '../controllers/agency-broadcast.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';

const router = Router();

router.get( '/agency/broadcast/marketplaces',               authMiddleware, (req, res) => agencyBroadcastController.getMarketplaces(req, res));
router.get( '/agency/broadcast/applied-strategies',         authMiddleware, (req, res) => agencyBroadcastController.getAppliedStrategies(req, res));
router.get( '/agency/broadcast/ai-strategy/client-details', authMiddleware, (req, res) => agencyBroadcastController.getAiStrategyClientDetails(req, res));
router.post(  '/agency/broadcast/ai-strategy',   authMiddleware, (req, res) => agencyBroadcastController.broadcastAiStrategy(req, res));
router.delete('/agency/broadcast/ai-strategy',   authMiddleware, (req, res) => agencyBroadcastController.deleteAgencyStrategy(req, res));
router.get(   '/agency/broadcast/applied-rules',             authMiddleware, (req, res) => agencyBroadcastController.getAppliedRules(req, res));
router.get(   '/agency/broadcast/rule/details',              authMiddleware, (req, res) => agencyBroadcastController.getRuleDetails(req, res));
router.get(   '/agency/broadcast/rule/client-details',       authMiddleware, (req, res) => agencyBroadcastController.getRuleClientDetails(req, res));
router.post(  '/agency/broadcast/rule',                      authMiddleware, (req, res) => agencyBroadcastController.broadcastRule(req, res));
router.put(   '/agency/broadcast/rule/status',               authMiddleware, (req, res) => agencyBroadcastController.updateAgencyRuleStatus(req, res));
router.delete('/agency/broadcast/rule',                      authMiddleware, (req, res) => agencyBroadcastController.deleteAgencyRule(req, res));
router.post('/agency/broadcast/day-parting',   authMiddleware, (req, res) => agencyBroadcastController.broadcastDayParting(req, res));

export default router;
