import type { Request, Response } from 'express';
import { userActivityService } from '../services/user-activity.service.js';
import { clientErrorMessage } from '../utils/client-error.util.js';
import { logger } from '../utils/logger.js';

export const userActivityController = {
  /**
   * POST /api/v1/activity/ping { type: 'view' | 'beat', visitId, activityId, path, via?, agency_id? }
   * Fire and forget from the browser: always 204, never an error body the app has to handle.
   */
  async ping(req: Request, res: Response): Promise<void> {
    try {
      const b = (req.body ?? {}) as Record<string, unknown>;
      await userActivityService.recordPing({
        userId: req.user?.id,
        impersonatorId: req.impersonatorId,
        impersonatorRole: req.impersonatorRole,
        type: b['type'],
        visitId: b['visitId'],
        activityId: b['activityId'],
        path: b['path'],
        via: b['via'],
        agencyId: b['agency_id'],
      });
    } catch (err) {
      logger.warn(`activity: ping not recorded for user ${req.user?.id}: ${(err as Error).message}`);
    }
    res.status(204).end();
  },

  /** GET /api/v1/admin/user-activity?since=1h|24h|7d|30d&search= */
  async overview(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as Record<string, string | undefined>;
      const data = await userActivityService.overview({ since: q['since'], search: q['search'] });
      res.status(200).json({ data });
    } catch (err) {
      logger.error(`activity: overview failed: ${(err as Error).message}`);
      res.status(500).json({ status: false, message: clientErrorMessage(err, 'Could not load user activity') });
    }
  },

  /** GET /api/v1/admin/user-activity/users/:userId?days=7|30|90 */
  async timeline(req: Request, res: Response): Promise<void> {
    try {
      const data = await userActivityService.timeline(String(req.params['userId'] ?? ''), { days: req.query['days'] });
      if (!data) { res.status(404).json({ status: false, message: 'User not found' }); return; }
      res.status(200).json({ data });
    } catch (err) {
      logger.error(`activity: timeline failed: ${(err as Error).message}`);
      res.status(500).json({ status: false, message: clientErrorMessage(err, 'Could not load this activity') });
    }
  },
};
