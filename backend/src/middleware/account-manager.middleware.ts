import type { Request, Response, NextFunction } from 'express';
import { accountManagerService } from '../services/account-manager.service.js';

/**
 * Account manager portal routes: the caller's own session (not an impersonation token)
 * must belong to an active account manager. Runs after authMiddleware.
 */
export async function accountManagerMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  const userId = Number(req.user?.id);
  if (!userId || req.impersonated) {
    res.status(403).json({ message: 'Forbidden: account manager access required' });
    return;
  }
  try {
    if (!(await accountManagerService.isActiveManager(userId))) {
      // 401, not 403: a disabled or removed manager is signed out by the client.
      res.status(401).json({ code: 'ACCOUNT_DISABLED', message: 'Your account manager access has been turned off.' });
      return;
    }
    next();
  } catch {
    res.status(500).json({ message: 'Authorization check failed' });
  }
}

/**
 * Account settings (profile, password, Amazon connections, billing) belong to the seller.
 * An account manager working inside the account may not change them. Runs after authMiddleware.
 */
export function blockAccountManagerMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.impersonatorRole === 'account_manager') {
    res.status(403).json({
      code:    'NOT_ALLOWED_FOR_ACCOUNT_MANAGER',
      message: 'Account settings can only be changed by the account owner.',
    });
    return;
  }
  next();
}
