import { Router } from 'express';
import { emailPreferenceController } from '../controllers/email-preference.controller.js';

const router = Router();

// Public — no auth. Handles one-click unsubscribe links from email footers.
router.get('/unsubscribe', emailPreferenceController.unsubscribe);
// RFC 8058 one-click: what mailbox providers call from their own Unsubscribe button.
router.post('/unsubscribe', emailPreferenceController.oneClickUnsubscribe);
// The weekly report's "Change how often" page.
router.get('/email-preferences', emailPreferenceController.preferences);
router.post('/email-preferences', emailPreferenceController.updatePreferences);

export default router;
