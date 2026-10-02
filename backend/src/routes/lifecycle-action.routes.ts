import { Router } from 'express';
import { lifecycleActionController } from '../controllers/lifecycle-action.controller.js';

const router = Router();

// Public — no auth. One-click links in the cancel-flow emails; the signed token
// is the credential. GET renders a page that POSTs; only the POST changes state.
router.get('/lifecycle/cancel/confirm', lifecycleActionController.confirmPage);
router.post('/lifecycle/cancel/confirm', lifecycleActionController.confirm);
router.get('/lifecycle/cancel/reason', lifecycleActionController.reasonPage);
router.post('/lifecycle/cancel/reason', lifecycleActionController.reason);

export default router;
