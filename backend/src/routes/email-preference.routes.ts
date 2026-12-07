import { Router } from 'express';
import { emailPreferenceController } from '../controllers/email-preference.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';

const router = Router();

// Email footer link opened in a browser: sends it to the app's /unsubscribe page (sign in first).
router.get('/unsubscribe', emailPreferenceController.unsubscribe);
// That page, signed in: unsubscribes only the signed-in account the link was sent to.
router.post('/email-preferences/unsubscribe', authMiddleware, emailPreferenceController.confirmUnsubscribe);
// RFC 8058 one-click: what mailbox providers call from their own Unsubscribe button.
router.post('/unsubscribe', emailPreferenceController.oneClickUnsubscribe);
// The weekly report's "Change how often" page.
router.get('/email-preferences', emailPreferenceController.preferences);
router.post('/email-preferences', emailPreferenceController.updatePreferences);

export default router;
