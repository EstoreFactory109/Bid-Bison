import type { NextFunction, Request, Response } from 'express';
import { capToThrough, esfDataStateService } from '../services/esf-data-state.service.js';

/**
 * Central fetch, "one last updated date": a dashboard request's window (and the previous period's) moves back by the same number of days so it ends
 * at the day eStore Factory says every kind of the seller's data is complete (`esf_data_state`), so Bid Bison never shows a day
 * SellerQI and Refunzo do not have yet. No row = unchanged (the app's own data decides, as before). Never fails a request.
 */
export async function esfDataThroughMiddleware(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const q = req.query as Record<string, unknown>;
    const end = typeof q.end_date === 'string' ? q.end_date.slice(0, 10) : '';
    const marketplaceId = typeof q.marketplace_id === 'string' ? q.marketplace_id : '';
    const userId = Number(req.user?.id);
    if (end && marketplaceId && Number.isFinite(userId)) {
      const through = await esfDataStateService.getDataThrough(userId, marketplaceId);
      const capped = capToThrough(end, through);
      if (capped !== end) {
        const shift = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${capped}T00:00:00Z`)) / 86_400_000);
        const back = (d: unknown) => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d)
          ? new Date(Date.parse(`${d.slice(0, 10)}T00:00:00Z`) - shift * 86_400_000).toISOString().slice(0, 10) : d);
        const next: Record<string, unknown> = { ...q, end_date: capped };
        // the whole window moves back, so "last 30 days" stays 30 days, ending on the shared day
        if (typeof q.start_date === 'string') next.start_date = back(q.start_date);
        if (q.prev_end_date) { next.prev_end_date = back(q.prev_end_date); next.prev_start_date = back(q.prev_start_date); }
        Object.defineProperty(req, 'query', { value: next, writable: true, configurable: true });
      }
    }
  } catch { /* never block a page on this */ }
  next();
}
