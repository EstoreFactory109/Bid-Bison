import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { jwtConfig } from '../config/jwt.config.js';
import type { ImpersonatorRole } from '../utils/auth-token.js';
import { accountManagerService } from '../services/account-manager.service.js';

declare global {
  namespace Express {
    interface Request {
      user?: { id: string; email: string };
      /** True when the bearer token is an impersonation token (admin "Switch Account" or an account manager). */
      impersonated?: boolean;
      /** The admin's / account manager's user id on an impersonation token (its `imp` claim). */
      impersonatorId?: string;
      /** Who is looking in. Tokens minted before account managers existed carry no role: those are admins. */
      impersonatorRole?: ImpersonatorRole;
      /** Set once the account manager access check passed for this request (authMiddleware runs many times). */
      accountManagerAccessChecked?: boolean;
      /** The token came from the eStore Factory common login (POST /esf/session): renewed only by exchanging again. */
      esfSession?: boolean;
    }
  }
}

export async function authMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers['authorization'];

  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ message: 'Missing or invalid authorization header' });
    return;
  }

  const token = header.slice(7);

  let decoded: { id: unknown; email: string; imp?: unknown; imp_role?: unknown; esf?: unknown };
  try {
    decoded = jwt.verify(token, jwtConfig.secret, {
      issuer:   jwtConfig.issuer,
      audience: jwtConfig.audience,
    }) as typeof decoded;
  } catch {
    res.status(401).json({ message: 'Invalid or expired token' });
    return;
  }

  const idRaw = decoded.id;
  req.user = {
    id:   idRaw === undefined || idRaw === null ? '' : String(idRaw),
    email: decoded.email,
  };
  req.impersonated = decoded.imp !== undefined && decoded.imp !== null;
  req.esfSession = decoded.esf === true;
  if (req.impersonated) {
    req.impersonatorId = String(decoded.imp);
    req.impersonatorRole = decoded.imp_role === 'account_manager' ? 'account_manager' : 'admin';
  }

  // An account manager's token for a seller lives for 7 days, but the admin can take the
  // account away (or disable the manager) at any time: check it is still allowed.
  if (req.impersonatorRole === 'account_manager' && !req.accountManagerAccessChecked) {
    const allowed = await accountManagerService.canAccess(Number(req.impersonatorId), Number(req.user.id));
    if (!allowed) {
      res.status(401).json({
        code:    'ACCOUNT_ACCESS_REMOVED',
        message: 'You no longer have access to this account.',
      });
      return;
    }
    req.accountManagerAccessChecked = true;
  }

  next();
}
