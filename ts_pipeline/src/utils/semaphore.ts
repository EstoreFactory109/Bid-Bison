/**
 * At most `limit` tasks run at once; the rest wait in order. Used by the queue loop to cap
 * how many Amazon calls are in flight across every user (Amazon's own limits are per
 * profile / seller; this cap protects our own process, sockets and memory).
 */
export class Semaphore {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly limit: number) {
    if (!(limit >= 1)) throw new Error('Semaphore limit must be at least 1');
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  /** Tasks running now (for the throughput log line). */
  get inUse(): number {
    return this.active;
  }
}

/**
 * Runs `fn` over `items` with at most `concurrency` at a time and waits for all of them.
 * A rejected item does not stop the others; its error is returned in place of the result.
 */
export async function mapLimited<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<Array<R | Error>> {
  const out: Array<R | Error> = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i]!);
      } catch (err) {
        out[i] = err instanceof Error ? err : new Error(String(err));
      }
    }
  });
  await Promise.all(runners);
  return out;
}
