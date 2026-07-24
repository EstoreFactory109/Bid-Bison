import { Router } from 'express';
import { emailPreferenceController } from '../controllers/email-preference.controller.js';

const router = Router();

// Public — no auth. Handles one-click unsubscribe links from email footers.
router.get('/unsubscribe', emailPreferenceController.unsubscribe);

export default router;
