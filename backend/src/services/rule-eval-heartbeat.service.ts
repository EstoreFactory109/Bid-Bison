import { redisConnection } from '../queues/redis.js';
import { HEARTBEAT_TTL_SECONDS } from '../utils/schedule-catchup.util.js';
import { logger } from '../utils/logger.js';

/**
 * When each account and marketplace's daily rule evaluation (the stock rules and the AI check)
 * last finished, kept in Redis, so the scheduler can run one that was missed. Best-effort: a
 * Redis failure never fails a job and never blocks the scheduler.
 */
const key = (userId: string, marketplaceId: string): string => `rule-eval:last:${userId}:${marketplaceId}`;

export const ruleEvalHeartbeat = {
  /** The daily run of this account and marketplace finished just now. */
  async mark(userId: string, marketplaceId: string): Promise<void> {
    try {
      await redisConnection.set(key(userId, marketplaceId), String(Date.now()), 'EX', HEARTBEAT_TTL_SECONDS);
    } catch (err) {
      logger.warn(`rule-eval heartbeat: could not record the run for userId=${userId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  /** Last finish time (ms) per `userId:marketplaceId`; null = no record. A failed read is all null. */
  async lastRuns(pairs: ReadonlyArray<{ userId: string; marketplaceId: string }>): Promise<Array<number | null>> {
    if (!pairs.length) return [];
    try {
      const values = await redisConnection.mget(pairs.map((p) => key(p.userId, p.marketplaceId)));
      return values.map((v) => (v === null ? null : Number(v)));
    } catch (err) {
      logger.warn(`rule-eval heartbeat: could not read the last runs: ${err instanceof Error ? err.message : String(err)}`);
      return pairs.map(() => null);
    }
  },
};
