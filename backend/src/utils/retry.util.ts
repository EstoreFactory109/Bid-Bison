export interface RetryPolicy {
  attempts: number;
  backoff: { type: 'exponential' | 'fixed'; delay: number };
}

export const RETRY_POLICIES = {
  AGGRESSIVE:   { attempts: 5, backoff: { type: 'exponential' as const, delay: 5_000 } },
  STANDARD:     { attempts: 3, backoff: { type: 'exponential' as const, delay: 15_000 } },
  CONSERVATIVE: { attempts: 2, backoff: { type: 'fixed' as const,       delay: 60_000 } },
  ONCE:         { attempts: 1, backoff: { type: 'fixed' as const,       delay: 0 } },
} satisfies Record<string, RetryPolicy>;

export function withJitter(delayMs: number, maxJitterMs = 5_000): number {
  return delayMs + Math.floor(Math.random() * maxJitterMs);
}

// Non-retryable: failures that won't resolve within the retry window
export function isRetryable(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return (
    !msg.includes('UNAUTHORIZED') &&
    !msg.includes('invalid_grant') &&
    !msg.includes('invalid_client') &&
    !msg.includes('credential not found') &&
    // DNS failures (ENOTFOUND) won't resolve in seconds — skip retries
    !msg.includes('ENOTFOUND') &&
    // Tenant DB doesn't exist — retrying cascades into MySQL max_connections exhaustion
    !msg.includes('Unknown database') &&
    !msg.includes('ER_BAD_DB_ERROR')
  );
}

export function exponentialDelay(attempt: number, baseDelayMs: number): number {
  return Math.min(baseDelayMs * Math.pow(2, attempt), 300_000);
}
