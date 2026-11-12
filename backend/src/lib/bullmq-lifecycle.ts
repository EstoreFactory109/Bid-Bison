import type { Queue, Worker } from 'bullmq';
import { logger } from '../utils/logger.js';

/**
 * Process-wide bookkeeping for BullMQ objects.
 *
 * - Every Queue gets an 'error' listener. BullMQ re-emits Redis connection errors on
 *   each Queue, and an 'error' event with no listener is thrown by Node's EventEmitter,
 *   which would take the whole API + worker process down on a Redis blip.
 * - Every Worker is remembered so a graceful shutdown can stop it taking new jobs and
 *   let the active ones finish, instead of leaving them stalled for a re-run.
 */

const workers = new Set<Worker>();

export function trackQueue<Q extends Queue>(queue: Q): Q {
  let last = '';
  let lastAt = 0;
  queue.on('error', (err: Error) => {
    const text = err?.message || String(err);
    const now = Date.now();
    // Same message within 30 s is a reconnect loop, not news.
    if (text === last && now - lastAt < 30_000) return;
    last = text;
    lastAt = now;
    logger.error(`queue ${queue.name} error: ${text}`);
  });
  return queue;
}

export function registerWorker<W extends Worker>(worker: W): W {
  workers.add(worker);
  return worker;
}

/** Stops every registered worker; active jobs are allowed to finish. Never throws. */
export async function closeAllWorkers(): Promise<void> {
  await Promise.allSettled(
    [...workers].map((w) =>
      w.close().catch((err: unknown) => {
        logger.error(`worker ${w.name} close failed: ${err instanceof Error ? err.message : String(err)}`);
      }),
    ),
  );
}
