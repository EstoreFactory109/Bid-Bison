import jwt from 'jsonwebtoken';
import { jwtConfig } from '../config/jwt.config.js';

/**
 * Generates a signed JWT for the given user. Shared across auth and
 * user-management modules.
 *
 * Pass `opts.impersonatedBy` when an admin mints a token to "Switch Account"
 * into another user. The resulting token carries an `imp` claim so the API can
 * tell an impersonation session apart from a genuine login — this lets admins
 * keep full access even when the target agency/account is suspended
 * (agencyStatusMiddleware exempts impersonation tokens).
 */
/**
 * Who minted an impersonation token: the super admin ("Login as user") or an account
 * manager entering one of the seller accounts assigned to them.
 */
export type ImpersonatorRole = 'admin' | 'account_manager';

export function generateUserToken(
  user: { id: string | number; email: string },
  opts?: { impersonatedBy?: string | number; impRole?: ImpersonatorRole },
): string {
  const payload: Record<string, unknown> = { id: String(user.id), email: user.email };
  if (opts?.impersonatedBy !== undefined && opts.impersonatedBy !== null) {
    payload['imp'] = String(opts.impersonatedBy);
    // Who is looking in. Absent on tokens minted before account managers existed,
    // which were all admin tokens, so a missing role reads as 'admin'.
    if (opts.impRole) payload['imp_role'] = opts.impRole;
  }
  return jwt.sign(
    payload,
    jwtConfig.secret,
    {
      issuer:    jwtConfig.issuer,
      audience:  jwtConfig.audience,
      jwtid:     jwtConfig.jwtId,
      expiresIn: jwtConfig.expiresIn,
    }
  );
}
