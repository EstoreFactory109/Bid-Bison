import { Router, type Request } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { accountNoticeService } from '../services/account-notice.service.js';
import { logger } from '../utils/logger.js';

/**
 * One-off account notices (services/account-notice.service.ts). Mounted above the data
 * guards: a locked or lapsed account must still be shown its notice.
 */
const router = Router();

// GET /api/v1/notices/pending
router.get('/notices/pending', authMiddleware, async (req, res) => {
  try {
    const notice = await accountNoticeService.pending(Number(req.user!.id));
    res.json({ data: notice });
  } catch (err) {
    logger.warn(`notices: pending failed userId=${req.user?.id}: ${(err as Error).message}`);
    res.json({ data: null });
  }
});

// POST /api/v1/notices/:id/seen
router.post('/notices/:id/seen', authMiddleware, async (req, res) => {
  // An admin looking in through "Login as user" must not use up the seller's notice.
  if ((req as Request & { impersonated?: boolean }).impersonated) {
    res.json({ data: { seen: false, reason: 'admin session' } });
    return;
  }
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ success: false, message: 'Notice id is required' });
    return;
  }
  try {
    const seen = await accountNoticeService.markSeen(Number(req.user!.id), id);
    res.json({ data: { seen } });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

export default router;
