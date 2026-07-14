import type { Request, Response, NextFunction } from 'express';
import { agencyAccessService } from '../services/agency-access.service.js';

/**
 * agencyStatusMiddleware — must run AFTER authMiddleware (which sets req.user).
 *
 * Hard-blocks any request from a suspended agency, or from a client whose
 * managing agency is suspended, with 403 + a machine-readable `code` the client
 * uses to render the "please contact support" screen.
 *
 * Bypassed for:
 *   - admin "Switch Account" impersonation tokens (req.impersonated) — admins
 *     must retain full access even into inactive agencies.
 *
 * Fails OPEN on unexpected errors so a transient DB blip never locks out an
 * otherwise-valid session.
 */
export async function agencyStatusMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ status: false, message: 'Unauthorized' });
    return;
  }

  // Admin impersonation keeps full access.
  if (req.impersonated) {
    next();
    return;
  }

  try {
    const state = await agencyAccessService.resolveAccessStateById(userId);
    if (state === 'inactive') {
      res.status(403).json({
        status: false,
        code: 'AGENCY_INACTIVE',
        message: 'Please contact support to activate your agency account.',
      });
      return;
    }
    next();
  } catch {
    // Fail open — never lock out a valid session on a transient error.
    next();
  }
}
