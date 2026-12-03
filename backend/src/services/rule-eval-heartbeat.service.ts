import { redisConnection } from '../queues/redis.js';
import { HEARTBEAT_TTL_SECONDS } from '../utils/schedule-catchup.util.js';
import { logger } from '../utils/logger.js';

/**
 * When each account and marketplace's daily rule evaluation (the stock rules and the AI check)
 * last finished, kept in Redis, so the scheduler can run one that was missed. Best-effort: a
 * Redis failure never fails a job and never blocks the scheduler.
 */
const key = (userId: string, marketplaceId: string): string => `rule-eval:last:${userId}:${marketplaceId}`;

const claimKey = (userId: string, marketplaceId: string, slotDay: string): string => `rule-eval:claim:${userId}:${marketplaceId}:${slotDay}`;

export const ruleEvalHeartbeat = {
  /**
   * Take the day's daily run of this account and marketplace. False = another run (the scheduled one
   * or a catch-up) already took it, so this one must not evaluate the rules a second time. A Redis
   * failure answers true: running twice is better than not running.
   */
  async claim(userId: string, marketplaceId: string, slotDay: string): Promise<boolean> {
    try {
      return (await redisConnection.set(claimKey(userId, marketplaceId, slotDay), String(Date.now()), 'EX', 30 * 60 * 60, 'NX')) === 'OK';
    } catch (err) {
      logger.warn(`rule-eval claim: could not take the day for userId=${userId}: ${err instanceof Error ? err.message : String(err)}`);
      return true;
    }
  },

  /** A run that failed gives its day back, so its retry can take it. */
  async release(userId: string, marketplaceId: string, slotDay: string): Promise<void> {
    await redisConnection.del(claimKey(userId, marketplaceId, slotDay)).catch(() => undefined);
  },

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
