/**
 * Tests for utils/retry — the concurrency and retry primitives the whole daemon
 * is built on.
 *
 * `withWorkers` IS THE ONLY THING BOUNDING DB LOAD
 * `runReportRequester` calls it with `REQUESTER_WORKERS` (default 10) over every
 * tenant with pending reports, and each item opens its own tenant DB connection.
 * So the concurrency cap is what keeps N tenants from becoming N simultaneous
 * MySQL connections. A cap that silently fails to bound — or worse, that drops
 * items — is the difference between a steady daemon and one that exhausts
 * max_connections on a busy morning.
 *
 * Two properties matter and are pinned below:
 *   1. Never more than `concurrency` items in flight at once.
 *   2. EVERY item is processed exactly once — no drops, no duplicates.
 *
 * (1) alone is not enough: a naive `slice` implementation bounds concurrency and
 * still loses the tail.
 *
 * A REJECTION IS NOT CONTAINED — and callers must know
 * `withWorkers` does not catch. One throwing item rejects the whole
 * `Promise.all`, and the OTHER workers keep draining the shared queue in the
 * background. That is pinned rather than fixed, because every production caller
 * already wraps its own `fn` in try/catch (see processUserRequester), so the
 * containment lives at the call site.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sleep, withRetry, withWorkers } from '../../utils/retry';
import { logEntries } from '../setup';

const flush = () => new Promise<void>((r) => setImmediate(r));

/** A deferred promise, so a test can hold a worker open deliberately. */
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('withWorkers — every item processed exactly once', () => {
  it('processes every item', async () => {
    const seen: number[] = [];
    await withWorkers([1, 2, 3, 4, 5], 2, async (n) => {
      seen.push(n);
    });
    expect(seen.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  });

  it('processes each item exactly ONCE — no duplicates', async () => {
    const counts = new Map<number, number>();
    const items = Array.from({ length: 200 }, (_, i) => i);

    await withWorkers(items, 10, async (n) => {
      counts.set(n, (counts.get(n) ?? 0) + 1);
      await flush();
    });

    expect(counts.size).toBe(200);
    expect([...counts.values()].every((c) => c === 1)).toBe(true);
  });

  it('does not lose the TAIL when items outnumber workers', async () => {
    // The failure mode of a naive `items.slice(0, concurrency)` implementation:
    // concurrency is bounded and everything past the first batch is dropped.
    const seen: number[] = [];
    const items = Array.from({ length: 97 }, (_, i) => i);

    await withWorkers(items, 10, async (n) => {
      seen.push(n);
    });

    expect(seen).toHaveLength(97);
    expect(seen.sort((a, b) => a - b)).toEqual(items);
  });

  it('handles an empty item list without spawning a worker', async () => {
    const fn = vi.fn();
    await withWorkers([], 10, fn);
    expect(fn).not.toHaveBeenCalled();
  });

  it('handles a single item', async () => {
    const seen: string[] = [];
    await withWorkers(['only'], 10, async (s) => {
      seen.push(s);
    });
    expect(seen).toEqual(['only']);
  });

  it('does not mutate the caller\'s array', async () => {
    // `[...items]` inside — without the copy, `queue.shift()` would empty the
    // caller's own array, and `runReportRequester` reuses its user list.
    const items = [1, 2, 3];
    await withWorkers(items, 2, async () => {});
    expect(items).toEqual([1, 2, 3]);
  });
});

describe('withWorkers — the concurrency bound', () => {
  it('never exceeds `concurrency` items in flight', async () => {
    // The property that keeps tenant DB connections bounded.
    let inFlight = 0;
    let peak = 0;

    await withWorkers(Array.from({ length: 50 }, (_, i) => i), 5, async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await flush();
      inFlight -= 1;
    });

    expect(peak).toBeLessThanOrEqual(5);
  });

  it('actually REACHES the cap — it is parallel, not sequential', async () => {
    // The mirror assertion. A bound of 5 that only ever runs 1 at a time would
    // pass the test above and make the requester ~5x slower.
    let inFlight = 0;
    let peak = 0;
    const gate = deferred();

    const run = withWorkers(Array.from({ length: 20 }, (_, i) => i), 5, async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await gate.promise;
      inFlight -= 1;
    });

    await flush();
    expect(peak).toBe(5);

    gate.resolve();
    await run;
  });

  it('spawns only as many workers as there are items', async () => {
    // `Math.min(concurrency, items.length)`. Without it, 10 workers would race
    // on a 2-item queue and 8 would exit immediately — harmless, but the min
    // also makes the "reaches the cap" assertion above meaningful.
    let peak = 0;
    let inFlight = 0;
    const gate = deferred();

    const run = withWorkers([1, 2], 10, async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await gate.promise;
      inFlight -= 1;
    });

    await flush();
    expect(peak).toBe(2);

    gate.resolve();
    await run;
  });

  it('a concurrency of 1 is strictly sequential', async () => {
    const order: string[] = [];
    await withWorkers([1, 2, 3], 1, async (n) => {
      order.push(`start-${n}`);
      await flush();
      order.push(`end-${n}`);
    });

    expect(order).toEqual([
      'start-1', 'end-1',
      'start-2', 'end-2',
      'start-3', 'end-3',
    ]);
  });

  it('a concurrency LARGER than the item count still processes everything once', async () => {
    const seen: number[] = [];
    await withWorkers([1, 2, 3], 100, async (n) => {
      seen.push(n);
    });
    expect(seen.sort()).toEqual([1, 2, 3]);
  });

  it('GAP: a concurrency of 0 spawns NO workers, so nothing is processed', async () => {
    // `Math.min(0, n)` is 0, so `Array.from({length: 0})` yields no workers and
    // the promise resolves immediately with the queue untouched. A misconfigured
    // `REQUESTER_WORKERS=0` would therefore make the daemon silently do nothing
    // — no error, no log, a clean exit.
    //
    // Pinned as current behaviour. The fix is a `Math.max(1, concurrency)`
    // clamp; index.ts should also validate the env value.
    const fn = vi.fn();
    await withWorkers([1, 2, 3], 0, fn);
    expect(fn).not.toHaveBeenCalled();
  });

  it('GAP: a NEGATIVE concurrency behaves the same way', async () => {
    const fn = vi.fn();
    await withWorkers([1, 2, 3], -5, fn);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('withWorkers — error propagation', () => {
  it('rejects when an item throws', async () => {
    await expect(
      withWorkers([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error('item 2 failed');
      }),
    ).rejects.toThrow('item 2 failed');
  });

  it('propagates the ORIGINAL error, unwrapped', async () => {
    const original = new Error('the real cause');
    await expect(
      withWorkers([1], 1, async () => {
        throw original;
      }),
    ).rejects.toBe(original);
  });

  it('does NOT contain the failure — callers must wrap their own fn', async () => {
    // No try/catch inside. One throwing item rejects the whole Promise.all, and
    // the surviving workers keep draining the shared queue in the background.
    // Every production caller already wraps `fn` (processUserRequester catches
    // per user), so containment lives at the call site — pinned so a future
    // caller does not assume otherwise.
    const processed: number[] = [];

    await expect(
      withWorkers([1, 2, 3, 4], 1, async (n) => {
        processed.push(n);
        if (n === 2) throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    // Sequential + throwing on the 2nd means items 3 and 4 were never reached.
    expect(processed).toEqual([1, 2]);
  });

  it('a caller that wraps its own fn gets full completion despite failures', async () => {
    // The pattern the daemon actually uses.
    const ok: number[] = [];
    const failed: number[] = [];

    await withWorkers([1, 2, 3, 4, 5], 2, async (n) => {
      try {
        if (n % 2 === 0) throw new Error(`item ${n}`);
        ok.push(n);
      } catch {
        failed.push(n);
      }
    });

    expect(ok.sort()).toEqual([1, 3, 5]);
    expect(failed.sort()).toEqual([2, 4]);
  });
});

describe('sleep', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves after the requested delay', async () => {
    const fn = vi.fn();
    void sleep(1000).then(fn);

    await vi.advanceTimersByTimeAsync(999);
    expect(fn).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(fn).toHaveBeenCalledOnce();
  });

  it('resolves on the next tick for a delay of 0', async () => {
    const fn = vi.fn();
    void sleep(0).then(fn);
    await vi.advanceTimersByTimeAsync(0);
    expect(fn).toHaveBeenCalledOnce();
  });

  it('resolves immediately for a negative delay, rather than hanging', async () => {
    const fn = vi.fn();
    void sleep(-100).then(fn);
    await vi.advanceTimersByTimeAsync(0);
    expect(fn).toHaveBeenCalledOnce();
  });
});

describe('withRetry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the value on the first success, without sleeping', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    await expect(withRetry(fn)).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledOnce();
  });

  it('retries and succeeds on a later attempt', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error('transient'))
      .mockResolvedValue('ok');

    const promise = withRetry(fn, { delayMs: 100 });
    await vi.advanceTimersByTimeAsync(100);

    await expect(promise).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('defaults to 3 attempts', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('always fails'));
    // The rejection expectation is attached BEFORE the timers advance, so the
    // promise is never momentarily unhandled (which Vitest reports as an
    // unhandled error even though the test passes).
    const settled = expect(withRetry(fn, { delayMs: 10 })).rejects.toThrow('always fails');

    await vi.advanceTimersByTimeAsync(10 + 20);
    await settled;
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('honours a custom attempt count', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('nope'));
    const settled = expect(withRetry(fn, { attempts: 5, delayMs: 10 })).rejects.toThrow('nope');

    await vi.advanceTimersByTimeAsync(10 + 20 + 30 + 40);
    await settled;
    expect(fn).toHaveBeenCalledTimes(5);
  });

  it('backs off LINEARLY — delayMs × attempt number', async () => {
    // `sleep(delayMs * i)`, not exponential. So attempts 1..3 wait 100, 200 —
    // a total of 300ms before giving up, not 100 + 200 + 400.
    const fn = vi.fn().mockRejectedValue(new Error('nope'));
    const settled = expect(withRetry(fn, { attempts: 3, delayMs: 100 })).rejects.toThrow('nope');

    await vi.advanceTimersByTimeAsync(99);
    expect(fn).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(fn).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(199);
    expect(fn).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1);
    expect(fn).toHaveBeenCalledTimes(3);

    await settled;
  });

  it('does NOT sleep after the final attempt', async () => {
    // The last failure rethrows immediately, so a caller is not left waiting a
    // final backoff for a result that is already decided.
    const fn = vi.fn().mockRejectedValue(new Error('nope'));
    const promise = withRetry(fn, { attempts: 1, delayMs: 10_000 });

    await expect(promise).rejects.toThrow('nope');
    expect(fn).toHaveBeenCalledOnce();
  });

  it('rethrows the ORIGINAL error, not a wrapper', async () => {
    const original = new Error('the real cause');
    const promise = withRetry(vi.fn().mockRejectedValue(original), { attempts: 1 });
    await expect(promise).rejects.toBe(original);
  });

  it('a single attempt means no retry at all', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('nope'));
    await expect(withRetry(fn, { attempts: 1 })).rejects.toThrow();
    expect(fn).toHaveBeenCalledOnce();
  });

  it('logs the give-up at WARN, naming the label and the attempt count', async () => {
    // An exhausted retry means a report was not fetched; it has to be visible
    // at warn, not buried at debug.
    const fn = vi.fn().mockRejectedValue(new Error('upstream down'));
    const settled = expect(
      withRetry(fn, { attempts: 2, delayMs: 10, label: 'createSpReport' }),
    ).rejects.toThrow();

    await vi.advanceTimersByTimeAsync(10);
    await settled;

    const warn = logEntries().filter((e) => e['level'] === 'warn');
    expect(warn).toHaveLength(1);
    expect(String(warn[0]!['message'])).toContain('createSpReport');
    expect(String(warn[0]!['message'])).toContain('2 attempts');
    expect(String(warn[0]!['message'])).toContain('upstream down');
  });

  it('logs each intermediate retry at DEBUG, not WARN', async () => {
    // A transient failure that recovers must not page anyone.
    const fn = vi.fn().mockRejectedValueOnce(new Error('blip')).mockResolvedValue('ok');
    const promise = withRetry(fn, { delayMs: 10, label: 'downloadReport' });

    await vi.advanceTimersByTimeAsync(10);
    await promise;

    const entries = logEntries();
    expect(entries.filter((e) => e['level'] === 'warn')).toHaveLength(0);
    expect(entries.filter((e) => e['level'] === 'debug')).toHaveLength(1);
    expect(String(entries[0]!['message'])).toContain('downloadReport attempt 1 failed');
  });

  it('defaults the label to "operation"', async () => {
    const promise = withRetry(vi.fn().mockRejectedValue(new Error('x')), { attempts: 1 });
    await expect(promise).rejects.toThrow();
    expect(String(logEntries()[0]!['message'])).toContain('operation failed');
  });

  it('stringifies a non-Error rejection for the log', async () => {
    const promise = withRetry(async () => Promise.reject('a bare string'), { attempts: 1 });
    await expect(promise).rejects.toBe('a bare string');
    expect(String(logEntries()[0]!['message'])).toContain('a bare string');
  });

  it('passes through a falsy resolved value rather than treating it as failure', async () => {
    // `return await fn()` — no truthiness check, so 0, '' and false are real
    // results. A report row count of 0 is a legitimate answer.
    for (const value of [0, '', false, null]) {
      await expect(withRetry(async () => value)).resolves.toBe(value);
    }
  });

  it('an empty options object uses every default', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    await expect(withRetry(fn, {})).resolves.toBe('ok');
  });
});
