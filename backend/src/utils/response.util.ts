/**
 * response.util.ts
 *
 * Centralized HTTP response helpers.  Every controller should use these instead
 * of calling res.status().json() inline so the entire API always returns the
 * same envelope shape:
 *
 *   Success  →  { success: true,  message: string, data?: T }
 *   Failure  →  { success: false, message: string }
 *
 * Usage:
 *   import { ok, badRequest, serverError } from '../utils/response.util.js';
 *
 *   ok(res, data, 'Campaigns retrieved');
 *   badRequest(res, 'marketplace_id is required');
 *   serverError(res, 'Database query failed');
 */

import type { Response } from 'express';

// ── Shared envelope types ─────────────────────────────────────────────────────

export interface SuccessBody<T = undefined> {
  success: true;
  message: string;
  data?:   T;
}

export interface ErrorBody {
  success: false;
  message: string;
}

// ── 2xx helpers ───────────────────────────────────────────────────────────────

/** 200 OK — with optional payload. */
export function ok<T>(res: Response, data?: T, message = 'Success'): void {
  const body: SuccessBody<T> = { success: true, message };
  if (data !== undefined) body.data = data;
  res.status(200).json(body);
}

/** 201 Created — with optional payload. */
export function created<T>(res: Response, data?: T, message = 'Created'): void {
  const body: SuccessBody<T> = { success: true, message };
  if (data !== undefined) body.data = data;
  res.status(201).json(body);
}

// ── 4xx helpers ───────────────────────────────────────────────────────────────

/** 400 Bad Request */
export function badRequest(res: Response, message = 'Bad request'): void {
  res.status(400).json({ success: false, message } satisfies ErrorBody);
}

/** 401 Unauthorized */
export function unauthorized(res: Response, message = 'Unauthorized'): void {
  res.status(401).json({ success: false, message } satisfies ErrorBody);
}

/** 403 Forbidden */
export function forbidden(res: Response, message = 'Forbidden'): void {
  res.status(403).json({ success: false, message } satisfies ErrorBody);
}

/** 404 Not Found */
export function notFound(res: Response, message = 'Not found'): void {
  res.status(404).json({ success: false, message } satisfies ErrorBody);
}

/** 409 Conflict */
export function conflict(res: Response, message = 'Conflict'): void {
  res.status(409).json({ success: false, message } satisfies ErrorBody);
}

/** 422 Unprocessable Entity */
export function unprocessable(res: Response, message = 'Unprocessable entity'): void {
  res.status(422).json({ success: false, message } satisfies ErrorBody);
}

// ── 5xx helpers ───────────────────────────────────────────────────────────────

/** 500 Internal Server Error */
export function serverError(res: Response, message = 'Internal server error'): void {
  res.status(500).json({ success: false, message } satisfies ErrorBody);
}

/** 503 Service Unavailable */
export function serviceUnavailable(res: Response, message = 'Service unavailable'): void {
  res.status(503).json({ success: false, message } satisfies ErrorBody);
}

// ── Convenience: pick status from error message heuristics ───────────────────

/**
 * Sends the appropriate 4xx/5xx response based on common error message patterns.
 * Useful when a service throws a domain error with a descriptive message.
 *
 *   handleServiceError(res, err, 'Failed to fetch campaigns');
 */
export function handleServiceError(
  res:         Response,
  err:         unknown,
  fallbackMsg: string,
): void {
  const message = err instanceof Error ? err.message : fallbackMsg;
  const lower   = message.toLowerCase();

  if (lower.includes('not found') || lower.includes('does not exist'))
    return notFound(res, message);
  if (lower.includes('already exists') || lower.includes('duplicate'))
    return conflict(res, message);
  if (lower.includes('unauthorized') || lower.includes('invalid token'))
    return unauthorized(res, message);
  if (lower.includes('forbidden') || lower.includes('not allowed'))
    return forbidden(res, message);

  serverError(res, fallbackMsg);
}
