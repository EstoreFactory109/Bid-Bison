/**
 * error.middleware.ts
 *
 * Global Express error handler — catches any error forwarded via next(err) so
 * every unhandled exception returns the same { success, message } envelope
 * instead of leaking a raw stack trace or defaulting to Express's HTML error
 * page.
 *
 * MUST be registered AFTER all route handlers in app.ts:
 *
 *   app.use(errorMiddleware);   // ← last middleware
 *
 * Express identifies 4-argument functions as error handlers automatically.
 * The `_next` parameter must be present even if unused — removing it makes
 * Express treat this as a regular middleware and never call it for errors.
 */

import type { Request, Response, NextFunction } from 'express';
import { describeError } from '../utils/error-cause.util.js';

interface AppError extends Error {
  /** HTTP status code — set by libraries like http-errors. */
  status?:     number;
  /** Alias used by some libraries (e.g. axios). */
  statusCode?: number;
}

export function errorMiddleware(
  err:  AppError,
  _req: Request,
  res:  Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: NextFunction,
): void {
  const status = err.status ?? err.statusCode ?? 500;

  // For 5xx errors, hide implementation details from the client but log them.
  // For 4xx errors, surface the original message (it's safe domain error).
  const message =
    status >= 500
      ? 'Internal server error'
      : err.message || 'Something went wrong';

  console.error('[ErrorMiddleware] Unhandled error:', {
    status,
    message: err.message,
    // The wrapped driver error, which `message` alone does not show — see
    // describeError. Without it a failing DB query logs its SQL and nothing about
    // why it failed.
    cause:   describeError(err),
    stack:   err.stack,
  });

  // Guard against sending a response after headers have already been sent
  // (e.g. streaming responses that error mid-stream).
  // Close the connection so the client sees a failed response instead of waiting on one
  // that never ends (Express's own default handler does the same).
  if (res.headersSent) {
    res.destroy();
    return;
  }

  res.status(status).json({ success: false, message });
}
