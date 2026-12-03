import type { Request, Response } from 'express';
import { agencyOverviewService } from '../services/agency-overview.service.js';
import { forbidden, serverError } from '../utils/response.util.js';
import { clientErrorMessage } from '../utils/client-error.util.js';

export const agencyOverviewController = {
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
