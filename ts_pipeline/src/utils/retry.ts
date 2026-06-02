import { logger } from './logger';

/**
 * Process items with bounded concurrency — N items run in parallel at a time.
 * Safe for I/O-bound tasks (DB + HTTP). Does NOT spin up OS threads.
 *
 * Example: withWorkers(users, 10, user => processUser(user))
 * → processes 10 users simultaneously, queues the rest until a slot frees.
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
        await fn(item);
      }
    },
  );
  await Promise.all(workers);
}

export async function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  options: { attempts?: number; delayMs?: number; label?: string } = {},
): Promise<T> {
  const { attempts = 3, delayMs = 1000, label = 'operation' } = options;

  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      const isLast = i === attempts;
      const msg = err instanceof Error ? err.message : String(err);
      if (isLast) {
        logger.warn(`${label} failed after ${attempts} attempts: ${msg}`);
        throw err;
      }
      logger.debug(`${label} attempt ${i} failed, retrying in ${delayMs}ms: ${msg}`);
      await sleep(delayMs * i);
    }
  }
  throw new Error('unreachable');
}
