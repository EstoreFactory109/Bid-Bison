/**
 * Account max bid per ad type (Keyword Report > Max bids). Under /api/v1 with dataGuard:
 * saving can lower live bids on Amazon.
 */
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { maxBidController } from '../controllers/max-bid.controller.js';

const router = Router();

router.get('/max-bids/preview', authMiddleware, (req, res) => maxBidController.preview(req, res));
router.get('/max-bids', authMiddleware, (req, res) => maxBidController.get(req, res));
router.put('/max-bids', authMiddleware, (req, res) => maxBidController.save(req, res));
router.post('/max-bids/lower', authMiddleware, (req, res) => maxBidController.lower(req, res));

export default router;
