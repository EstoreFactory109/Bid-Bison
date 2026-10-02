import { Router } from 'express';
import { emailPreferenceController } from '../controllers/email-preference.controller.js';

const router = Router();

// Public — no auth. Handles one-click unsubscribe links from email footers.
router.get('/unsubscribe', emailPreferenceController.unsubscribe);
// RFC 8058 one-click: what mailbox providers call from their own Unsubscribe button.
router.post('/unsubscribe', emailPreferenceController.oneClickUnsubscribe);

export default router;
