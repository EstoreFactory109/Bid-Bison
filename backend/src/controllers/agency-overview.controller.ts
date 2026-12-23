import type { Request, Response } from 'express';
import { agencyOverviewService } from '../services/agency-overview.service.js';
import { agencyAskService } from '../services/agency-ask.service.js';
import { forbidden, serverError } from '../utils/response.util.js';
import { clientErrorMessage } from '../utils/client-error.util.js';

export const agencyOverviewController = {
  // POST /api/v1/agency/ask { question, days }
  async ask(req: Request, res: Response): Promise<void> {
    try {
      const body = (req.body ?? {}) as { question?: unknown; days?: unknown };
      const days = Number(body.days ?? 30);
      const data = await agencyAskService.ask(req.user!.id, String(body.question ?? ''), Number.isFinite(days) ? days : 30);
      res.status(200).json({ status: true, data });
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      if (message.startsWith('Forbidden')) { forbidden(res, message); return; }
      if (message === 'Type a question.' || message.startsWith('Asking needs')) { res.status(400).json({ status: false, message }); return; }
      serverError(res, clientErrorMessage(err, 'The question could not be answered. Please try again.'));
    }
  },

  // GET /api/v1/agency/overview?days=30
  async getOverview(req: Request, res: Response): Promise<void> {
    try {
      const days = Number(req.query['days'] ?? 30);
      const data = await agencyOverviewService.overview(req.user!.id, Number.isFinite(days) ? days : 30);
      res.status(200).json({ status: true, data });
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      if (message.startsWith('Forbidden')) { forbidden(res, message); return; }
      serverError(res, clientErrorMessage(err, 'The overview could not be built. Please try again.'));
    }
  },
};
