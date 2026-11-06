import type { Request, Response } from 'express';
import { salesHeatmapService } from '../services/sales-heatmap.service.js';
import { logger } from '../utils/logger.js';

export const salesHeatmapController = {
  /** GET /api/v1/day-parting/sales-heatmap?marketplace_id=&campaign_ids=a,b&days=60 */
  async heatmap(req: Request, res: Response): Promise<void> {
    const marketplaceId = String(req.query['marketplace_id'] ?? '').trim();
    if (!marketplaceId) {
      res.status(400).json({ success: false, message: 'marketplace_id is required' });
      return;
    }
    const campaignIds = String(req.query['campaign_ids'] ?? '')
      .split(',').map((s) => s.trim()).filter((s) => /^\d+$/.test(s)).slice(0, 500);
    try {
      const data = await salesHeatmapService.heatmap(req.user!.id, {
        marketplaceId, campaignIds, days: Number(req.query['days']) || undefined,
      });
      res.status(200).json({ success: true, data });
    } catch (err) {
      logger.error(`sales-heatmap: failed for user=${req.user?.id}: ${(err as Error).message}`);
      res.status(500).json({ success: false, message: 'Could not load sales by hour' });
    }
  },
};
