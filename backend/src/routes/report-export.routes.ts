import { Router } from 'express';
import type { Request, Response } from 'express';
import { isReportSlug, reportExportService } from '../services/report-export.service.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { switchedAdminMiddleware } from '../middleware/switched-admin.middleware.js';
import { AUDIT_MAX_DAYS, ppcAuditPdfForUser } from '../services/ppc-audit.service.js';
import { ppcAuditDeckForUser } from '../services/ppc-audit-deck.service.js';
import { addDays, todayYmd } from '../utils/time.util.js';
import { clientErrorMessage } from '../utils/client-error.util.js';
import { harvestReviewService } from '../services/harvest-review.service.js';

const router = Router();

// All report-export routes require a valid JWT — user identity comes from the token,
// not from a guessable query parameter.
router.use(authMiddleware);

// Generic handler: GET /:slug?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD&marketplace_id=...
// User ID is taken from req.user (populated by authMiddleware), never from a query param.
async function handleExport(req: Request, res: Response, slug: string): Promise<void> {
  try {
    const userId = req.user?.id;
    if (!userId) {
      res.status(401).json({ success: false, message: 'Unauthorized' });
      return;
    }

    const { start_date, end_date, marketplace_id, profile_id } = req.query as Record<string, string>;

    if (!marketplace_id) {
      res.status(400).json({ success: false, message: 'Missing required parameter: marketplace_id' });
      return;
    }

    const buffer = await reportExportService.exportReport(
      userId,
      slug,
      start_date ?? '',
      end_date ?? '',
      marketplace_id,
      profile_id || undefined,
    );

    if (!buffer) {
      res.status(404).json({ success: false, message: 'No data found for the selected filters.' });
      return;
    }

    const filename = `${slug.replace('-export', '')}_${start_date ?? 'all'}_to_${end_date ?? 'all'}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err) {
    console.error(`[report-export] Error exporting ${slug}:`, err instanceof Error ? err.message : err);
    if (!res.headersSent) {
      res.status(500).json({ success: false, message: 'Export failed. Please try again.' });
    }
  }
}

// PPC audit (PDF). Defaults to the last 30 days ending yesterday. Staff only while it is tested
// (an admin's "Login as user"); a seller's own login is refused.
router.get('/ppc-audit-export', switchedAdminMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) { res.status(401).json({ success: false, message: 'Unauthorized' }); return; }
    const { start_date, end_date, marketplace_id } = req.query as Record<string, string | undefined>;
    if (!marketplace_id) { res.status(400).json({ success: false, message: 'Missing required parameter: marketplace_id' }); return; }
    const isDay = (v?: string): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
    if ((start_date && !isDay(start_date)) || (end_date && !isDay(end_date))) {
      res.status(400).json({ success: false, message: 'Dates must be YYYY-MM-DD.' }); return;
    }
    const to = end_date ?? addDays(todayYmd(), -1);
    const from = start_date ?? addDays(to, -29);
    if (from > to || (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1 > AUDIT_MAX_DAYS) {
      res.status(400).json({ success: false, message: `Choose a period of 1 to ${AUDIT_MAX_DAYS} days.` }); return;
    }
    const pdf = await ppcAuditPdfForUser(userId, marketplace_id, { from, to });
    if (!pdf) { res.status(404).json({ success: false, message: 'No data found for the selected filters.' }); return; }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="ppc-audit_${from}_to_${to}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('[report-export] PPC audit failed:', err instanceof Error ? err.message : err);
    if (!res.headersSent) res.status(500).json({ success: false, message: clientErrorMessage(err, 'The audit could not be built. Please try again.') });
  }
});

// PPC audit as a PowerPoint deck (same audit, same period rules and guard as the PDF above).
router.get('/ppc-audit-deck-export', switchedAdminMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) { res.status(401).json({ success: false, message: 'Unauthorized' }); return; }
    const { start_date, end_date, marketplace_id } = req.query as Record<string, string | undefined>;
    if (!marketplace_id) { res.status(400).json({ success: false, message: 'Missing required parameter: marketplace_id' }); return; }
    const isDay = (v?: string): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
    if ((start_date && !isDay(start_date)) || (end_date && !isDay(end_date))) {
      res.status(400).json({ success: false, message: 'Dates must be YYYY-MM-DD.' }); return;
    }
    const to = end_date ?? addDays(todayYmd(), -1);
    const from = start_date ?? addDays(to, -29);
    if (from > to || (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1 > AUDIT_MAX_DAYS) {
      res.status(400).json({ success: false, message: `Choose a period of 1 to ${AUDIT_MAX_DAYS} days.` }); return;
    }
    const deck = await ppcAuditDeckForUser(userId, marketplace_id, { from, to });
    if (!deck) { res.status(404).json({ success: false, message: 'No data found for the selected filters.' }); return; }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    res.setHeader('Content-Disposition', `attachment; filename="ppc-audit_${from}_to_${to}.pptx"`);
    res.send(deck);
  } catch (err) {
    console.error('[report-export] PPC audit deck failed:', err instanceof Error ? err.message : err);
    if (!res.headersSent) res.status(500).json({ success: false, message: clientErrorMessage(err, 'The slides could not be built. Please try again.') });
  }
});

// Harvesting review sheet (Excel): search terms that sold, whether a keyword for them exists, what to
// do. Built by B Mate's export_report. Defaults to the last 30 days ending yesterday, at most 90 days.
router.get('/harvest-review-export', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) { res.status(401).json({ success: false, message: 'Unauthorized' }); return; }
    const { start_date, end_date, marketplace_id } = req.query as Record<string, string | undefined>;
    if (!marketplace_id) { res.status(400).json({ success: false, message: 'Missing required parameter: marketplace_id' }); return; }
    const isDay = (v?: string): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
    if ((start_date && !isDay(start_date)) || (end_date && !isDay(end_date))) {
      res.status(400).json({ success: false, message: 'Dates must be YYYY-MM-DD.' }); return;
    }
    const to = end_date ?? addDays(todayYmd(), -1);
    const from = start_date ?? addDays(to, -29);
    if (from > to || (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1 > 90) {
      res.status(400).json({ success: false, message: 'Choose a period of 1 to 90 days.' }); return;
    }
    const file = await harvestReviewService.xlsxForUser(userId, marketplace_id, { from, to });
    if (!file) { res.status(404).json({ success: false, message: 'No search term sold twice or more in that period.' }); return; }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="harvest-review_${from}_to_${to}.xlsx"`);
    res.send(file);
  } catch (err) {
    console.error('[report-export] harvest review failed:', err instanceof Error ? err.message : err);
    if (!res.headersSent) res.status(500).json({ success: false, message: clientErrorMessage(err, 'The file could not be built. Please try again.') });
  }
});

