import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { pool } from '../config/db.js';
import { aiHealthService } from '../services/ai-health.service.js';
import { aiImpactService } from '../services/ai-impact.service.js';
import { logger } from '../utils/logger.js';

export const aiHealthController = {
  /** GET /api/v1/admin/ai-health?fresh=1 : every account the AI manages, problems first. */
  async report(req: Request, res: Response): Promise<void> {
    try {
      const data = await aiHealthService.report({ fresh: req.query['fresh'] === '1' });
      res.status(200).json({ data });
    } catch (err) {
      logger.error(`ai-health: report failed: ${(err as Error).message}`);
      res.status(500).json({ status: false, message: 'Could not load AI health' });
    }
  },

  /** GET /api/v1/admin/ai-health/:userId/impact?marketplace_id= : the AI's measured effect for one account. */
  async impact(req: Request, res: Response): Promise<void> {
    try {
      const userId = Number(req.params['userId']);
      const marketplaceId = String(req.query['marketplace_id'] ?? '');
      if (!userId || !marketplaceId) { res.status(400).json({ status: false, message: 'userId and marketplace_id are required' }); return; }
      const [rows] = await pool.query<RowDataPacket[]>('SELECT db_name FROM users WHERE id = ? AND deleted_at IS NULL', [userId]);
      const dbName = String(rows[0]?.['db_name'] ?? '');
      if (!dbName) { res.status(404).json({ status: false, message: 'That account has no database' }); return; }
      res.status(200).json({ data: await aiImpactService.impact(dbName, marketplaceId) });
    } catch (err) {
      logger.error(`ai-health: impact failed: ${(err as Error).message}`);
      res.status(500).json({ status: false, message: 'Could not measure the AI for that account' });
    }
  },
};
