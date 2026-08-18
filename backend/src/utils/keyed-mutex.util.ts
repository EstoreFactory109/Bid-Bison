/**
 * Serializes async work by key, within this process.
 *
 * Callers passing the SAME key never run concurrently — the second caller waits for
 * the first to settle. Callers with DIFFERENT keys are completely unaffected and still
 * run in parallel.
 *
 * Why this exists: agency-broadcast writes a rule to a client with a non-atomic
 * "delete the old row, then insert the new one" pair. Several independent triggers can
 * start that work for the same client at the same time (a new client's DB migration
 * finishing, that client's first campaign sync landing, and an agency manually clicking
 * Broadcast). When two overlap, both complete their delete before either inserts, so both
 * inserts survive and the client ends up with two identical live rules — which the rule
 * engine then executes twice, applying the intended bid/budget change twice per day.
 * Keying on the client's tenant DB name makes those writes mutually exclusive per client
 * while leaving every other client's broadcast running at full concurrency.
 *
 * Scope: process-local by design. The workers are imported into the same Node process as
 * the HTTP server (see server.ts) and production runs a single backend container, so one
 * process covers every writer today. If the backend is ever scaled to multiple containers,
 * this must be replaced with a shared lock (e.g. Redis) — a process-local mutex cannot see
 * writers in another process.
 */

/**
 * Tail of the promise chain per key. The stored promise is deliberately one that never
 * rejects: if it could reject, a single failing caller would cause every later waiter on
 * that key to be skipped instead of run.
 */
const chains = new Map<string, Promise<void>>();

/**
 * Runs `fn` once no other `withLock` call with the same `key` is in flight.
 *
 * The caller's own promise resolves/rejects exactly as `fn` does — locking is transparent
 * to error handling, so existing try/catch behaviour around wrapped code is unchanged.
 */
export function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = chains.get(key) ?? Promise.resolve();

  // Run `fn` once the previous holder settles, whether it resolved or rejected, so one
  // caller's failure never strands the callers queued behind it.
  const result = previous.then(fn, fn);

  // Chain on a version that swallows the outcome (see `chains` note above), then drop the
  // entry once this call is the last one queued, so the map cannot grow without bound.
  const tail = result.then(() => undefined, () => undefined);
  chains.set(key, tail);
  void tail.then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });

  return result;
}

/** Number of keys with work currently queued. Exposed for diagnostics/tests only. */
export function activeLockCount(): number {
  return chains.size;
}
