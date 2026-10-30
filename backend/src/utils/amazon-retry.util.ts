/**
 * When to retry an Amazon Ads API call, used by AmazonAdvertisingClient's one request path.
 *
 * The client used to retry only a 403 (token refresh). A 429 under bulk changes came back as
 * failed items, and a passing 5xx failed whatever was being done. The rules:
 *
 *  - 429: Amazon throttled the request before acting on it, so every method may retry,
 *    after Retry-After when Amazon gives one.
 *  - 5xx and network errors: only READS retry. For a change the outcome is unknown (Amazon
 *    may have applied it before failing), so it is never sent twice; the error is marked
 *    `ambiguous` so the caller can say "check before trying again".
 *  - Any other 4xx: a permanent answer, never retried.
 *
 * Bounded: at most MAX_ATTEMPTS sends and TOTAL_BUDGET_MS of waiting per call.
 */

export const AMAZON_MAX_ATTEMPTS = 4;
export const AMAZON_TOTAL_BUDGET_MS = 30_000;
const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 8_000;
const MAX_RETRY_AFTER_MS = 20_000;

/** Starts the reason of a change whose outcome is unknown (see AmazonAdsError.ambiguous). */
export const UNKNOWN_OUTCOME_PREFIX = 'Outcome unknown, check on Amazon before trying again:';

/** An Amazon Ads API error. `ambiguous`: a change that may or may not have been applied. */
export class AmazonAdsError extends Error {
  constructor(message: string, readonly status: number | null, readonly ambiguous = false) {
    super(message);
    this.name = 'AmazonAdsError';
  }
}

/**
 * Whether a call only reads. Some reads are POSTs (`/sp/keywords/list`, recommendation
 * endpoints); every other POST, PUT or DELETE changes something.
 */
export function isReadCall(method: string, path: string): boolean {
  if (method === 'GET') return true;
  if (method !== 'POST') return false;
  const p = path.split('?')[0]!.toLowerCase();
  // POST /history only reads Amazon's change history.
  return /\/list$/.test(p) || /recommendations/.test(p) || /\/bidrecommendations/.test(p) || p === '/history';
}

/** Retry-After as milliseconds: delta-seconds or an HTTP date. Null when absent or invalid. */
export function parseRetryAfter(header: string | null | undefined, now = Date.now()): number | null {
  if (!header) return null;
  const v = header.trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000);
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/**
 * Whether to send again after `status` (null = the request never got an answer) on attempt
 * `attempt` (1 = the first send), and how long to wait. Pure, for the tests.
 */
export function retryDecision(i: {
  method: string;
  path: string;
  status: number | null;
  attempt: number;
  retryAfter?: string | null;
  waitedMs: number;
  random?: () => number;
}): { retry: boolean; waitMs: number; reason: 'throttled' | 'server_error' | 'network' | 'permanent' | 'exhausted' | 'ambiguous' | 'budget' } {
  const read = isReadCall(i.method, i.path);
  const throttled = i.status === 429;
  const transient = i.status === null || (i.status >= 500 && i.status <= 599);
  if (!throttled && !transient) return { retry: false, waitMs: 0, reason: 'permanent' };
  if (!throttled && !read) return { retry: false, waitMs: 0, reason: 'ambiguous' };
  if (i.attempt >= AMAZON_MAX_ATTEMPTS) return { retry: false, waitMs: 0, reason: 'exhausted' };
  const fromHeader = throttled ? parseRetryAfter(i.retryAfter) : null;
  const jitter = Math.floor((i.random ?? Math.random)() * 250);
  const backoff = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (i.attempt - 1)) + jitter;
  const waitMs = fromHeader != null ? Math.min(MAX_RETRY_AFTER_MS, fromHeader) + jitter : backoff;
  if (i.waitedMs + waitMs > AMAZON_TOTAL_BUDGET_MS) return { retry: false, waitMs: 0, reason: 'budget' };
  return { retry: true, waitMs, reason: throttled ? 'throttled' : i.status === null ? 'network' : 'server_error' };
}

/** Replaceable in tests so a retry does not really wait. */
export const amazonRetryClock = {
  sleep: (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms)),
};
