import type { Request, Response, NextFunction } from 'express';
import { userRepository } from '../repositories/user.repository.js';
import { USER_TYPE } from '../constants/user-types.js';
import { agencyStatusMiddleware } from './agency-status.middleware.js';
import { subscriptionStatusMiddleware } from './subscription-status.middleware.js';

const REFUSAL = 'B Mate is for the Bid Bison team only.';
const SELLER_REFUSAL = 'B Mate is for seller accounts.';

/**
 * Lets a request through only when Bid Bison staff are inside a seller's account: an
 * ADMIN through "Login as user", or an ACCOUNT MANAGER in an account assigned to them.
 * Both arrive as an impersonation token whose `imp` claim is the staff member's id. A
 * seller logging in normally never passes, whatever they put in the request.
 *
 * Runs after authMiddleware, which has already confirmed that an account manager's
 * token is for an account still assigned to them.
 */
/**
 * B Mate's gate: staff inside an account (switchedAdminMiddleware, as before) or the seller /
 * organization signed in to their own account (since 1 Dec 2026). A seller goes through the
 * same agency and subscription gates as every data page, so a locked account cannot use it.
 */
export async function bmateAccessMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (req.impersonated) return switchedAdminMiddleware(req, res, next);
  try {
    const user = await userRepository.findById(req.user!.id);
    const type = Number((user as { user_type?: unknown } | null)?.user_type);
    if (type !== USER_TYPE.ROLE_SELLER && type !== USER_TYPE.ROLE_ORGANIZATION) {
      res.status(403).json({ success: false, message: SELLER_REFUSAL });
      return;
    }
  } catch {
    res.status(403).json({ success: false, message: SELLER_REFUSAL });
    return;
  }
  // The data pages' own gates, in their order (each answers 403 itself when it refuses).
  await agencyStatusMiddleware(req, res, async () => { await subscriptionStatusMiddleware(req, res, next); });
}

export async function switchedAdminMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!req.impersonated || !req.impersonatorId) {
    res.status(403).json({ success: false, message: REFUSAL });
    return;
  }
  try {
    const staff = await userRepository.findById(req.impersonatorId);
    const type = Number((staff as { user_type?: unknown } | null)?.user_type);
    const allowed = req.impersonatorRole === 'account_manager'
      ? type === USER_TYPE.ROLE_ACCOUNT_MANAGER && req.accountManagerAccessChecked === true
      : type === USER_TYPE.ROLE_SUPER_ADMIN;
    if (!allowed) {
      res.status(403).json({ success: false, message: REFUSAL });
      return;
    }
    next();
  } catch {
    res.status(403).json({ success: false, message: REFUSAL });
  }
}
