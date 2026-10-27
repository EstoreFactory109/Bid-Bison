/**
 * Tests for utils/spRateLimiter — pacing SP-API Reports calls inside Amazon's
 * usage plans (createReport / getReportDocument 0.0167 req/s burst 15,
 * getReport 2 req/s burst 15), and backing off after a real 429.
 *
 * The limiter takes an injectable clock and random source, so every timing is
 * exact here: no real time passes.
 */

import { describe, expect, it } from 'vitest';
import {
  TokenBucketLimiter, SP_USAGE_PLANS, SP_REPORT_TYPE_LIMITS, SpRateLimitedError,
  isRateLimited, sellerRateKey, parseRetryAfterMs, parseRateLimitHeader, headerOf,
} from '../../utils/spRateLimiter';

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

const CREATE = SP_USAGE_PLANS.createReport;
const GET    = SP_USAGE_PLANS.getReport;

describe('TokenBucketLimiter: the burst, then the refill rate', () => {
  it('lets the burst through at once, then holds the next call for one refill', () => {
    const c = clock();
    const l = new TokenBucketLimiter(c.now, () => 0.5);
    for (let i = 0; i < CREATE.burst; i++) {
      expect(l.reserve('s|createReport', CREATE, 0)).toEqual({ ok: true, waitMs: 0 });
    }
    const r = l.reserve('s|createReport', CREATE, 0);
    expect(r.ok).toBe(false);
    // One token at 0.0167/s is ~60s away.
    if (!r.ok) expect(r.retryInMs).toBeGreaterThan(59_000);
    if (!r.ok) expect(r.retryInMs).toBeLessThan(61_000);
  });

  it('a refused reservation leaves the bucket untouched', () => {
    const c = clock();
    const l = new TokenBucketLimiter(c.now, () => 0.5);
    for (let i = 0; i < CREATE.burst; i++) l.reserve('k', CREATE, 0);
    const before = l.peek('k')!.tokens;
    l.reserve('k', CREATE, 0);
    expect(l.peek('k')!.tokens).toBe(before);
  });

  it('refills over time, never above the burst', () => {
    const c = clock();
    const l = new TokenBucketLimiter(c.now, () => 0.5);
    for (let i = 0; i < CREATE.burst; i++) l.reserve('k', CREATE, 0);
    c.advance(61_000);
    expect(l.reserve('k', CREATE, 0).ok).toBe(true);
    c.advance(24 * 3600_000);
    for (let i = 0; i < CREATE.burst; i++) expect(l.reserve('k', CREATE, 0).ok).toBe(true);
    expect(l.reserve('k', CREATE, 0).ok).toBe(false);
  });

  it('books a short wait instead of refusing when it fits in maxWait (getReport, 2/s)', () => {
    const c = clock();
    const l = new TokenBucketLimiter(c.now, () => 0.5);
    for (let i = 0; i < GET.burst; i++) l.reserve('g', GET, 5000);
    const a = l.reserve('g', GET, 5000);
    const b = l.reserve('g', GET, 5000);
    expect(a).toEqual({ ok: true, waitMs: 500 });
    // The second caller queues behind the first.
    expect(b).toEqual({ ok: true, waitMs: 1000 });
  });

  it('keys are independent: one seller spending its quota does not hold back another', () => {
    const c = clock();
    const l = new TokenBucketLimiter(c.now, () => 0.5);
    for (let i = 0; i < CREATE.burst; i++) l.reserve('a', CREATE, 0);
    expect(l.reserve('a', CREATE, 0).ok).toBe(false);
    expect(l.reserve('b', CREATE, 0).ok).toBe(true);
  });

  it('refund gives a token back', () => {
    const c = clock();
    const l = new TokenBucketLimiter(c.now, () => 0.5);
    for (let i = 0; i < CREATE.burst; i++) l.reserve('k', CREATE, 0);
    l.refund('k', CREATE);
    expect(l.reserve('k', CREATE, 0).ok).toBe(true);
  });

  it('Sales and Traffic has its own 3-per-5-minutes limit', () => {
    const plan = SP_REPORT_TYPE_LIMITS.GET_SALES_AND_TRAFFIC_REPORT!;
    const c = clock();
    const l = new TokenBucketLimiter(c.now, () => 0.5);
    for (let i = 0; i < 3; i++) expect(l.reserve('t', plan, 0).ok).toBe(true);
    const r = l.reserve('t', plan, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.retryInMs).toBe(100_000); // one token per 100s
  });
});

