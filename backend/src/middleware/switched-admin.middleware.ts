import type { Request, Response, NextFunction } from 'express';
import { userRepository } from '../repositories/user.repository.js';
import { USER_TYPE } from '../constants/user-types.js';

const REFUSAL = 'B Mate is for the Bid Bison team only.';

/**
 * Lets a request through only when Bid Bison staff are inside a seller's account: an
 * ADMIN through "Login as user", or an ACCOUNT MANAGER in an account assigned to them.
 * Both arrive as an impersonation token whose `imp` claim is the staff member's id. A
 * seller logging in normally never passes, whatever they put in the request.
 *
 * Runs after authMiddleware, which has already confirmed that an account manager's
 * token is for an account still assigned to them.
 */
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
