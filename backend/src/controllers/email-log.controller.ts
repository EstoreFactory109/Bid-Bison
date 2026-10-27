import type { Request, Response } from 'express';
import { emailLogService } from '../services/email-log.service.js';
import { logger } from '../utils/logger.js';

const optionalInt = (v: unknown): number | undefined => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) ? Math.floor(n) : undefined;
};

export const emailLogController = {
  /** GET /api/v1/admin/email-logs/:id — one log with the email exactly as it was sent. */
  async get(req: Request, res: Response): Promise<void> {
    try {
      const id = optionalInt(req.params['id']);
      if (!id) { res.status(400).json({ status: false, message: 'A log id is required' }); return; }
      const data = await emailLogService.get(id);
      if (!data) { res.status(404).json({ status: false, message: 'That email log was not found' }); return; }
      res.status(200).json({ data });
    } catch (err) {
      logger.error(`email-log: get failed: ${(err as Error).message}`);
      res.status(500).json({ status: false, message: 'Could not load that email' });
    }
  },

  /** GET /api/v1/admin/email-logs?search=&from=&to=&status=&page=&per-page= (from/to: unix seconds). */
  async list(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as Record<string, string | undefined>;
      const data = await emailLogService.list({
        search:   q['search'],
        from:     optionalInt(q['from']),
        to:       optionalInt(q['to']),
        status:   q['status'],
        page:     optionalInt(q['page']),
        pageSize: optionalInt(q['per-page'] ?? q['per_page']),
      });
      res.status(200).json(data);
    } catch (err) {
      logger.error(`email-log: list failed: ${(err as Error).message}`);
      res.status(500).json({ status: false, message: 'Could not load email logs' });
    }
  },
};
