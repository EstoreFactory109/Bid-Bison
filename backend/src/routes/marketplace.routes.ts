import { Router } from 'express';
import { marketplaceController } from '../controllers/marketplace.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';

const router = Router();

router.get('/get-marketplace-by-credential', authMiddleware, (req, res) => marketplaceController.getByCredential(req, res));
router.get('/get-marketplace-by-region',                     (req, res) => marketplaceController.getByRegion(req, res));

export default router;
