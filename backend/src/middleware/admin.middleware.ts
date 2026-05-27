import type { Request, Response, NextFunction } from 'express';
import { userRepository } from '../repositories/user.repository.js';
import { USER_TYPE } from '../constants/user-types.js';

/**
 * adminMiddleware — must run AFTER authMiddleware (which sets req.user).
 *
 * Loads the caller's full user record and rejects the request with 403
 * if user_type !== ROLE_SUPER_ADMIN (1).
 *
 * Usage:
 *   router.use(authMiddleware);
 *   router.use(adminMiddleware);   // applied to the whole router
 *
 *   — or per-route —
 *   router.get('/sensitive', authMiddleware, adminMiddleware, handler);
 */
export async function adminMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const userId = req.user?.id;
  if (!userId) {
    // authMiddleware should have already rejected, but guard defensively
    res.status(401).json({ message: 'Unauthorized' });
    return;
  }

  try {
    const user = await userRepository.findById(userId);
    if (!user || user.user_type !== USER_TYPE.ROLE_SUPER_ADMIN) {
      res.status(403).json({ message: 'Forbidden: admin access required' });
      return;
    }
    next();
  } catch {
    res.status(500).json({ message: 'Authorization check failed' });
  }
}