describe('TokenBucketLimiter.penalize: exponential backoff with jitter after a 429', () => {
  it('first hold is one refill (~60s for createReport), then doubles, then caps', () => {
    const c = clock();
    const l = new TokenBucketLimiter(c.now, () => 1); // top of the jitter range
    const h1 = l.penalize('k', CREATE, null, 15 * 60_000);
    const h2 = l.penalize('k', CREATE, null, 15 * 60_000);
    const h3 = l.penalize('k', CREATE, null, 15 * 60_000);
    expect(h1).toBe(Math.ceil(1000 / CREATE.rate));
    expect(h2).toBe(2 * h1);
    expect(h3).toBe(4 * h1);
    for (let i = 0; i < 10; i++) l.penalize('k', CREATE, null, 15 * 60_000);
    expect(l.penalize('k', CREATE, null, 15 * 60_000)).toBe(15 * 60_000);
  });

  it('jitter keeps the hold between half and all of the backoff', () => {
    const c = clock();
    const low  = new TokenBucketLimiter(c.now, () => 0).penalize('k', CREATE, null);
    const high = new TokenBucketLimiter(c.now, () => 0.999999).penalize('k', CREATE, null);
    const full = Math.ceil(1000 / CREATE.rate);
    expect(low).toBe(Math.round(full / 2));
    expect(high).toBeLessThanOrEqual(full);
    expect(high).toBeGreaterThan(full * 0.99);
  });

  it('holds the key back until the hold ends, without sending anything', () => {
    const c = clock();
    const l = new TokenBucketLimiter(c.now, () => 0.5);
    const hold = l.penalize('k', GET, null);
    const r = l.reserve('k', GET, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.retryInMs).toBe(hold);
    c.advance(hold);
    expect(l.reserve('k', GET, 0).ok).toBe(true);
  });

  it('honours a longer Retry-After', () => {
    const c = clock();
    const l = new TokenBucketLimiter(c.now, () => 0);
    expect(l.penalize('k', GET, 30_000)).toBeGreaterThanOrEqual(30_000);
  });

  it('a success clears the streak, so the next 429 starts from the base again', () => {
    const c = clock();
    const l = new TokenBucketLimiter(c.now, () => 1);
    const h1 = l.penalize('k', CREATE, null);
    l.penalize('k', CREATE, null);
    l.onSuccess('k', CREATE);
    expect(l.penalize('k', CREATE, null)).toBe(h1);
  });

  it('adopts the rate Amazon states in x-amzn-RateLimit-Limit', () => {
    const c = clock();
    const l = new TokenBucketLimiter(c.now, () => 0.5);
    l.reserve('k', CREATE, 0);
    l.onSuccess('k', CREATE, 0.5);
    expect(l.peek('k')!.rate).toBe(0.5);
  });
});

describe('helpers', () => {
  it('isRateLimited: our error and a raw axios 429, nothing else', () => {
    expect(isRateLimited(new SpRateLimitedError('createReport', 'seller', 1000, false))).toBe(true);
    expect(isRateLimited({ response: { status: 429 } })).toBe(true);
    expect(isRateLimited({ response: { status: 403 } })).toBe(false);
    expect(isRateLimited(new Error('x'))).toBe(false);
    expect(isRateLimited(undefined)).toBe(false);
  });

  it('SpRateLimitedError looks like a 429 to code reading err.response.status', () => {
    const e = new SpRateLimitedError('getReportDocument', 'seller', 60_000, true, { data: { errors: [] } });
    expect(e.response.status).toBe(429);
    expect(e.response.data).toEqual({ errors: [] });
    expect(e.message).toContain('429');
  });

  it('sellerRateKey never contains the refresh token and is stable per authorization', () => {
    const k = sellerRateKey({ client_id: 'amzn1.app', refresh_token: 'Atzr|SECRET-TOKEN' });
    expect(k).not.toContain('SECRET');
    expect(k).toBe(sellerRateKey({ client_id: 'amzn1.app', refresh_token: 'Atzr|SECRET-TOKEN' }));
    expect(k).not.toBe(sellerRateKey({ client_id: 'amzn1.app', refresh_token: 'Atzr|OTHER' }));
  });

  it('parseRetryAfterMs reads seconds and HTTP dates', () => {
    expect(parseRetryAfterMs('3', 0)).toBe(3000);
    expect(parseRetryAfterMs('1.5', 0)).toBe(1500);
    const now = Date.parse('2026-10-27T10:00:00Z');
    expect(parseRetryAfterMs('Tue, 27 Oct 2026 10:00:30 GMT', now)).toBe(30_000);
    expect(parseRetryAfterMs(undefined, 0)).toBeNull();
    expect(parseRetryAfterMs('soon', 0)).toBeNull();
  });

  it('parseRateLimitHeader accepts a positive rate only', () => {
    expect(parseRateLimitHeader('0.0167')).toBe(0.0167);
    expect(parseRateLimitHeader('0')).toBeNull();
    expect(parseRateLimitHeader('abc')).toBeNull();
    expect(parseRateLimitHeader(undefined)).toBeNull();
  });

  it('headerOf is case-insensitive', () => {
    expect(headerOf({ 'X-Amzn-RateLimit-Limit': '2' }, 'x-amzn-ratelimit-limit')).toBe('2');
    expect(headerOf({ 'retry-after': '5' }, 'Retry-After')).toBe('5');
    expect(headerOf(undefined, 'retry-after')).toBeUndefined();
  });
});
