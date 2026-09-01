/**
 * Tests for retry.util.
 *
 * `isRetryable` IS A DENY-LIST, AND THAT DIRECTION IS DELIBERATE
 * It returns true for anything it does not recognise. For a transient network
 * blip that is right — retrying is the whole point. The named exclusions are the
 * failures where retrying is actively harmful rather than merely useless:
 *
 *   - `Unknown database` / `ER_BAD_DB_ERROR` — a tenant DB that does not exist.
 *     Its own comment records why: retrying cascades into MySQL
 *     max_connections exhaustion, taking down every other tenant.
 *   - `ENOTFOUND` — DNS. Will not resolve inside a retry window.
 *   - auth failures — a revoked grant does not un-revoke itself.
 *
 * Each exclusion is pinned by substring, because that is how the check works:
 * a message merely CONTAINING the marker is excluded, wherever it appears.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  RETRY_POLICIES,
  exponentialDelay,
  isRetryable,
  withJitter,
} from '../../utils/retry.util.js';

describe('RETRY_POLICIES', () => {
  it('exposes the four named policies with the documented shapes', () => {
    expect(RETRY_POLICIES.AGGRESSIVE).toEqual({ attempts: 5, backoff: { type: 'exponential', delay: 5_000 } });
    expect(RETRY_POLICIES.STANDARD).toEqual({ attempts: 3, backoff: { type: 'exponential', delay: 15_000 } });
    expect(RETRY_POLICIES.CONSERVATIVE).toEqual({ attempts: 2, backoff: { type: 'fixed', delay: 60_000 } });
    expect(RETRY_POLICIES.ONCE).toEqual({ attempts: 1, backoff: { type: 'fixed', delay: 0 } });
  });

  it('every policy has at least one attempt — none is a silent no-op', () => {
    for (const [name, policy] of Object.entries(RETRY_POLICIES)) {
      expect(policy.attempts, name).toBeGreaterThanOrEqual(1);
    }
  });

  it('attempts are integers, because BullMQ rejects fractional attempt counts', () => {
    for (const [name, policy] of Object.entries(RETRY_POLICIES)) {
      expect(Number.isInteger(policy.attempts), name).toBe(true);
    }
  });

  it('ONCE means no retry at all, not one retry', () => {
    expect(RETRY_POLICIES.ONCE.attempts).toBe(1);
    expect(RETRY_POLICIES.ONCE.backoff.delay).toBe(0);
  });

  it('a longer base delay pairs with fewer attempts, so total wait stays bounded', () => {
    // AGGRESSIVE: 5 attempts × 5s base. CONSERVATIVE: 2 × 60s fixed.
    // Neither policy can keep a job in the queue for hours.
    expect(RETRY_POLICIES.AGGRESSIVE.backoff.delay).toBeLessThan(RETRY_POLICIES.STANDARD.backoff.delay);
    expect(RETRY_POLICIES.AGGRESSIVE.attempts).toBeGreaterThan(RETRY_POLICIES.STANDARD.attempts);
  });
});

describe('isRetryable — the non-retryable markers', () => {
  const nonRetryable = [
    'UNAUTHORIZED',
    'invalid_grant',
    'invalid_client',
    'credential not found',
    'ENOTFOUND',
    'Unknown database',
    'ER_BAD_DB_ERROR',
  ];

  it.each(nonRetryable)('%s is NOT retryable', (marker) => {
    expect(isRetryable(new Error(marker))).toBe(false);
  });

  it.each(nonRetryable)('%s is excluded even when embedded in a longer message', (marker) => {
    expect(isRetryable(new Error(`Request failed: ${marker} (code 42)`))).toBe(false);
  });

  it('matches by substring and is therefore case-SENSITIVE', () => {
    // 'unauthorized' lowercase is NOT caught — it would be retried. Amazon and
    // MySQL emit the exact casing above, so this holds in practice, but a new
    // error source with different casing would slip past the deny-list.
    expect(isRetryable(new Error('UNAUTHORIZED'))).toBe(false);
    expect(isRetryable(new Error('unauthorized'))).toBe(true);
  });

  it('a message mentioning a marker incidentally is also excluded', () => {
    // The trade-off of substring matching: a log line that merely quotes the
    // phrase suppresses a retry that might have succeeded. Accepted, because
    // the false-negative direction (retrying a dead tenant DB) is far worse.
    expect(isRetryable(new Error('checking whether ENOTFOUND applies here'))).toBe(false);
  });
});

describe('isRetryable — everything else retries', () => {
  const retryable = [
    'socket hang up',
    'ECONNRESET',
    'ETIMEDOUT',
    'EPIPE',
    'read ECONNRESET',
    'Request timed out',
    '429 Too Many Requests',
    '500 Internal Server Error',
    '503 Service Unavailable',
    'Connection lost: The server closed the connection',
    'ER_LOCK_WAIT_TIMEOUT',
    '',
  ];

  it.each(retryable)('%j is retryable', (message) => {
    expect(isRetryable(new Error(message))).toBe(true);
  });

  it('a throttle is retryable — backing off is exactly the right response', () => {
    expect(isRetryable(new Error('429 rate exceeded'))).toBe(true);
  });
});

describe('isRetryable — non-Error inputs', () => {
  it('stringifies a thrown string and applies the same rules', () => {
    expect(isRetryable('socket hang up')).toBe(true);
    expect(isRetryable('invalid_grant')).toBe(false);
  });

  it('handles null, undefined and numbers without throwing', () => {
    // String(null) is 'null', which contains no marker → retryable. Right
    // default: an unidentifiable failure is more likely transient than fatal.
    expect(isRetryable(null)).toBe(true);
    expect(isRetryable(undefined)).toBe(true);
    expect(isRetryable(0)).toBe(true);
  });

  it('handles an object without throwing', () => {
    expect(isRetryable({ code: 'ENOTFOUND' })).toBe(true); // String() → '[object Object]'
    expect(() => isRetryable({})).not.toThrow();
  });

  it('GAP: an error carrying the marker only in `code`, not `message`, IS retried', () => {
    // mysql2 sets `err.code = 'ER_BAD_DB_ERROR'` and a message like
    // "Unknown database 'esf_db_x'" — the message form is what saves us here.
    // An error type that puts the marker ONLY in `code` would bypass the
    // deny-list entirely.
    const codeOnly = Object.assign(new Error('Access denied'), { code: 'ER_BAD_DB_ERROR' });
    expect(isRetryable(codeOnly)).toBe(true);
  });

  it('the real mysql2 unknown-database message IS caught', () => {
    const real = Object.assign(new Error("Unknown database 'esf_db_a1b2c3d4e5_x'"), {
      code: 'ER_BAD_DB_ERROR',
    });
    expect(isRetryable(real)).toBe(false);
  });
});

describe('exponentialDelay', () => {
  it('doubles per attempt from the base delay', () => {
    expect(exponentialDelay(0, 1000)).toBe(1000);
    expect(exponentialDelay(1, 1000)).toBe(2000);
    expect(exponentialDelay(2, 1000)).toBe(4000);
    expect(exponentialDelay(3, 1000)).toBe(8000);
  });

  it('caps at 5 minutes, so a high attempt count cannot park a job for hours', () => {
    expect(exponentialDelay(20, 1000)).toBe(300_000);
    expect(exponentialDelay(100, 1000)).toBe(300_000);
  });

  it('reaches the cap at the expected attempt for each policy base', () => {
    // STANDARD's 15s base hits the 5-minute ceiling by attempt 5.
    expect(exponentialDelay(4, 15_000)).toBe(240_000);
    expect(exponentialDelay(5, 15_000)).toBe(300_000);
  });

  it('is monotonically non-decreasing', () => {
    let prev = -1;
    for (let attempt = 0; attempt < 30; attempt++) {
      const d = exponentialDelay(attempt, 1000);
      expect(d).toBeGreaterThanOrEqual(prev);
      prev = d;
    }
  });

  it('a base of 0 stays 0 at every attempt', () => {
    expect(exponentialDelay(0, 0)).toBe(0);
    expect(exponentialDelay(10, 0)).toBe(0);
  });

  it('never exceeds the cap for any base', () => {
    for (const base of [0, 1, 1000, 60_000, 500_000]) {
      for (const attempt of [0, 1, 5, 50]) {
        expect(exponentialDelay(attempt, base)).toBeLessThanOrEqual(300_000);
      }
    }
  });

  it('a base already above the cap is clamped at attempt 0', () => {
    expect(exponentialDelay(0, 999_999)).toBe(300_000);
  });
});

describe('withJitter', () => {
  it('adds nothing when Math.random is 0', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    expect(withJitter(1000)).toBe(1000);
  });

  it('adds just under the maximum when Math.random approaches 1', () => {
    // Math.floor keeps the jitter strictly below maxJitterMs.
    vi.spyOn(Math, 'random').mockReturnValue(0.999999);
    expect(withJitter(1000)).toBe(1000 + 4999);
  });

  it('honours a custom jitter ceiling', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    expect(withJitter(1000, 100)).toBe(1050);
  });

  it('returns an integer, because BullMQ delays must be whole milliseconds', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.123456789);
    expect(Number.isInteger(withJitter(1000))).toBe(true);
  });

  it('stays within [delay, delay + maxJitter) across many real random draws', () => {
    for (let i = 0; i < 500; i++) {
      const value = withJitter(1000, 5000);
      expect(value).toBeGreaterThanOrEqual(1000);
      expect(value).toBeLessThan(6000);
    }
  });

  it('a jitter ceiling of 0 makes it a pass-through', () => {
    expect(withJitter(1000, 0)).toBe(1000);
  });

  it('spreads values out rather than clustering on one number', () => {
    // The point of jitter is that N workers restarting together do not all
    // retry in the same millisecond.
    const seen = new Set(Array.from({ length: 200 }, () => withJitter(1000)));
    expect(seen.size).toBeGreaterThan(50);
  });
});
