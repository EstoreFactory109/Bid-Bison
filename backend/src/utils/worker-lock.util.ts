import type IORedis from 'ioredis';

export class WorkerLock {
  constructor(private readonly redis: IORedis) {}

  /** Acquire a lock. Returns true if the lock was obtained, false if already held. */
  async acquire(key: string, ttlMs: number): Promise<boolean> {
    const result = await this.redis.set(key, '1', 'PX', ttlMs, 'NX');
    return result === 'OK';
  }

  async release(key: string): Promise<void> {
    await this.redis.del(key);
  }

  lockKey(prefix: string, userId: string, type: string): string {
    return `lock:${prefix}:${userId}:${type}`;
  }

  lockKeyWithMarketplace(prefix: string, userId: string, marketplaceId: string, type: string): string {
    return `lock:${prefix}:${userId}:${marketplaceId}:${type}`;
  }

  /**
   * Run a function only if the lock can be acquired; skip silently if already locked.
   * Always releases the lock when done (success or failure).
   */
  async runWithLock<T>(
    key: string,
    ttlMs: number,
    fn: () => Promise<T>,
  ): Promise<T | null> {
    const acquired = await this.acquire(key, ttlMs);
    if (!acquired) return null;
    try {
      return await fn();
    } finally {
      await this.release(key).catch(() => {});
    }
  }
}
