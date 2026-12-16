import { Router } from 'express';
import type { Request, Response } from 'express';
import { switchedAdminMiddleware } from '../middleware/switched-admin.middleware.js';
import { scheduledReportService, ScheduledReportError } from '../services/scheduled-report.service.js';
import { exportLimiter } from '../middleware/rate-limit.middleware.js';
import { clientErrorMessage } from '../utils/client-error.util.js';

/**
 * Saved reports sent to an inbox on a schedule (list #93). Staff only while the PPC audit is
 * (an admin's or account manager's "Login as user"): the account is the one in the token.
 */
const router = Router();

function fail(res: Response, err: unknown, fallback: string): void {
  if (err instanceof ScheduledReportError) { res.status(err.status).json({ success: false, message: err.message }); return; }
  console.error('[scheduled-reports]', err instanceof Error ? err.message : err);
  res.status(500).json({ success: false, message: clientErrorMessage(err, fallback) });
}

const idOf = (req: Request): number => Number(req.params['id']);

router.get('/scheduled-reports', switchedAdminMiddleware, async (req: Request, res: Response) => {
  try {
    res.json({ data: await scheduledReportService.list(Number(req.user!.id)) });
  } catch (err) { fail(res, err, 'The scheduled reports could not be loaded.'); }
});

router.post('/scheduled-reports', switchedAdminMiddleware, async (req: Request, res: Response) => {
  try {
    const created = await scheduledReportService.create(Number(req.user!.id), Number(req.impersonatorId) || null, req.body);
    res.status(201).json({ data: created });
  } catch (err) { fail(res, err, 'The report could not be saved.'); }
});

router.put('/scheduled-reports/:id', switchedAdminMiddleware, async (req: Request, res: Response) => {
  try {
    if (!Number.isInteger(idOf(req))) { res.status(400).json({ success: false, message: 'Invalid id.' }); return; }
    res.json({ data: await scheduledReportService.update(Number(req.user!.id), idOf(req), req.body) });
  } catch (err) { fail(res, err, 'The report could not be saved.'); }
});

router.delete('/scheduled-reports/:id', switchedAdminMiddleware, async (req: Request, res: Response) => {
  try {
    if (!Number.isInteger(idOf(req))) { res.status(400).json({ success: false, message: 'Invalid id.' }); return; }
    await scheduledReportService.remove(Number(req.user!.id), idOf(req));
    res.json({ data: { removed: true } });
  } catch (err) { fail(res, err, 'The report could not be removed.'); }
});

// Builds the audit and mails it now (a test). Rate limited like the exports: an audit is heavy.
router.post('/scheduled-reports/:id/send-now', exportLimiter, switchedAdminMiddleware, async (req: Request, res: Response) => {
  try {
    if (!Number.isInteger(idOf(req))) { res.status(400).json({ success: false, message: 'Invalid id.' }); return; }
    await scheduledReportService.sendNow(Number(req.user!.id), idOf(req));
    res.json({ data: { sent: true } });
  } catch (err) { fail(res, err, 'The report could not be sent.'); }
});

export default router;
