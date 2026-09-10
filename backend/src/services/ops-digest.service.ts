/**
 * ops-digest.service.ts
 *
 * The end-of-day team roll-up: one email listing every recent signup that has
 * not connected Amazon and every one that has no card on file.
 *
 * WHY A DIGEST AND NOT A DRIP
 * Both states are *standing* conditions — an account that never connected is
 * still not connected tomorrow. Emailing per account per day floods the inbox
 * and the list stops being read, which is the failure mode this replaces. The
 * one-shot triggers (new signup, no card after 48h, cancellation) stay separate
 * because those are events, not states, and each is worth interrupting for.
 *
 * SCOPE
 *  • Signups from the last OPS_DIGEST_LOOKBACK_DAYS days (default 30). Older
 *    dead leads would grow the list without bound and nobody calls them.
 *  • Admins excluded (never customers) and agency-managed clients excluded:
 *    their agency connects Amazon for them and pays on their behalf, so neither
 *    column means anything for that row.
 */

import { userRepository } from '../repositories/user.repository.js';
import { getTenantConnectionState } from '../lib/tenant-connection.js';
import { stripeClient } from '../lib/stripe.client.js';
import { sendOpsDailyDigest, type OpsDigestAccount } from './mail.service.js';
import { USER_TYPE } from '../constants/user-types.js';
import { logger } from '../utils/logger.js';

const DAY_SECONDS = 86_400;

function intEnv(key: string, fallback: number): number {
  const n = Number(process.env[key]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function accountTypeLabel(userType: number | null | undefined): string {
  switch (userType) {
    case USER_TYPE.ROLE_USER:         return 'Agency';
    case USER_TYPE.ROLE_SELLER:       return 'Seller';
    case USER_TYPE.ROLE_ORGANIZATION: return 'Organization';
    default:                          return `Type ${userType ?? '?'}`;
  }
}

function phoneOf(countryCode: string | null, contactNo: string | null): string {
  const joined = [countryCode, contactNo]
    .filter((p) => p != null && String(p).trim() !== '')
    .join(' ')
    .trim();
  return joined || 'Not provided';
}

function daysSince(unixSeconds: number | null): number | null {
  if (unixSeconds == null || unixSeconds <= 0) return null;
  return Math.max(0, Math.floor((Date.now() / 1000 - unixSeconds) / DAY_SECONDS));
}

export const opsDigestService = {
  /** Build and send today's digest. Safe to run more than once (it only reads). */
  async run(): Promise<void> {
    const lookbackDays = intEnv('OPS_DIGEST_LOOKBACK_DAYS', 30);
    const maxRows      = intEnv('OPS_DIGEST_MAX_ROWS', 75);
    const cutoff       = Math.floor(Date.now() / 1000) - lookbackDays * DAY_SECONDS;

    const candidates = await userRepository.findOpsDigestCandidates(cutoff).catch((err: unknown) => {
      logger.error(`ops-digest: candidate query failed: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    });

    if (!candidates.length) {
      logger.info(`ops-digest: no signups in the last ${lookbackDays} days — nothing to review`);
    }

    const noAmazon: OpsDigestAccount[] = [];
    const noCard:   OpsDigestAccount[] = [];

    // Sequential on purpose: one tenant-DB connection and one Stripe call at a
    // time. The candidate set is a lookback window, not the whole user base.
    for (const u of candidates) {
      const connection = await getTenantConnectionState(u.db_name);
      // null = the tenant DB could not be read. Reported as Unknown rather than
      // as "not connected" — a false negative here costs a wasted sales call.
      const amazonConnected = connection === null ? null : connection.both;

      // hasDefaultPaymentMethod swallows Stripe errors and returns false, so a
      // Stripe outage reads as "no card" for everyone. The billing status shown
      // alongside is what tells a human that is what happened.
      const cardOnFile = u.stripe_id ? await stripeClient.hasDefaultPaymentMethod(u.stripe_id) : false;

      const account: OpsDigestAccount = {
        userId:          u.id,
        name:            u.name || 'Unknown',
        email:           u.email,
        phone:           phoneOf(u.country_code, u.contact_no),
        accountType:     accountTypeLabel(u.user_type),
        joinedAt:        u.created_at ?? null,
        daysSinceSignup: daysSince(u.created_at ?? null),
        stripeStatus:    u.stripe_status ?? null,
        amazonConnected,
        cardOnFile,
      };

      if (amazonConnected !== true) noAmazon.push(account);
      if (cardOnFile !== true)      noCard.push(account);
    }

    // Newest signups first — those are the ones still worth a call.
    const byNewest = (a: OpsDigestAccount, b: OpsDigestAccount): number =>
      (b.joinedAt ?? 0) - (a.joinedAt ?? 0);
    noAmazon.sort(byNewest);
    noCard.sort(byNewest);

    const omittedNoAmazon = Math.max(0, noAmazon.length - maxRows);
    const omittedNoCard   = Math.max(0, noCard.length - maxRows);

    await sendOpsDailyDigest({
      lookbackDays,
      reviewed: candidates.length,
      noAmazon: noAmazon.slice(0, maxRows),
      noCard:   noCard.slice(0, maxRows),
      omittedNoAmazon,
      omittedNoCard,
    });

    logger.info(
      `ops-digest: sent — reviewed=${candidates.length} noAmazon=${noAmazon.length} noCard=${noCard.length}`,
    );
  },
};
