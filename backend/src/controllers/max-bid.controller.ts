import type { Request, Response } from 'express';
import { maxBidService, MaxBidInputError } from '../services/max-bid.service.js';
import { logger } from '../utils/logger.js';

function marketplaceOf(req: Request): string {
  const m = String(req.query['marketplace_id'] ?? (req.body as Record<string, unknown> | undefined)?.['marketplace_id'] ?? '');
  if (!m) throw new MaxBidInputError('marketplace_id is required.');
  return m;
}

function fail(res: Response, err: unknown, where: string): void {
  if (err instanceof MaxBidInputError) {
    res.status(400).json({ success: false, message: err.message, data: null });
    return;
  }
  logger.error(`max-bid: ${where} failed - ${err instanceof Error ? err.message : String(err)}`);
  res.status(500).json({ success: false, message: 'Something went wrong. Please try again.', data: null });
}

function lowerMessage(r: { attempted: number; lowered: number; failed: number; reason: string | null } | null): string | null {
  if (!r || !r.attempted) return null;
  if (!r.failed) return `${r.lowered} bid${r.lowered === 1 ? '' : 's'} lowered to your max bid.`;
  return `${r.lowered} bid${r.lowered === 1 ? '' : 's'} lowered, ${r.failed} not lowered${r.reason ? `: ${r.reason}` : '.'}`;
}

export const maxBidController = {
  async get(req: Request, res: Response): Promise<void> {
    try {
      res.status(200).json({ success: true, data: await maxBidService.status(req.user!.id, marketplaceOf(req)) });
    } catch (err) { fail(res, err, 'get'); }
  },

  async save(req: Request, res: Response): Promise<void> {
    try {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const data = await maxBidService.save(req.user!.id, marketplaceOf(req), {
        SP: b['sp'], SB: b['sb'], SD: b['sd'], lower_existing: b['lower_existing'], keep_winners: b['keep_winners'],
        // Optional (older pages do not send them; then the saved values stay).
        max_placement_pct: b['max_placement_pct'],
        max_daily_budget: { SP: b['budget_sp'], SB: b['budget_sb'], SD: b['budget_sd'] },
      });
      res.status(200).json({ success: true, message: ['Account limits saved.', lowerMessage(data.lowered)].filter(Boolean).join(' '), data });
    } catch (err) { fail(res, err, 'save'); }
  },

  /** GET /max-bids/preview?marketplace_id=&sp=&sb=&sd= : the bids above these values, nothing saved. */
  async preview(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query;
      const data = await maxBidService.preview(req.user!.id, marketplaceOf(req), { SP: q['sp'], SB: q['sb'], SD: q['sd'] });
      res.status(200).json({ success: true, data });
    } catch (err) { fail(res, err, 'preview'); }
  },

  async lower(req: Request, res: Response): Promise<void> {
    try {
      const r = await maxBidService.lowerNow(req.user!.id, marketplaceOf(req));
      if (r.attempted && !r.lowered) {
        res.status(422).json({ success: false, message: `Amazon did not accept the change${r.reason ? `: ${r.reason}` : '.'}`, data: r });
        return;
      }
      res.status(200).json({ success: true, message: lowerMessage(r) ?? 'No bids are above your max bid.', data: r });
    } catch (err) { fail(res, err, 'lower'); }
  },
};
