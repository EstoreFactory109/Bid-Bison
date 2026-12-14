import type { Request, Response } from 'express';
import { EsfSessionError, esfSessionService } from '../services/esf-session.service.js';
import { logger } from '../utils/logger.js';

export const esfSessionController = {
  /** POST /api/v1/esf/session: the eStore Factory cookie in, the usual login payload out. Never logs the cookie. */
  async exchange(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const result = await esfSessionService.exchange(req.headers['cookie']);
      res.status(200).json({ success: true, ...result });
    } catch (err) {
      if (err instanceof EsfSessionError) {
        res.status(err.status).json({ success: false, code: err.code, message: err.message });
        return;
      }
      logger.error(`esf session: exchange failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ success: false, message: 'Sign-in failed. Please try again.' });
    }
  },
};
