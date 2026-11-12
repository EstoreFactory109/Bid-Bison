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
 * A FAILING ITEM IS CONTAINED
 * One item throwing used to reject the whole `Promise.all` while the other
 * workers kept draining the queue unobserved. Now the error is logged and that
 * worker moves on, so every item is still attempted and the run resolves.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sleep, withWorkers } from '../../utils/retry';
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

describe('withWorkers — a failing item is contained', () => {
  it('resolves even when an item throws, and logs the error', async () => {
    await expect(
      withWorkers([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error('item 2 failed');
      }),
    ).resolves.toBeUndefined();

    const errors = logEntries().filter((e) => e['level'] === 'error');
    expect(errors).toHaveLength(1);
    expect(String(errors[0]!['error'])).toContain('item 2 failed');
  });

  it('keeps processing the remaining items after a throw', async () => {
    const processed: number[] = [];

    await withWorkers([1, 2, 3, 4], 1, async (n) => {
      processed.push(n);
      if (n === 2) throw new Error('boom');
    });

    expect(processed).toEqual([1, 2, 3, 4]);
  });

  it('a caller that wraps its own fn still sees every failure itself', async () => {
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
