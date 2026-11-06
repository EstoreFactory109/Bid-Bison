import type { Request, Response, NextFunction } from 'express';
import { agencyAccessService } from '../services/agency-access.service.js';
import { userManagementRepository } from '../repositories/user-management.repository.js';
import type { AccessState } from '../services/agency-access.service.js';
import type { User } from '../models/user.model.js';

declare global {
  namespace Express {
    interface Request {
      /** Main-DB user row, loaded once by agencyStatusMiddleware. */
      accessUser?: User;
      /** Agency activation state; null when the account is not agency-governed. */
      agencyAccessState?: AccessState;
    }
  }
}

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

  // Already ruled on for this request. dataGuard is mounted once per router on `/api/v1`, so a
  // request for a late router (day-parting, reports, targeting) passes it up to 13 times; the
  // user row and state below are set only when it passed, so later passes need no lookup.
  if (req.accessUser && req.agencyAccessState !== undefined) {
    next();
    return;
  }

  try {
    const user = await userManagementRepository.findById(userId);
    if (!user) {
      // Fail open — the token verified, so this is a lookup anomaly, not a
      // suspended account.
      next();
      return;
    }

    const state = await agencyAccessService.resolveAccessStateForUser(user);

    // Hand both to subscriptionStatusMiddleware, which runs next in the chain,
    // so it doesn't have to re-query the same rows.
    req.accessUser = user;
    req.agencyAccessState = state;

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
