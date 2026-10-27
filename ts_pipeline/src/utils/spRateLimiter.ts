/**
 * spRateLimiter.ts
 *
 * Client-side pacing for the SP-API Reports operations, so the pipeline stays
 * inside Amazon's usage plans instead of finding them with a 429.
 *
 * Amazon rate-limits SP-API per SELLING PARTNER + APPLICATION pair with a token
 * bucket (tokens refill at `rate` per second up to `burst`; each call spends
 * one). Usage plans for Reports API v2021-06-30, from the official model
 * (github.com/amzn/selling-partner-api-models, reports_2021-06-30.json):
 *
 *   createReport       0.0167 req/s  burst 15   (one a minute once the burst is gone)
 *   getReport          2      req/s  burst 15
 *   getReportDocument  0.0167 req/s  burst 15
 *
 * getReportDocument is the tight one for the downloader: each morning the
 * 30-day orders refresh completes ~30 reports per seller at once, and fetching
 * their documents 200ms apart spent the 15-token burst and drew 429s.
 *
 * Some report TYPES carry their own request limit on top of the operation's.
 * GET_SALES_AND_TRAFFIC_REPORT: "You can request this report up to three times
 * every five minutes" (report-type-values-analytics).
 *
 * After a real 429 the seller is held back with exponential backoff and jitter:
 * the documented advice is to wait one minute and double the wait per retry.
 * A `Retry-After` header is honoured when Amazon sends one (it is not
 * documented for SP-API), and the `x-amzn-RateLimit-Limit` header Amazon puts on
 * successful responses replaces the assumed rate, since a seller's plan can
 * differ from the default.
 *
 * In-process only: one pipeline container is the only SP Reports caller in the
 * system (the backend just queues events). The manual scripts in src/scripts run
 * as separate processes and are not coordinated with it.
 */

import crypto from 'crypto';
import { SpCredentials } from '../types';

export type SpOperation = 'createReport' | 'getReport' | 'getReportDocument';

export interface UsagePlan { rate: number; burst: number }

export const SP_USAGE_PLANS: Record<SpOperation, UsagePlan> = {
  createReport:      { rate: 0.0167, burst: 15 },
  getReport:         { rate: 2,      burst: 15 },
  getReportDocument: { rate: 0.0167, burst: 15 },
};

/** Per-report-type createReport limits, keyed by upper-case report type. */
export const SP_REPORT_TYPE_LIMITS: Record<string, UsagePlan> = {
  GET_SALES_AND_TRAFFIC_REPORT: { rate: 3 / 300, burst: 3 },
};

/** Longest a caller blocks for a token before giving up for this tick. */
export const SP_RATE_MAX_WAIT_MS = Math.max(0, Number(process.env.SP_RATE_MAX_WAIT_MS ?? 5000) || 0);
/** Ceiling on the backoff after repeated 429s. */
export const SP_RATE_BACKOFF_CAP_MS = Math.max(1000, Number(process.env.SP_RATE_BACKOFF_CAP_MS ?? 15 * 60_000) || 0);

/**
 * How many real 429s one event may be deferred for before the pipeline treats
 * the next one as an ordinary transient failure (bounded by retry_count < 3).
 * Our own limiter's hold-backs are not counted: nothing was sent.
 */
export const MAX_THROTTLE_DEFERRALS = Math.max(1, Number(process.env.MAX_THROTTLE_DEFERRALS ?? 24) || 24);

/**
 * Thrown instead of (or in place of) Amazon's 429. Carries `response.status =
 * 429` on purpose, so every existing `err.response.status === 429` check — the
 * requester, the manual scripts — keeps treating it as a throttle.
 *
 *  - `fromAmazon` — Amazon actually answered 429 (false: we held the call back
 *    ourselves and nothing was sent).
 *  - `scope` — 'seller' when the operation's bucket is empty (every report of
 *    this seller waits), 'reportType' when only this report type's own limit is
 *    spent (other report types can still go).
 *  - `retryInMs` — when a token is expected again.
 */
export class SpRateLimitedError extends Error {
  readonly response: { status: 429; data?: unknown; headers?: Record<string, unknown> };

  constructor(
    readonly operation: SpOperation,
    readonly scope: 'seller' | 'reportType',
    readonly retryInMs: number,
    readonly fromAmazon: boolean,
    amazonResponse?: { data?: unknown; headers?: Record<string, unknown> },
  ) {
    super(
      fromAmazon
        ? `SP-API ${operation} throttled by Amazon (429), next attempt in ${Math.ceil(retryInMs / 1000)}s`
        : `SP-API ${operation} held back to stay within the usage plan, next token in ${Math.ceil(retryInMs / 1000)}s`,
    );
    this.name = 'SpRateLimitedError';
    this.response = { status: 429, data: amazonResponse?.data, headers: amazonResponse?.headers };
  }
}

/** True for our own throttle error and for a raw axios 429. */
export function isRateLimited(err: unknown): boolean {
  if (err instanceof SpRateLimitedError) return true;
  return (err as { response?: { status?: number } })?.response?.status === 429;
}

