import { Router } from 'express';
import { agencyBroadcastController } from '../controllers/agency-broadcast.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';

const router = Router();

router.get( '/agency/broadcast/marketplaces',               authMiddleware, (req, res) => agencyBroadcastController.getMarketplaces(req, res));
router.get( '/agency/broadcast/applied-strategies',         authMiddleware, (req, res) => agencyBroadcastController.getAppliedStrategies(req, res));
router.get( '/agency/broadcast/ai-strategy/client-details', authMiddleware, (req, res) => agencyBroadcastController.getAiStrategyClientDetails(req, res));
router.post(  '/agency/broadcast/ai-strategy',   authMiddleware, (req, res) => agencyBroadcastController.broadcastAiStrategy(req, res));
router.delete('/agency/broadcast/ai-strategy',   authMiddleware, (req, res) => agencyBroadcastController.deleteAgencyStrategy(req, res));
router.post('/agency/broadcast/rule',          authMiddleware, (req, res) => agencyBroadcastController.broadcastRule(req, res));
router.post('/agency/broadcast/day-parting',   authMiddleware, (req, res) => agencyBroadcastController.broadcastDayParting(req, res));

export default router;
