/**
 * B Mate routes. Only for an admin inside a seller's account through "Login as user"
 * (switchedAdminMiddleware); the account is the session's user. Changes run only through
 * /bmate/actions/:id/confirm, after the admin presses Confirm.
 *
 * Mounted without dataGuard on purpose: an admin may need B Mate on a locked account too.
 */
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { switchedAdminMiddleware } from '../middleware/switched-admin.middleware.js';
import { bmateController } from '../controllers/bmate.controller.js';

const router = Router();
const guard = [authMiddleware, switchedAdminMiddleware] as const;

router.get('/bmate/marketplaces',           ...guard, (req, res) => bmateController.marketplaces(req, res));
router.get('/bmate/settings',               ...guard, (req, res) => bmateController.settings(req, res));
router.put('/bmate/settings',               ...guard, (req, res) => bmateController.saveSettings(req, res));
router.get('/bmate/summary',                ...guard, (req, res) => bmateController.summary(req, res));
router.get('/bmate/conversations',          ...guard, (req, res) => bmateController.conversations(req, res));
router.get('/bmate/conversations/:id',      ...guard, (req, res) => bmateController.conversation(req, res));
router.delete('/bmate/conversations/:id',   ...guard, (req, res) => bmateController.deleteConversation(req, res));
router.post('/bmate/chat',                  ...guard, (req, res) => bmateController.chat(req, res));
router.post('/bmate/chat/stream',           ...guard, (req, res) => bmateController.chatStream(req, res));
router.post('/bmate/tasks',                 ...guard, (req, res) => bmateController.startTask(req, res));
router.get('/bmate/tasks/:id',              ...guard, (req, res) => bmateController.task(req, res));
router.post('/bmate/actions/:id/confirm',   ...guard, (req, res) => bmateController.decide(req, res));
router.post('/bmate/actions/:id/cancel',    ...guard, (req, res) => bmateController.decide(req, res));

export default router;