/**
 * The bucket key for one selling partner + application pair. The refresh token
 * identifies the seller's authorization (one per region, shared by that region's
 * marketplaces, exactly the scope Amazon meters), hashed so no token sits in
 * a map key or a log line.
 */
export function sellerRateKey(creds: Pick<SpCredentials, 'client_id' | 'refresh_token'>): string {
  const h = crypto.createHash('sha256').update(String(creds.refresh_token ?? '')).digest('hex').slice(0, 16);
  return `${creds.client_id}:${h}`;
}

/** Seconds from a Retry-After header (delta-seconds or HTTP date), as ms. */
export function parseRetryAfterMs(value: unknown, nowMs: number): number | null {
  if (value == null || value === '') return null;
  const s = String(Array.isArray(value) ? value[0] : value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * 1000);
  const at = Date.parse(s);
  return Number.isFinite(at) ? Math.max(0, at - nowMs) : null;
}

/** The x-amzn-RateLimit-Limit header as requests per second, or null. */
export function parseRateLimitHeader(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(String(Array.isArray(value) ? value[0] : value).trim());
  return Number.isFinite(n) && n > 0 && n < 1000 ? n : null;
}

/** Case-insensitive header lookup over whatever axios hands back. */
export function headerOf(headers: unknown, name: string): unknown {
  if (!headers || typeof headers !== 'object') return undefined;
  const h = headers as Record<string, unknown> & { get?: (n: string) => unknown };
  if (typeof h.get === 'function') {
    const v = h.get(name);
    if (v != null) return v;
  }
  const lower = name.toLowerCase();
  for (const k of Object.keys(h)) if (k.toLowerCase() === lower) return h[k];
  return undefined;
}

interface Bucket {
  rate: number;
  burst: number;
  tokens: number;
  updatedMs: number;
  blockedUntilMs: number;
  strikes: number;
}

export type Reservation = { ok: true; waitMs: number } | { ok: false; retryInMs: number };

/**
 * Token buckets keyed by string. `reserve` takes a token now or books the next
 * one (the bucket may go negative, so later callers queue behind it); it refuses
 * when the wait would exceed `maxWaitMs`, leaving the bucket untouched.
 */
export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random,
  ) {}

  private bucket(key: string, plan: UsagePlan): Bucket {
    let b = this.buckets.get(key);
    const t = this.now();
    if (!b) {
      b = { rate: plan.rate, burst: plan.burst, tokens: plan.burst, updatedMs: t, blockedUntilMs: 0, strikes: 0 };
      this.buckets.set(key, b);
      return b;
    }
    const elapsed = Math.max(0, t - b.updatedMs) / 1000;
    b.tokens = Math.min(b.burst, b.tokens + elapsed * b.rate);
    b.updatedMs = t;
    return b;
  }

  reserve(key: string, plan: UsagePlan, maxWaitMs: number): Reservation {
    const b = this.bucket(key, plan);
    const t = this.now();
    const blockWait = Math.max(0, b.blockedUntilMs - t);
    const tokenWait = b.tokens >= 1 ? 0 : Math.ceil(((1 - b.tokens) / b.rate) * 1000);
    const waitMs = Math.max(blockWait, tokenWait);
    if (waitMs > maxWaitMs) return { ok: false, retryInMs: waitMs };
    b.tokens -= 1;
    return { ok: true, waitMs };
  }

  /** Give back a token reserved for a call that was never sent. */
  refund(key: string, plan: UsagePlan): void {
    const b = this.bucket(key, plan);
    b.tokens = Math.min(b.burst, b.tokens + 1);
  }

  /** A call went through: clear the 429 streak, adopt Amazon's stated rate. */
  onSuccess(key: string, plan: UsagePlan, statedRate?: number | null): void {
    const b = this.bucket(key, plan);
    b.strikes = 0;
    if (statedRate && statedRate > 0) {
      b.rate = statedRate;
    }
  }

  /**
   * Amazon answered 429: its bucket is empty. Drain ours and hold the key back
   * for one token's refill time (at least 1s, or Retry-After if longer),
   * doubled per consecutive 429, capped, with equal jitter (half fixed, half
   * random) so many sellers throttled together do not retry in lockstep.
   * Returns the hold in ms.
   */
  penalize(key: string, plan: UsagePlan, retryAfterMs: number | null, capMs = SP_RATE_BACKOFF_CAP_MS): number {
    const b = this.bucket(key, plan);
    b.strikes += 1;
    b.tokens = Math.min(b.tokens, 0);
    const oneToken = Math.ceil(1000 / b.rate);
    const base = Math.max(1000, oneToken, retryAfterMs ?? 0);
    const backoff = Math.min(capMs, base * 2 ** (b.strikes - 1));
    const hold = Math.max(retryAfterMs ?? 0, Math.round(backoff / 2 + this.random() * (backoff / 2)));
    b.blockedUntilMs = Math.max(b.blockedUntilMs, this.now() + hold);
    return hold;
  }

  /** For tests and diagnostics. */
  peek(key: string): Readonly<Bucket> | undefined {
    return this.buckets.get(key);
  }
}

/** The process-wide limiter every SP Reports call goes through. */
export const spRateLimiter = new TokenBucketLimiter();
