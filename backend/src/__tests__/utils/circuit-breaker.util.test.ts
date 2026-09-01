/**
 * Tests for circuit-breaker.util.
 *
 * WHAT THE BREAKER IS PROTECTING
 * When Amazon's Advertising API starts failing, every worker retry hammers it
 * further and each attempt still costs a tenant DB connection and a job slot.
 * OPEN short-circuits without calling through at all, which is the only state
 * that actually reduces load — a breaker that still made the call would be
 * pointless.
 *
 * THE HALF_OPEN RULE THAT MATTERS
 * A single failure in HALF_OPEN goes straight back to OPEN. It does NOT get
 * `failureThreshold` more chances. Otherwise a still-broken upstream would be
 * probed `failureThreshold` times on every reset window instead of once.
 *
 * The singletons are shared module state, so `vi.resetModules()` + a dynamic
 * import gives each test its own fresh instance.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CircuitBreaker } from '../../utils/circuit-breaker.util.js';
import { logger } from '../../utils/logger.js';

const make = (over: Partial<ConstructorParameters<typeof CircuitBreaker>[0]> = {}) =>
  new CircuitBreaker({
    name: 'test-api',
    failureThreshold: 3,
    resetTimeoutMs: 60_000,
    halfOpenMaxCalls: 2,
    ...over,
  });

const ok = () => Promise.resolve('ok');
const fail = () => Promise.reject(new Error('upstream down'));

/** Drive the breaker to OPEN. */
const trip = async (breaker: CircuitBreaker, times = 3) => {
  for (let i = 0; i < times; i++) {
    await breaker.execute(fail).catch(() => {});
  }
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-01T12:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('CLOSED — normal operation', () => {
  it('starts CLOSED with no failures', () => {
    expect(make().getStatus()).toMatchObject({
      name: 'test-api',
      state: 'CLOSED',
      failures: 0,
      successes: 0,
    });
  });

  it('passes the result through', async () => {
    await expect(make().execute(ok)).resolves.toBe('ok');
  });

  it('propagates the original error', async () => {
    const original = new Error('upstream down');
    await expect(make().execute(() => Promise.reject(original))).rejects.toBe(original);
  });

  it('counts consecutive failures', async () => {
    const breaker = make();
    await breaker.execute(fail).catch(() => {});
    expect(breaker.getStatus().failures).toBe(1);
    await breaker.execute(fail).catch(() => {});
    expect(breaker.getStatus().failures).toBe(2);
    expect(breaker.getStatus().state).toBe('CLOSED');
  });

  it('a SUCCESS resets the failure count to 0', async () => {
    // Consecutive, not cumulative: an API that fails occasionally must never
    // accumulate its way to OPEN over hours of healthy traffic.
    const breaker = make();
    await breaker.execute(fail).catch(() => {});
    await breaker.execute(fail).catch(() => {});
    await breaker.execute(ok);
    expect(breaker.getStatus().failures).toBe(0);
    expect(breaker.getStatus().state).toBe('CLOSED');
  });

  it('stays CLOSED forever if failures never reach the threshold consecutively', async () => {
    const breaker = make();
    for (let i = 0; i < 20; i++) {
      await breaker.execute(fail).catch(() => {});
      await breaker.execute(ok);
    }
    expect(breaker.getStatus().state).toBe('CLOSED');
  });

  it('records the last failure timestamp', async () => {
    const breaker = make();
    await breaker.execute(fail).catch(() => {});
    expect(breaker.getStatus().lastFailure).toBe('2026-09-01T12:00:00.000Z');
  });

  it('omits lastFailure and nextRetry before any failure', () => {
    const status = make().getStatus();
    expect(status.lastFailure).toBeUndefined();
    expect(status.nextRetry).toBeUndefined();
  });
});

describe('CLOSED → OPEN', () => {
  it('opens on exactly the threshold-th consecutive failure', async () => {
    const breaker = make({ failureThreshold: 3 });
    await breaker.execute(fail).catch(() => {});
    await breaker.execute(fail).catch(() => {});
    expect(breaker.getStatus().state).toBe('CLOSED');

    await breaker.execute(fail).catch(() => {});
    expect(breaker.getStatus().state).toBe('OPEN');
  });

  it('a threshold of 1 opens on the first failure', async () => {
    const breaker = make({ failureThreshold: 1 });
    await breaker.execute(fail).catch(() => {});
    expect(breaker.getStatus().state).toBe('OPEN');
  });

  it('logs the transition LOUDLY, naming the breaker and the failure count', async () => {
    // An OPEN breaker means a whole integration is down. It must be visible in
    // the logs at warn, not buried at debug.
    const breaker = make({ failureThreshold: 2 });
    await trip(breaker, 2);

    expect(logger.warn).toHaveBeenCalled();
    const message = vi.mocked(logger.warn).mock.calls.map((c) => String(c[0])).join('\n');
    expect(message).toContain('test-api');
    expect(message).toContain('OPEN');
    expect(message).toContain('2 failures');
  });

  it('reports nextRetry once OPEN', async () => {
    const breaker = make({ resetTimeoutMs: 60_000 });
    await trip(breaker);
    expect(breaker.getStatus().nextRetry).toBe('2026-09-01T12:01:00.000Z');
  });
});

describe('OPEN — short-circuiting', () => {
  it('does NOT call through', async () => {
    // The only property that actually reduces load on the failing upstream.
    const breaker = make();
    await trip(breaker);

    const fn = vi.fn(ok);
    await expect(breaker.execute(fn)).rejects.toThrow(/is OPEN/);
    expect(fn).not.toHaveBeenCalled();
  });

  it('names the breaker and a retry countdown in the error', async () => {
    const breaker = make({ resetTimeoutMs: 60_000 });
    await trip(breaker);
    await expect(breaker.execute(ok)).rejects.toThrow(
      'Circuit breaker "test-api" is OPEN. Retry in 60s.',
    );
  });

  it('the countdown shrinks as the reset window elapses', async () => {
    const breaker = make({ resetTimeoutMs: 60_000 });
    await trip(breaker);

    vi.advanceTimersByTime(45_000);
    await expect(breaker.execute(ok)).rejects.toThrow('Retry in 15s.');
  });

  it('rounds the countdown UP, so it never advertises 0s while still open', async () => {
    const breaker = make({ resetTimeoutMs: 60_000 });
    await trip(breaker);

    vi.advanceTimersByTime(59_500);
    await expect(breaker.execute(ok)).rejects.toThrow('Retry in 1s.');
  });

  it('a short-circuited call does not increment the failure count', async () => {
    const breaker = make({ failureThreshold: 3 });
    await trip(breaker);
    const before = breaker.getStatus().failures;

    await breaker.execute(ok).catch(() => {});
    expect(breaker.getStatus().failures).toBe(before);
  });
});

describe('OPEN → HALF_OPEN', () => {
  it('does not transition before the reset timeout', async () => {
    const breaker = make({ resetTimeoutMs: 60_000 });
    await trip(breaker);

    vi.advanceTimersByTime(59_999);
    await breaker.execute(ok).catch(() => {});
    expect(breaker.getStatus().state).toBe('OPEN');
  });

  it('transitions on the NEXT call at or after the timeout, not on a timer', async () => {
    // There is no scheduled timer — the transition is lazy, evaluated when a
    // call arrives. So an idle breaker stays OPEN indefinitely, which is fine.
    const breaker = make({ resetTimeoutMs: 60_000, halfOpenMaxCalls: 2 });
    await trip(breaker);

    vi.advanceTimersByTime(60_000);
    expect(breaker.getStatus().state).toBe('OPEN');

    await breaker.execute(ok);
    expect(breaker.getStatus().state).toBe('HALF_OPEN');
  });

  it('lets the probe call THROUGH once HALF_OPEN', async () => {
    const breaker = make({ resetTimeoutMs: 60_000, halfOpenMaxCalls: 2 });
    await trip(breaker);
    vi.advanceTimersByTime(60_000);

    const fn = vi.fn(ok);
    await expect(breaker.execute(fn)).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledOnce();
  });

  it('logs the recovery probe', async () => {
    const breaker = make({ resetTimeoutMs: 60_000 });
    await trip(breaker);
    vi.advanceTimersByTime(60_000);
    await breaker.execute(ok);

    const info = vi.mocked(logger.info).mock.calls.map((c) => String(c[0])).join('\n');
    expect(info).toContain('HALF_OPEN');
  });
});

describe('HALF_OPEN → CLOSED', () => {
  it('closes after halfOpenMaxCalls successes', async () => {
    const breaker = make({ resetTimeoutMs: 60_000, halfOpenMaxCalls: 2 });
    await trip(breaker);
    vi.advanceTimersByTime(60_000);

    await breaker.execute(ok);
    expect(breaker.getStatus().state).toBe('HALF_OPEN');
    await breaker.execute(ok);
    expect(breaker.getStatus().state).toBe('CLOSED');
  });

  it('a halfOpenMaxCalls of 1 closes on the first success', async () => {
    const breaker = make({ resetTimeoutMs: 30_000, halfOpenMaxCalls: 1 });
    await trip(breaker);
    vi.advanceTimersByTime(30_000);

    await breaker.execute(ok);
    expect(breaker.getStatus().state).toBe('CLOSED');
  });

  it('clears failures and nextRetry on close', async () => {
    const breaker = make({ resetTimeoutMs: 60_000, halfOpenMaxCalls: 1 });
    await trip(breaker);
    vi.advanceTimersByTime(60_000);
    await breaker.execute(ok);

    const status = breaker.getStatus();
    expect(status.failures).toBe(0);
    expect(status.nextRetry).toBeUndefined();
  });

  it('logs the recovery', async () => {
    const breaker = make({ resetTimeoutMs: 60_000, halfOpenMaxCalls: 1 });
    await trip(breaker);
    vi.advanceTimersByTime(60_000);
    await breaker.execute(ok);

    const info = vi.mocked(logger.info).mock.calls.map((c) => String(c[0])).join('\n');
    expect(info).toContain('CLOSED');
    expect(info).toContain('recovered');
  });
});

describe('HALF_OPEN → OPEN', () => {
  it('ONE failure in HALF_OPEN reopens immediately', async () => {
    // Not `failureThreshold` more failures. A still-broken upstream gets one
    // probe per reset window, not three.
    const breaker = make({ resetTimeoutMs: 60_000, failureThreshold: 3 });
    await trip(breaker);
    vi.advanceTimersByTime(60_000);

    await breaker.execute(fail).catch(() => {});
    expect(breaker.getStatus().state).toBe('OPEN');
  });

  it('reopening restarts the full reset window', async () => {
    const breaker = make({ resetTimeoutMs: 60_000 });
    await trip(breaker);
    vi.advanceTimersByTime(60_000);
    await breaker.execute(fail).catch(() => {});

    // The clock is now 12:01:00, and nextRetry must be a fresh 60s out.
    expect(breaker.getStatus().nextRetry).toBe('2026-09-01T12:02:00.000Z');
  });

  it('a partial success run is discarded on reopen', async () => {
    // successes is reset to 0 on the transition to OPEN, so a flapping upstream
    // cannot accumulate half a recovery across several windows.
    const breaker = make({ resetTimeoutMs: 60_000, halfOpenMaxCalls: 3 });
    await trip(breaker);

    vi.advanceTimersByTime(60_000);
    await breaker.execute(ok);
    await breaker.execute(ok);
    expect(breaker.getStatus().state).toBe('HALF_OPEN');

    await breaker.execute(fail).catch(() => {});
    expect(breaker.getStatus().state).toBe('OPEN');
    expect(breaker.getStatus().successes).toBe(0);

    // A fresh window must require the full 3 successes again.
    vi.advanceTimersByTime(60_000);
    await breaker.execute(ok);
    await breaker.execute(ok);
    expect(breaker.getStatus().state).toBe('HALF_OPEN');
    await breaker.execute(ok);
    expect(breaker.getStatus().state).toBe('CLOSED');
  });

  it('survives repeated flapping without getting stuck', async () => {
    const breaker = make({ resetTimeoutMs: 10_000, halfOpenMaxCalls: 1, failureThreshold: 2 });
    await trip(breaker, 2);

    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(10_000);
      await breaker.execute(fail).catch(() => {});
      expect(breaker.getStatus().state).toBe('OPEN');
    }

    vi.advanceTimersByTime(10_000);
    await breaker.execute(ok);
    expect(breaker.getStatus().state).toBe('CLOSED');
  });
});

