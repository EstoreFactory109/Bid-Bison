/**
 * data-fetch-gate.service.ts
 *
 * Decides whether a user's background Amazon work — report seeding, the
 * ts_pipeline report fetch, and every per-user BullMQ job (syncs, rules,
 * dayparting, harvesting, recommendations, token refresh, weekly email) — may
 * run.
 *
 * The rule: a seller with no card gets NO_CARD_FETCH_DAYS of normal fetching
 * from signup, then everything stops. It restarts the moment a card-backed
 * subscription goes live, and the missed days are back-filled — capped at
 * RESUME_BACKFILL_DAYS, the history every Amazon report type can still serve.
 *
 * This is independent of the UI lock (subscriptionStatusMiddleware): with the
 * collect-card toggle ON, a no-card seller cannot open the dashboard at all, but
 * their data keeps arriving for the first 30 days so the weekly email has
 * something real to show them.
 *
 * Never gated:
 *   - admins and agencies (for an agency, stripe_status is an admin switch),
 *   - agency-managed clients — their agency pays, so they have no card of their
 *     own to add (users.parent, or any agency_seller_mapping row).
 *
 * The 90-day no-card trial needs no special case: while it runs the status is
 * 'trialing' (live), and when it ends Stripe pauses the subscription, the
 * webhook writes 'paused', and that seller is cut off like any other.
 *
 * The same predicate is written in SQL in ts_pipeline/src/db/queries.ts
 * (FETCH_ALLOWED_SQL), which cannot import from here. Keep the two in sync.
 */

import { userRepository } from '../repositories/user.repository.js';
import { USER_TYPE } from '../constants/user-types.js';
import { logger } from '../utils/logger.js';
import { LIVE_SUBSCRIPTION_STATUSES } from '../constants/subscription-status.js';

/** Days of normal background fetching a seller gets from signup without a card. */
export const NO_CARD_FETCH_DAYS = 30;

/**
 * Widest gap back-filled when fetching resumes. Amazon's Sponsored Brands
 * reports only go back 60 days (SP ~95, SD ~65), so 60 is the one window every
 * report type can serve — a wider one would seed dates that can only fail.
 */
export const RESUME_BACKFILL_DAYS = 60;

/**
 * Statuses that mean a subscription is live. Same set as
 * ACTIVE_SUBSCRIPTION_STATUSES in subscription.service.ts — copied, not imported:
 * subscription.service → event-seeder.service → here would be an import cycle.
 * With the collect-card toggle ON, Checkout only starts a trial once a card is
 * captured, so 'trialing' implies a card; with it OFF, 'trialing' is the 90-day
 * no-card trial, which keeps fetching until Stripe pauses it.
 */
const LIVE_STATUSES = LIVE_SUBSCRIPTION_STATUSES;

/**
 * A subscription that has ended (cancelled — at period end, or at once for a
 * trial). Gets no new-account grace: once a seller has cancelled, BidBison stops
 * working on the account straight away, as the cancellation email tells them.
 * ('canceling' is still live: the paid period has not ended yet.)
 */
const ENDED_STATUSES = new Set(['canceled', 'inactive']);

export interface FetchGateRow {
  user_type: number;
  parent: number | null;
  stripe_status: string | null;
  created_at: number | null;
  agency_managed: number | boolean | null;
  /** eStore Factory's central fetch (users.data_only): always fetched, never billed here. */
  data_only?: number | null;
  /** 'esf' = eStore Factory bills this account; with deleted_at it decides the central-fetch rule below. */
  billing_owner?: string | null;
  deleted_at?: number | null;
  /** Set when the account is linked to eStore Factory (its SellerQI user id). */
  sf_user_id?: string | null;
  /** Set while eStore Factory serves this account (SellerQI reads its Ads from Bid Bison): users.esf_served_at. */
  esf_served_at?: number | null;
  /** Set while the admin-granted ESF Pro plan is on (users.managed_plan_at): a live plan whatever stripe_status says. */
  managed_plan_at?: number | null;
}

