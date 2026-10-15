import type { Request, Response, NextFunction } from 'express';
import { userRepository } from '../repositories/user.repository.js';

/**
 * Lets a request through only when an ADMIN is inside a seller's account through
 * "Login as user" (an impersonation token whose `imp` claim is a real admin). A seller
 * logging in normally never passes, whatever they put in the request.
 *
 * Runs after authMiddleware.
 */
export async function switchedAdminMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!req.impersonated || !req.impersonatorId) {
    res.status(403).json({ success: false, message: 'B Mate is for Bid Bison admins only.' });
    return;
  }
  try {
    const admin = await userRepository.findById(req.impersonatorId);
    if (Number((admin as { user_type?: unknown } | null)?.user_type) !== 1) {
      res.status(403).json({ success: false, message: 'B Mate is for Bid Bison admins only.' });
      return;
    }
    next();
  } catch {
    res.status(403).json({ success: false, message: 'B Mate is for Bid Bison admins only.' });
  }
}
