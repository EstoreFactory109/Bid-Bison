import type { NextFunction, Request, Response } from 'express';
import { capToThrough, esfDataStateService } from '../services/esf-data-state.service.js';

/**
 * Central fetch, "one last updated date": when eStore Factory says the seller's data is complete only up to an earlier day
 * than a dashboard request ends on (`esf_data_state`), the answer carries that day in the `X-Data-Through` header so the page
 * can say "data up to <day>". The range the user picked is NOT changed: moving it silently showed other dates than the picker.
 * No row, or a range ending on or before that day = no header. Never fails a request.
 */
export async function esfDataThroughMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const q = req.query as Record<string, unknown>;
    const end = typeof q.end_date === 'string' ? q.end_date.slice(0, 10) : '';
    const marketplaceId = typeof q.marketplace_id === 'string' ? q.marketplace_id : '';
    const userId = Number(req.user?.id);
    if (end && marketplaceId && Number.isFinite(userId)) {
      const through = await esfDataStateService.getDataThrough(userId, marketplaceId);
      const capped = capToThrough(end, through);
      if (capped !== end) res.setHeader('X-Data-Through', capped);
    }
  } catch { /* never block a page on this */ }
  next();
}
