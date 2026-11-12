/**
 * timeout.util.ts — race a promise against a timer. Leaf module: imports nothing.
 */

/**
 * `promise`, or a rejection with `new Error(message)` once `ms` passes first. The timer is
 * not cleared when the promise settles (it fires into an already-settled race).
 */
export function raceTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(message)), ms),
    ),
  ]);
}
