import { Router } from 'express';
import type { Request, Response } from 'express';
import { agencyBrandingService, BrandingError } from '../services/agency-branding.service.js';
import { clientErrorMessage } from '../utils/client-error.util.js';
import { switchedAdminMiddleware } from '../middleware/switched-admin.middleware.js';

/** An agency's report branding (list #94). Agency accounts only; the agency is the one in the token. Staff only while the branded reports are (4.7f-0). */
const router = Router();

function fail(res: Response, err: unknown, fallback: string): void {
  if (err instanceof BrandingError) { res.status(err.status).json({ success: false, message: err.message }); return; }
  console.error('[agency-branding]', err instanceof Error ? err.message : err);
  res.status(500).json({ success: false, message: clientErrorMessage(err, fallback) });
}

router.get('/agency/branding', switchedAdminMiddleware, async (req: Request, res: Response) => {
  try { res.json({ data: await agencyBrandingService.get(String(req.user!.id)) }); }
  catch (err) { fail(res, err, 'The branding could not be loaded.'); }
});

router.put('/agency/branding', switchedAdminMiddleware, async (req: Request, res: Response) => {
  try { res.json({ data: await agencyBrandingService.save(String(req.user!.id), req.body) }); }
  catch (err) { fail(res, err, 'The branding could not be saved.'); }
});

router.delete('/agency/branding', switchedAdminMiddleware, async (req: Request, res: Response) => {
  try { await agencyBrandingService.remove(String(req.user!.id)); res.json({ data: { removed: true } }); }
  catch (err) { fail(res, err, 'The branding could not be removed.'); }
});

export default router;