describe('getStatus', () => {
  it('reports a plain serialisable object for the admin dashboard', async () => {
    const breaker = make();
    await trip(breaker);
    const status = breaker.getStatus();

    expect(() => JSON.stringify(status)).not.toThrow();
    expect(Object.keys(status).sort()).toEqual(['failures', 'lastFailure', 'name', 'nextRetry', 'state', 'successes']);
  });

  it('omits nextRetry when not OPEN', async () => {
    const breaker = make({ resetTimeoutMs: 60_000, halfOpenMaxCalls: 1 });
    await trip(breaker);
    vi.advanceTimersByTime(60_000);
    await breaker.execute(ok);

    expect(breaker.getStatus().state).toBe('CLOSED');
    expect(breaker.getStatus().nextRetry).toBeUndefined();
  });

  it('does not mutate state', async () => {
    const breaker = make();
    await trip(breaker);
    const a = breaker.getStatus();
    const b = breaker.getStatus();
    expect(a).toEqual(b);
  });
});

describe('the shipped singletons', () => {
  it('amazon and stripe breakers are configured as documented, and are independent', async () => {
    vi.resetModules();
    const mod = await import('../../utils/circuit-breaker.util.js');

    const [amazon, stripe] = mod.getAllCircuitBreakerStatuses();
    expect(amazon).toMatchObject({ name: 'amazon-advertising-api', state: 'CLOSED' });
    expect(stripe).toMatchObject({ name: 'stripe-api', state: 'CLOSED' });

    // Tripping one must not affect the other.
    for (let i = 0; i < 5; i++) await mod.amazonCircuitBreaker.execute(fail).catch(() => {});
    const [amazonAfter, stripeAfter] = mod.getAllCircuitBreakerStatuses();
    expect(amazonAfter!.state).toBe('OPEN');
    expect(stripeAfter!.state).toBe('CLOSED');
  });

  it('stripe opens sooner than amazon — a payment failure must surface fast', async () => {
    vi.resetModules();
    const mod = await import('../../utils/circuit-breaker.util.js');

    for (let i = 0; i < 3; i++) await mod.stripeCircuitBreaker.execute(fail).catch(() => {});
    expect(mod.stripeCircuitBreaker.getStatus().state).toBe('OPEN');

    vi.resetModules();
    const fresh = await import('../../utils/circuit-breaker.util.js');
    for (let i = 0; i < 3; i++) await fresh.amazonCircuitBreaker.execute(fail).catch(() => {});
    // Amazon's threshold is 5, so 3 failures leave it closed.
    expect(fresh.amazonCircuitBreaker.getStatus().state).toBe('CLOSED');
  });

  it('getAllCircuitBreakerStatuses returns both, in a stable order', async () => {
    vi.resetModules();
    const mod = await import('../../utils/circuit-breaker.util.js');
    expect(mod.getAllCircuitBreakerStatuses().map((s) => s.name)).toEqual([
      'amazon-advertising-api',
      'stripe-api',
    ]);
  });
});
