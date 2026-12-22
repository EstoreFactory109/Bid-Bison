import type { Request, Response, NextFunction } from 'express';
import { userManagementRepository } from '../repositories/user-management.repository.js';
import { agencyAccessService } from '../services/agency-access.service.js';
import { isSubscriptionActive } from '../services/subscription.service.js';
import { INTERNAL_USER_TYPES, isAgencyUserType } from '../constants/user-types.js';
import { isViewRequest } from '../utils/view-request.util.js';
import { logger } from '../utils/logger.js';

type AccessUser = NonNullable<Request['accessUser']>;

/**
 * The one card rule: null when this user may make changes, else their stripe_status (a card is needed).
 * A card is needed by a seller or organization of their own (not staff, not an agency, not an agency's
 * client) whose plan is not live; for an agency and its clients stripe_status is an admin switch, ruled
 * on by agencyStatusMiddleware. Takes the user row or an id; fails open (null) on a lookup error. Used by
 * the middleware below (which also guards B Mate for sellers) and the Autopilot set-up route.
 */
export async function cardNeededFor(
  userOrId: AccessUser | string | number,
  agencyState?: Request['agencyAccessState'],
): Promise<string | null> {
  try {
    const user = typeof userOrId === 'object' ? userOrId : await userManagementRepository.findById(userOrId);
    if (!user) return null;
    if (INTERNAL_USER_TYPES.includes(Number(user.user_type)) || isAgencyUserType(user.user_type)) return null;
    const state = agencyState !== undefined ? agencyState : await agencyAccessService.resolveAccessStateForUser(user);
    if (state !== null || isSubscriptionActive(user.stripe_status)) return null;
    return String(user.stripe_status ?? '').toLowerCase();
  } catch (err) {
    logger.warn(`subscription-gate: lookup failed, allowing: ${String(err)}`);
    return null;
  }
}

/**
 * subscriptionStatusMiddleware — must run AFTER authMiddleware and
 * agencyStatusMiddleware (which loads `req.accessUser` / `req.agencyAccessState`).
 *
 * Viewing is free for everyone (Dec 2026). A seller whose plan is not live (no card yet, a trial
 * that ended without one, cancelled, past due) may still make every read (`isViewRequest`); a
 * request that would change the account on Amazon, set up or run automation, or confirm a
 * use B Mate answers 403 SUBSCRIPTION_REQUIRED, which the client turns into an "Add a card"
 * dialog over the page. The client also locks those pages (isPageLocked).
 *
 * Bypassed for:
 *   - admin "Switch Account" impersonation tokens (req.impersonated),
 *   - super admins and account managers,
 *   - agencies, and clients of an agency — those are billed externally and
 *     governed by agencyStatusMiddleware instead.
 *
 * Fails OPEN on unexpected errors so a transient DB blip never locks out a
 * paying customer.
 */
export async function subscriptionStatusMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ status: false, message: 'Unauthorized' });
    return;
  }

  if (req.impersonated || isViewRequest(req.method, req.originalUrl)) {
    next();
    return;
  }

  try {
    // agencyStatusMiddleware normally populates these; fall back to a direct
    // read so the guard still works if it is ever mounted on its own.
    const user = req.accessUser ?? (await userManagementRepository.findById(userId));
    if (!user) {
      next();
      return;
    }
    const status = await cardNeededFor(user, req.agencyAccessState);
    if (status === null) {
      next();
      return;
    }
    res.status(403).json({
      status: false,
      code: 'SUBSCRIPTION_REQUIRED',
      // A past-due customer is a paying customer with a declined card, not someone who never subscribed.
      message: status === 'past_due'
        ? 'We could not process your last payment. Update your payment method to make changes. Viewing your data stays free.'
        : 'Add a card to make changes to your ads or run automation. Viewing your data stays free.',
      data: { stripe_status: user.stripe_status ?? null },
    });
  } catch {
    // Fail open — never lock out a valid session on a transient error.
    next();
  }
}

