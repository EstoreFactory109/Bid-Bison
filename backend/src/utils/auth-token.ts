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
export function generateUserToken(
  user: { id: string | number; email: string },
  opts?: { impersonatedBy?: string | number },
): string {
  const payload: Record<string, unknown> = { id: String(user.id), email: user.email };
  if (opts?.impersonatedBy !== undefined && opts.impersonatedBy !== null) {
    payload['imp'] = String(opts.impersonatedBy);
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
