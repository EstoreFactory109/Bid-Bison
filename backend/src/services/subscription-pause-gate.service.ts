/**
 * Stops background work that CHANGES a seller's Amazon Ads account while they
 * have paused their subscription (rules, keyword harvesting, autopilot, campaign
 * execution; day-parting runs in a neutral, bid-restoring mode instead).
 *
 * Report syncing is deliberately NOT gated here — a paused seller can still look
 * at their dashboard, so their data keeps arriving. That is dataFetchGate's job.
 */
import { db } from '../config/db.js';
import { users } from '../db/schema.js';
import { eq } from 'drizzle-orm';
import { parseUserId } from '../lib/user-id.js';
import { logger } from '../utils/logger.js';
import { isPausedNow } from '../utils/subscription-pause.util.js';

export const subscriptionPauseGate = {
  /** Fails OPEN on a lookup error, like dataFetchGate: a DB blip must not stall a paying customer. */
  async isPaused(userId: string | number): Promise<boolean> {
    const id = parseUserId(userId);
    if (id === null) return false;
    try {
      const rows = await db
        .select({ paused_until: users.subscription_paused_until, data_only: users.data_only })
        .from(users)
        .where(eq(users.id, id))
        .limit(1);
      // A data-only account (eStore Factory's central fetch) is fetched only: nothing ever changes its Amazon account.
      if (Number(rows[0]?.data_only ?? 0) === 1) return true;
      return isPausedNow(rows[0]?.paused_until, Math.floor(Date.now() / 1000));
    } catch (err) {
      logger.warn(`subscriptionPauseGate: lookup failed userId=${userId}, treating as not paused: ${String(err)}`);
      return false;
    }
  },

  /** Worker guard: true when an Amazon-changing job should be skipped. */
  async shouldSkip(userId: string | number, jobLabel: string): Promise<boolean> {
    if (!(await this.isPaused(userId))) return false;
    logger.debug(`${jobLabel}: skipped userId=${userId}, subscription paused`);
    return true;
  },
};
