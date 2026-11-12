import { logger } from './logger';

/**
 * Process items with bounded concurrency — N items run in parallel at a time.
 * Safe for I/O-bound tasks (DB + HTTP). Does NOT spin up OS threads.
 *
 * Example: withWorkers(users, 10, user => processUser(user))
 * → processes 10 users simultaneously, queues the rest until a slot frees.
 *
 * One item throwing never stops the others: the error is logged and its worker
 * moves on to the next item. (It used to reject the whole run while the other
 * workers kept draining the queue unobserved.) Callers that want their own
 * handling still catch inside `fn`, as every production caller does.
 */
export async function withWorkers<T>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (queue.length) {
        const item = queue.shift()!;
        try {
          await fn(item);
        } catch (err) {
          logger.error('withWorkers: item failed', { error: err instanceof Error ? err.message : String(err) });
        }
      }
    },
  );
  await Promise.all(workers);
}

export async function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
