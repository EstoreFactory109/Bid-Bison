import IORedis from 'ioredis';
import { logger } from '../utils/logger.js';

const redisTls = process.env['REDIS_TLS'] !== 'false';

export const redisConnection = new IORedis({
  host:     process.env['REDIS_HOST']     ?? '127.0.0.1',
  port:     Number(process.env['REDIS_PORT'] ?? '6379'),
  password: process.env['REDIS_PASSWORD'] || undefined,
  db:       Number(process.env['REDIS_DB'] ?? '0'),
  tls:      redisTls ? { rejectUnauthorized: false } : undefined,
  maxRetriesPerRequest: null, // required by BullMQ
  lazyConnect: true,
  // Reconnect with capped backoff. This previously returned null, which tells
  // ioredis to STOP retrying forever. Managed Redis (Redis Cloud) recycles
  // connections on idle timeout, failover and maintenance, so every drop killed a
  // worker's blocking connection permanently: the worker silently stopped
  // consuming, jobs piled up in `waiting`, and the API still looked healthy
  // because HTTP routes never touch Redis. Boot stays non-blocking via
  // lazyConnect, and the 5s cap keeps reconnect attempts from becoming a tight loop.
  retryStrategy(times) {
    return Math.min(times * 200, 5_000);
  },
});

// Throttle connection-error logging so a prolonged outage can't flood the logs —
// the original reason retries were disabled. One line per 30s is enough to notice.
let lastErrorLoggedAt = 0;
redisConnection.on('error', (err) => {
  const now = Date.now();
  if (now - lastErrorLoggedAt < 30_000) return;
  lastErrorLoggedAt = now;
  const message = err.message?.trim() ? err.message : String(err);
  logger.error(`Redis connection error: ${message}`);
});

// Reconnects are the signal that matters when jobs stop being processed — without
// these, a silently dead worker pool is invisible until a queue backs up.
redisConnection.on('reconnecting', (delay: number) => {
  logger.warn(`Redis reconnecting in ${delay}ms`);
});
redisConnection.on('end', () => {
  logger.error('Redis connection closed — BullMQ workers will not consume until it is re-established');
});
