import type { Request, Response, NextFunction } from 'express';
import { userManagementRepository } from '../repositories/user-management.repository.js';
import { agencyAccessService } from '../services/agency-access.service.js';
import { isSubscriptionActive } from '../services/subscription.service.js';
import { INTERNAL_USER_TYPES, isAgencyUserType } from '../constants/user-types.js';

/**
 * subscriptionStatusMiddleware — must run AFTER authMiddleware and
 * agencyStatusMiddleware (which loads `req.accessUser` / `req.agencyAccessState`).
 *
 * Hard-blocks a seller whose subscription is not live — most commonly a free
 * trial that ended without a payment method, which Stripe resolves by pausing
 * the subscription. Responds 403 with a machine-readable `code` the client uses
 * to render the lockout screen.
 *
 * Bypassed for:
 *   - admin "Switch Account" impersonation tokens (req.impersonated),
 *   - super admins,
 *   - agencies, and clients of an agency — those are billed externally and
 *     governed by agencyStatusMiddleware instead. This matters because
 *     `users.stripe_status` does double duty: for an agency it is a manual
 *     admin on/off switch ('active'/'inactive'), not a Stripe subscription
 *     state, so judging them by this gate would be reading the column wrong.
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

  if (req.impersonated) {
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

    // Bid Bison staff (admins, account managers) and agencies have no subscription of their own.
    if (INTERNAL_USER_TYPES.includes(Number(user.user_type)) || isAgencyUserType(user.user_type)) {
      next();
      return;
    }

    const agencyState =
      req.agencyAccessState !== undefined
        ? req.agencyAccessState
        : await agencyAccessService.resolveAccessStateForUser(user);

    // Non-null means an agency manages this client — their access is the
    // agency's to grant, and agencyStatusMiddleware already ruled on it.
    if (agencyState !== null) {
      next();
      return;
    }

    if (!isSubscriptionActive(user.stripe_status)) {
      const status = String(user.stripe_status ?? '').toLowerCase();
      // A past-due customer is a paying customer with a declined card, not
      // someone who never subscribed — telling them their "trial ended" sends
      // them to the wrong remedy.
      const message =
        status === 'past_due'
          ? 'We could not process your last payment. Update your payment method to restore access.'
          : status === 'paused'
          ? 'Your free trial has ended. Add a payment method to restore access.'
          : 'Choose a plan to restore access.';

      res.status(403).json({
        status: false,
        code: 'SUBSCRIPTION_REQUIRED',
        message,
        data: { stripe_status: user.stripe_status ?? null },
      });
      return;
    }

    next();
  } catch {
    // Fail open — never lock out a valid session on a transient error.
    next();
  }
}
