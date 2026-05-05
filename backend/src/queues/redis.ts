import IORedis from 'ioredis';
import { logger } from '../utils/logger.js';

export const redisConnection = new IORedis({
  host:     process.env['REDIS_HOST']     ?? '127.0.0.1',
  port:     Number(process.env['REDIS_PORT'] ?? '6379'),
  password: process.env['REDIS_PASSWORD'] ?? undefined,
  maxRetriesPerRequest: null, // required by BullMQ
  lazyConnect: true,
  retryStrategy() {
    // Keep API boot stable when Redis is down; avoid infinite reconnect/error spam.
    return null;
  },
});

redisConnection.on('error', (err) => {
  const message = err.message?.trim() ? err.message : String(err);
  logger.error(`Redis connection error: ${message}`);
});
