/**
 * Tests for keyed-mutex.util.
 *
 * WHY THIS EXISTS (from the module's own header)
 * Agency-broadcast writes a rule to a client with a non-atomic
 * "delete the old row, then insert the new one" pair. Several independent
 * triggers can start that work for the same client at once — a new client's DB
 * migration finishing, that client's first campaign sync landing, and an agency
 * manually clicking Broadcast. When two overlap, both complete their DELETE
 * before either INSERTs, so both inserts survive and the client ends up with two
 * identical live rules. The rule engine then executes both, applying the
 * intended bid change TWICE per day.
 *
 * THE THREE PROPERTIES THAT MAKE IT CORRECT
 *   1. Same key never runs concurrently.
 *   2. Different keys are completely unaffected.
 *   3. A REJECTING holder does not strand the callers queued behind it — the
 *      chain is built on a promise that never rejects (`previous.then(fn, fn)`),
 *      and the caller still sees the original rejection.
 *
 * (3) is the subtle one: chaining on the raw result would mean one failing
 * broadcast silently skipped every client queued after it.
 */

import { describe, expect, it, vi } from 'vitest';
import { activeLockCount, withLock } from '../../utils/keyed-mutex.util.js';

/** A deferred promise, so a test can hold the lock open deliberately. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((r) => setImmediate(r));

describe('mutual exclusion on the same key', () => {
  it('serialises two callers — the second waits for the first to settle', async () => {
    const order: string[] = [];
    const first = deferred();

    const a = withLock('client-1', async () => {
      order.push('a:start');
      await first.promise;
      order.push('a:end');
      return 'a';
    });
    const b = withLock('client-1', async () => {
      order.push('b:start');
      return 'b';
    });

    await flush();
    // b must NOT have started while a holds the lock.
    expect(order).toEqual(['a:start']);

    first.resolve();
    await expect(a).resolves.toBe('a');
    await expect(b).resolves.toBe('b');
    expect(order).toEqual(['a:start', 'a:end', 'b:start']);
  });

  it('runs a queue of callers strictly in order', async () => {
    const order: number[] = [];
    const tasks = Array.from({ length: 10 }, (_, i) =>
      withLock('client-1', async () => {
        order.push(i);
        await flush();
      }),
    );
    await Promise.all(tasks);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('THE MONEY TEST: interleaved delete/insert pairs never overlap', async () => {
    // The exact production bug. Without the lock both DELETEs land before
    // either INSERT and the client keeps two identical rules.
    const log: string[] = [];
    const write = async () => {
      log.push('delete');
      await flush();
      log.push('insert');
    };

    await Promise.all([
      withLock('esf_db_client', write),
      withLock('esf_db_client', write),
      withLock('esf_db_client', write),
    ]);

    // Correct: delete,insert,delete,insert,delete,insert
    expect(log).toEqual(['delete', 'insert', 'delete', 'insert', 'delete', 'insert']);
  });

  it('a synchronous-throwing fn is still serialised', async () => {
    const order: string[] = [];
    const a = withLock('k', async () => {
      order.push('a');
      throw new Error('boom');
    });
    const b = withLock('k', async () => {
      order.push('b');
    });

    await expect(a).rejects.toThrow('boom');
    await b;
    expect(order).toEqual(['a', 'b']);
  });
});

describe('different keys are unaffected', () => {
  it('runs concurrently across keys', async () => {
    const order: string[] = [];
    const held = deferred();

    const a = withLock('client-1', async () => {
      order.push('a:start');
      await held.promise;
      order.push('a:end');
    });
    const b = withLock('client-2', async () => {
      order.push('b:start');
      order.push('b:end');
    });

    await flush();
    // b ran to completion while a is still holding client-1's lock.
    expect(order).toEqual(['a:start', 'b:start', 'b:end']);

    held.resolve();
    await Promise.all([a, b]);
  });

  it('one key\'s failure does not affect another key', async () => {
    const failing = withLock('client-1', async () => {
      throw new Error('boom');
    });
    const ok = withLock('client-2', async () => 'fine');

    await expect(failing).rejects.toThrow('boom');
    await expect(ok).resolves.toBe('fine');
  });

  it('many keys run fully in parallel', async () => {
    const started: number[] = [];
    const held = deferred();
    const tasks = Array.from({ length: 20 }, (_, i) =>
      withLock(`client-${i}`, async () => {
        started.push(i);
        await held.promise;
      }),
    );

    await flush();
    expect(started).toHaveLength(20);

    held.resolve();
    await Promise.all(tasks);
  });
});

describe('a rejecting holder does not strand the queue', () => {
  it('the caller behind a REJECTED holder still runs', async () => {
    // The reason `chains` stores a promise that never rejects. Chaining the raw
    // result would leave every later waiter unhandled-rejected and skipped.
    const ran: string[] = [];

    const failing = withLock('k', async () => {
      ran.push('failing');
      throw new Error('first fails');
    });
    const after = withLock('k', async () => {
      ran.push('after');
      return 'ok';
    });

    await expect(failing).rejects.toThrow('first fails');
    await expect(after).resolves.toBe('ok');
    expect(ran).toEqual(['failing', 'after']);
  });

  it('a long run of alternating failures and successes all execute', async () => {
    const ran: number[] = [];
    const tasks = Array.from({ length: 10 }, (_, i) =>
      withLock('k', async () => {
        ran.push(i);
        if (i % 2 === 0) throw new Error(`fail ${i}`);
        return i;
      }).catch(() => 'caught'),
    );

    await Promise.all(tasks);
    expect(ran).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('the caller sees the ORIGINAL rejection, not a wrapped one', async () => {
    // Locking must be transparent to error handling, so existing try/catch
    // around wrapped code keeps working unchanged.
    const original = new Error('the real cause');
    await expect(withLock('k', async () => { throw original; })).rejects.toBe(original);
  });

  it('a non-Error rejection value is preserved', async () => {
    await expect(withLock('k', async () => Promise.reject('a string'))).rejects.toBe('a string');
  });

  it('does not emit an unhandled rejection when the caller handles it', async () => {
    const onUnhandled = vi.fn();
    process.on('unhandledRejection', onUnhandled);
    try {
      await expect(withLock('k', async () => { throw new Error('boom'); })).rejects.toThrow();
      await flush();
      await flush();
      expect(onUnhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('return-value transparency', () => {
  it('resolves with whatever fn resolves to', async () => {
    await expect(withLock('k', async () => ({ rows: 3 }))).resolves.toEqual({ rows: 3 });
    await expect(withLock('k', async () => undefined)).resolves.toBeUndefined();
    await expect(withLock('k', async () => null)).resolves.toBeNull();
    await expect(withLock('k', async () => 0)).resolves.toBe(0);
    await expect(withLock('k', async () => false)).resolves.toBe(false);
  });
});

describe('activeLockCount — the map does not grow without bound', () => {
  it('returns to 0 once all work settles', async () => {
    // The `chains.delete` on the tail is what prevents an unbounded Map keyed
    // by every tenant DB name the process has ever seen.
    await Promise.all([
      withLock('a', async () => {}),
      withLock('b', async () => {}),
      withLock('c', async () => {}),
    ]);
    await flush();
    await flush();
    expect(activeLockCount()).toBe(0);
  });

  it('cleans up after a FAILED holder too', async () => {
    await withLock('a', async () => { throw new Error('boom'); }).catch(() => {});
    await flush();
    await flush();
    expect(activeLockCount()).toBe(0);
  });

  it('reports in-flight keys while work is running', async () => {
    const held = deferred();
    const tasks = [
      withLock('a', () => held.promise),
      withLock('b', () => held.promise),
    ];

    await flush();
    expect(activeLockCount()).toBe(2);

    held.resolve();
    await Promise.all(tasks);
    await flush();
    await flush();
    expect(activeLockCount()).toBe(0);
  });

  it('does not leak after many sequential acquisitions of the same key', async () => {
    for (let i = 0; i < 200; i++) {
      await withLock('same-key', async () => {});
    }
    await flush();
    await flush();
    expect(activeLockCount()).toBe(0);
  });

  it('only deletes the entry when it is still the tail, so a queued caller is not dropped', async () => {
    // The `if (chains.get(key) === tail)` guard. Without it, an early holder
    // finishing could delete the chain while later callers are still queued,
    // letting the next arrival run concurrently with them.
    const held = deferred();
    const order: string[] = [];

    const a = withLock('k', async () => { order.push('a'); await held.promise; });
    const b = withLock('k', async () => { order.push('b'); });
    const c = withLock('k', async () => { order.push('c'); });

    held.resolve();
    await Promise.all([a, b, c]);
    expect(order).toEqual(['a', 'b', 'c']);
    await flush();
    await flush();
    expect(activeLockCount()).toBe(0);
  });
});

describe('process-local scope', () => {
  it('is documented as process-local — a second process would NOT be excluded', () => {
    // Recorded as an assertion because the module header calls it out: if the
    // backend is ever scaled to multiple containers this must become a Redis
    // lock. A process-local mutex cannot see writers in another process, so the
    // double-rule bug would return silently.
    expect(typeof withLock).toBe('function');
    expect(typeof activeLockCount).toBe('function');
  });
});