// On-screen preview of a report on the Advertisement Report page: the first rows of exactly
// what the download holds, and how many rows the download has. Same query parameters.
router.get('/report-preview/:slug', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) { res.status(401).json({ success: false, message: 'Unauthorized' }); return; }
    const slug = String(req.params['slug'] ?? '');
    if (!isReportSlug(slug)) { res.status(404).json({ success: false, message: 'Unknown report type.' }); return; }
    const { start_date, end_date, marketplace_id, profile_id } = req.query as Record<string, string | undefined>;
    if (!marketplace_id) { res.status(400).json({ success: false, message: 'Missing required parameter: marketplace_id' }); return; }
    const isDay = (v?: string): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
    if (slug !== 'product-report-export' && (!isDay(start_date) || !isDay(end_date))) {
      res.status(400).json({ success: false, message: 'Dates must be YYYY-MM-DD.' }); return;
    }
    const data = await reportExportService.previewReport(
      userId, slug, start_date ?? '', end_date ?? '', marketplace_id, profile_id || undefined,
    );
    if (!data) { res.status(404).json({ success: false, message: 'Report not found.' }); return; }
    res.json({ data });
  } catch (err) {
    console.error('[report-export] preview failed:', err instanceof Error ? err.message : err);
    if (!res.headersSent) res.status(500).json({ success: false, message: clientErrorMessage(err, 'The preview could not be loaded. Please try again.') });
  }
});

// Sponsored Products
router.get('/sp-campaigns-report-export',          (req, res) => handleExport(req, res, 'sp-campaigns-report-export'));
router.get('/sp-advertised-product-report-export', (req, res) => handleExport(req, res, 'sp-advertised-product-report-export'));
router.get('/sp-ad-group-report-export',           (req, res) => handleExport(req, res, 'sp-ad-group-report-export'));
router.get('/sp-keywords-report-export',           (req, res) => handleExport(req, res, 'sp-keywords-report-export'));
router.get('/sp-search-term-report-export',        (req, res) => handleExport(req, res, 'sp-search-term-report-export'));
router.get('/sp-targeting-report-export',          (req, res) => handleExport(req, res, 'sp-targeting-report-export'));
router.get('/sp-campaign-placement-report-export', (req, res) => handleExport(req, res, 'sp-campaign-placement-report-export'));
router.get('/sp-purchased-product-report-export',  (req, res) => handleExport(req, res, 'sp-purchased-product-report-export'));

// Sponsored Brands
router.get('/sb-campaigns-report-export',          (req, res) => handleExport(req, res, 'sb-campaigns-report-export'));
router.get('/sb-ad-group-report-export',           (req, res) => handleExport(req, res, 'sb-ad-group-report-export'));
router.get('/sb-keywords-report-export',           (req, res) => handleExport(req, res, 'sb-keywords-report-export'));
router.get('/sb-purchased-product-report-export',  (req, res) => handleExport(req, res, 'sb-purchased-product-report-export'));

// Sponsored Display
router.get('/sd-campaigns-report-export',          (req, res) => handleExport(req, res, 'sd-campaigns-report-export'));
router.get('/sd-ad-group-report-export',           (req, res) => handleExport(req, res, 'sd-ad-group-report-export'));
router.get('/sd-targeting-report-export',          (req, res) => handleExport(req, res, 'sd-targeting-report-export'));
router.get('/sd-advertised-product-report-export', (req, res) => handleExport(req, res, 'sd-advertised-product-report-export'));

// Sponsored TV
router.get('/st-campaigns-report-export',          (req, res) => handleExport(req, res, 'st-campaigns-report-export'));
router.get('/st-targeting-report-export',          (req, res) => handleExport(req, res, 'st-targeting-report-export'));

// Inventory
router.get('/product-report-export',               (req, res) => handleExport(req, res, 'product-report-export'));

export default router;
