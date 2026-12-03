import type { Request, Response } from 'express';
import { profitService } from '../services/profit.service.js';
import { requireTenantDbName } from '../repositories/tenant-lookup.repository.js';
import { badRequest, serverError } from '../utils/response.util.js';
import { clientErrorMessage } from '../utils/client-error.util.js';
import { parseCostLine } from '../utils/profit.util.js';
import { addDays, todayYmd } from '../utils/time.util.js';
import { periodDays } from '../utils/period-compare.util.js';

const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
/** Longest profit period: the report reads two periods of orders and ad reports. */
const PROFIT_MAX_DAYS = 366;
/** Unit costs saved in one request at most. */
const MAX_COST_ITEMS = 5000;
const MAX_UNIT_COST = 1_000_000;

export const profitController = {
  // GET /api/v1/profit?marketplace_id=&start_date=&end_date=&fee_pct=
  async report(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as Record<string, string | undefined>;
      if (!q['marketplace_id']) { badRequest(res, 'marketplace_id is required'); return; }
      if ((q['start_date'] && !isDay(q['start_date'])) || (q['end_date'] && !isDay(q['end_date']))) { badRequest(res, 'Dates must be YYYY-MM-DD.'); return; }
      const to = q['end_date'] ?? addDays(todayYmd(), -1);
      const from = q['start_date'] ?? addDays(to, -29);
      if (from > to || periodDays({ from, to }) > PROFIT_MAX_DAYS) { badRequest(res, `Choose a period of 1 to ${PROFIT_MAX_DAYS} days.`); return; }
      const fee = q['fee_pct'] != null && q['fee_pct'] !== '' ? Number(q['fee_pct']) : null;
      if (fee != null && (!Number.isFinite(fee) || fee <= 0 || fee >= 100)) { badRequest(res, 'fee_pct must be between 0 and 100.'); return; }
      const dbName = await requireTenantDbName(req.user!.id);
      const data = await profitService.report(dbName, q['marketplace_id'], { from, to }, { feePct: fee });
      res.status(200).json({ status: true, data });
    } catch (err) {
      serverError(res, clientErrorMessage(err, 'The profit report could not be built. Please try again.'));
    }
  },

  // GET /api/v1/profit/costs?marketplace_id=
  async costs(req: Request, res: Response): Promise<void> {
    try {
      const mkt = String(req.query['marketplace_id'] ?? '');
      if (!mkt) { badRequest(res, 'marketplace_id is required'); return; }
      const dbName = await requireTenantDbName(req.user!.id);
      res.status(200).json({ status: true, data: await profitService.costList(dbName, mkt) });
    } catch (err) {
      serverError(res, clientErrorMessage(err, 'The product costs could not be read. Please try again.'));
    }
  },

  // PUT /api/v1/profit/costs { marketplace_id, costs?: [{ asin, unit_cost | null }], csv?: "ASIN,cost\n..." }
  async saveCosts(req: Request, res: Response): Promise<void> {
    try {
      const body = (req.body ?? {}) as { marketplace_id?: string; costs?: unknown; csv?: unknown };
      if (!body.marketplace_id) { badRequest(res, 'marketplace_id is required'); return; }
      const items: Array<{ asin: string; unit_cost: number | null }> = [];
      const errors: string[] = [];
      if (Array.isArray(body.costs)) {
        for (const c of body.costs as Array<Record<string, unknown>>) {
          const asin = String(c?.['asin'] ?? '').trim().toUpperCase();
          if (!/^[A-Z0-9]{10}$/.test(asin)) { errors.push(`"${c?.['asin'] ?? ''}" is not an ASIN`); continue; }
          const raw = c['unit_cost'];
          if (raw == null || raw === '') { items.push({ asin, unit_cost: null }); continue; }
          const cost = Number(raw);
          if (!Number.isFinite(cost) || cost <= 0 || cost >= MAX_UNIT_COST) { errors.push(`${asin}: the cost must be above 0`); continue; }
          items.push({ asin, unit_cost: Math.round(cost * 100) / 100 });
        }
      }
      if (typeof body.csv === 'string') {
        for (const line of body.csv.split(/\r?\n/)) {
          const p = parseCostLine(line);
          if (!p) continue;
          if ('error' in p) errors.push(p.error); else items.push(p);
        }
      }
      if (!items.length) { badRequest(res, errors.length ? `Nothing saved: ${errors.slice(0, 5).join('; ')}` : 'No product costs given.'); return; }
      if (items.length > MAX_COST_ITEMS) { badRequest(res, `At most ${MAX_COST_ITEMS} products at once.`); return; }
      // The last value given for an ASIN wins.
      const unique = [...new Map(items.map((i) => [i.asin, i])).values()];
      const dbName = await requireTenantDbName(req.user!.id);
      const done = await profitService.saveCosts(dbName, body.marketplace_id, unique, Number(req.user!.id) || null);
      res.status(200).json({ status: true, data: { ...done, skipped: errors } });
    } catch (err) {
      serverError(res, clientErrorMessage(err, 'The product costs could not be saved. Please try again.'));
    }
  },
};