/**
 * Report downloads only (event seeding and the ts_pipeline report crons, FETCH_ALLOWED_SQL): an account eStore Factory SERVES
 * (users.esf_served_at, set by POST /internal/v1/accounts/served) is fetched whatever its Bid Bison plan says, until it is
 * deleted or closed, because SellerQI reads its Ads from Bid Bison (central fetch). Found in the Step 4 check (Dec 2026):
 * account 192, a moved customer whose Bid Bison plan was cancelled, stopped being fetched on 16 Dec.
 * Being linked alone (sf_user_id) is not enough: 262 linked accounts nobody uses (unpaid, no data in SellerQI) would have
 * started a 60-day re-download each (one-time cleanup of existing accounts, Dec 2026).
 * Workers that change things on Amazon (rules, Autopilot, day-parting, harvesting) keep isFetchAllowedRow: a cancelled
 * Bid Bison plan never starts acting on the account again.
 */
export function isReportFetchAllowedRow(row: FetchGateRow, _nowSec = Math.floor(Date.now() / 1000)): boolean {
  // Viewing is free for everyone (Dec 2026): every account's data is fetched and synced, card or
  // not, until it is deleted. Only the work that changes things on Amazon needs a live plan
  // (isFetchAllowedRow). FETCH_ALLOWED_SQL in ts_pipeline matches.
  return !Number(row.deleted_at ?? 0);
}

/** Pure rule — the unit-testable core of everything below. */
export function isFetchAllowedRow(row: FetchGateRow, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (Number(row.data_only ?? 0) === 1) return true;
  // The ESF Pro plan is the customer's live plan (paid to eStore Factory outside Stripe). A stripe_status that reads
  // 'canceled' on such an account is a stale Stripe leftover, never a reason to stop fetching (That Mouse, 16 Dec 2026:
  // fetching stopped with the plan still on). FETCH_ALLOWED_SQL matches.
  if (Number(row.managed_plan_at ?? 0) > 0 && !Number(row.deleted_at ?? 0)) return true;
  // Central fetch: eStore Factory's dashboard (free, every customer) reads this account's Ads from Bid Bison, so an account
  // eStore Factory bills is fetched whatever its Bid Bison plan says, until it is deleted. FETCH_ALLOWED_SQL matches.
  if (row.billing_owner === 'esf' && !Number(row.deleted_at ?? 0)) return true;
  if (row.user_type !== USER_TYPE.ROLE_SELLER && row.user_type !== USER_TYPE.ROLE_ORGANIZATION) return true;
  if (Number(row.parent ?? 0) !== 0 || Boolean(Number(row.agency_managed ?? 0))) return true;
  const status = String(row.stripe_status ?? '').toLowerCase();
  if (LIVE_STATUSES.has(status)) return true;
  if (ENDED_STATUSES.has(status)) return false;
  const createdAt = Number(row.created_at ?? 0);
  return createdAt > 0 && nowSec - createdAt < NO_CARD_FETCH_DAYS * 86_400;
}

export const dataFetchGate = {
  /**
   * Whether background work may run for this user right now. Fails OPEN on a DB
   * error or an unknown id: a transient blip must never stop a paying
   * customer's data, and the job itself will fail on its own if the user is gone.
   */
  async isAllowed(userId: string | number): Promise<boolean> {
    try {
      const row = await userRepository.findFetchGateRow(userId);
      return row ? isFetchAllowedRow(row) : true;
    } catch (err) {
      logger.warn(`dataFetchGate: lookup failed userId=${userId}, allowing: ${String(err)}`);
      return true;
    }
  },

  /** Whether Amazon reports may be seeded / downloaded for this user (isReportFetchAllowedRow). Fails open like isAllowed. */
  async isReportFetchAllowed(userId: string | number): Promise<boolean> {
    try {
      const row = await userRepository.findFetchGateRow(userId);
      return row ? isReportFetchAllowedRow(row) : true;
    } catch (err) {
      logger.warn(`dataFetchGate: lookup failed userId=${userId}, allowing: ${String(err)}`);
      return true;
    }
  },

  /**
   * Worker guard: true when the job should be skipped. Debug level: hourly jobs
   * would otherwise log every paused account every hour — the pause and resume
   * transitions themselves are logged at info by reconcileFetchState.
   */
  async shouldSkip(userId: string | number, jobLabel: string): Promise<boolean> {
    if (await this.isAllowed(userId)) return false;
    logger.debug(`${jobLabel}: skipped userId=${userId}, no card, data fetching paused`);
    return true;
  },
};
