import { randomUUID } from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import type { TraceContext, TraceResult } from '../types/advertising.types.js';

export function generateCorrelationId(): string {
  return randomUUID();
}

export function startTrace(
  operation: string,
  correlationId?: string,
  meta: Record<string, unknown> = {},
): TraceContext {
  return {
    correlationId: correlationId ?? generateCorrelationId(),
    operation,
    startedAt: Date.now(),
    meta,
  };
}

export async function traceExecution<T>(
  ctx: TraceContext,
  fn: () => Promise<T>,
): Promise<TraceResult<T>> {
  try {
    const result = await fn();
    return {
      correlationId: ctx.correlationId,
      operation:     ctx.operation,
      durationMs:    Date.now() - ctx.startedAt,
      success:       true,
      result,
    };
  } catch (err) {
    return {
      correlationId: ctx.correlationId,
      operation:     ctx.operation,
      durationMs:    Date.now() - ctx.startedAt,
      success:       false,
      error:         err instanceof Error ? err.message : String(err),
    };
  }
}

export function correlationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const correlationId =
    (req.headers['x-correlation-id'] as string | undefined) ?? generateCorrelationId();
  req.correlationId = correlationId;
  res.setHeader('x-correlation-id', correlationId);
  next();
}

// Augment Express Request to carry correlation ID
declare global {
  namespace Express {
    interface Request {
      correlationId: string;
    }
  }
}
