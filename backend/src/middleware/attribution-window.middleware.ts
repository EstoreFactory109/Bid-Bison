import type { NextFunction, Request, Response } from 'express';
import {
  ATTRIBUTION_HEADER,
  ATTRIBUTION_PARAM,
  parseAttributionWindow,
  runWithAttributionWindow,
} from '../utils/attribution-window.util.js';

/**
 * Reads the Sponsored Products attribution window the client asked for — `?attribution=`,
 * then a JSON body field of the same name, then the `X-Attribution-Window` header — and
 * runs the rest of the request inside that window (see attribution-window.util).
 *
 * Anything other than '7d' / '14d' is the default ('7d'); this middleware never rejects
 * a request. It must run BEFORE any route-level `validate()`: a Zod object schema strips
 * unknown keys from req.query, which would otherwise drop the parameter.
 */
export function attributionWindowMiddleware(req: Request, _res: Response, next: NextFunction): void {
  const body = req.body as Record<string, unknown> | undefined;
  const raw =
    (req.query as Record<string, unknown> | undefined)?.[ATTRIBUTION_PARAM] ??
    (body && typeof body === 'object' ? body[ATTRIBUTION_PARAM] : undefined) ??
    req.get(ATTRIBUTION_HEADER);

  runWithAttributionWindow(parseAttributionWindow(raw), () => next());
}
