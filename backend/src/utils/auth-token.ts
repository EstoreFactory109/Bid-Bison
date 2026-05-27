import jwt from 'jsonwebtoken';
import { jwtConfig } from '../config/jwt.config.js';

/** Generates a signed JWT for the given user. Shared across auth and user-management modules. */
export function generateUserToken(user: { id: string | number; email: string }): string {
  return jwt.sign(
    { id: String(user.id), email: user.email },
    jwtConfig.secret,
    {
      issuer:    jwtConfig.issuer,
      audience:  jwtConfig.audience,
      jwtid:     jwtConfig.jwtId,
      expiresIn: jwtConfig.expiresIn,
    }
  );
}
