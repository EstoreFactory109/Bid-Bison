import jwt from 'jsonwebtoken';
import { jwtConfig } from '../config/jwt.config.js';
import { esfAuth, EsfAuthError } from '../lib/esf-auth.js';
import { esfAccountRepository } from '../repositories/esf-account.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { agencyAccessService } from './agency-access.service.js';
import { toPublic } from './auth.service.js';
import { logger } from '../utils/logger.js';
import type { AuthResponse } from '../models/user.model.js';
import { USER_TYPE } from '../constants/user-types.js';

/**
 * The common login (eStore Factory). The person signs in once on eStore Factory, which sets the cookie `esf_at` (an RS256 JWT,
 * audience `estorefactory-apps`) on the shared parent domain, so it reaches this API too. The client calls
 * POST /api/v1/esf/session with credentials; we check the cookie against eStore Factory's JWKS, find the account eStore Factory
 * provisioned (`users.sf_user_id`) and answer with the usual login payload. The Bid Bison token we hand out lives only as long as
 * the eStore Factory one (15 minutes) and carries `esf: true`: it cannot be stretched with /user-token, so a sign-out on eStore
 * Factory ends the Bid Bison session within 15 minutes. The client exchanges again when it expires.
 */
export const ESF_ACCESS_COOKIE = 'esf_at';
export const ESF_SESSION_TTL_SEC = 15 * 60;

export class EsfSessionError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = 'EsfSessionError';
  }
}

/** The value of one cookie from a raw Cookie header (Bid Bison has no cookie parser: auth is a Bearer header everywhere else). */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 0) continue;
    if (part.slice(0, at).trim() !== name) continue;
    const raw = part.slice(at + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return undefined;
}

function sessionToken(user: { id: number; email: string }, expSec: number): string {
  // Never longer than the eStore Factory token it came from.
  const ttl = Math.max(30, Math.min(ESF_SESSION_TTL_SEC, expSec - Math.floor(Date.now() / 1000)));
  return jwt.sign(
    { id: String(user.id), email: user.email, esf: true },
    jwtConfig.secret,
    { issuer: jwtConfig.issuer, audience: jwtConfig.audience, jwtid: jwtConfig.jwtId, expiresIn: ttl },
  );
}

/**
 * eStore Factory's admin (SellerQI super admin: the token's `role` is `admin`) is Bid Bison's super admin with the same email,
 * so one eStore Factory login opens the Bid Bison admin too. `ESF_ADMIN_USER_ID` pins one Bid Bison admin instead, for when
 * the emails differ. Only an existing, not deleted super admin (user_type 1) is ever used; nothing is created.
 */
async function adminAccountFor(claims: Record<string, unknown>) {
  if (claims.role !== 'admin') return undefined;
  const pinned = Number(process.env['ESF_ADMIN_USER_ID'] ?? '');
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  const user = Number.isInteger(pinned) && pinned > 0
    ? await userRepository.findById(pinned)
    : email ? await userRepository.findByEmail(email) : undefined;
  if (!user || user.deleted_at || Number(user.user_type) !== USER_TYPE.ROLE_SUPER_ADMIN) {
    throw new EsfSessionError(403, 'ESF_ADMIN_NOT_LINKED',
      'No Bid Bison admin account uses your eStore Factory email. Ask for one to be set up, or sign in with your Bid Bison admin password.');
  }
  return user;
}

export const esfSessionService = {
  async exchange(cookieHeader: string | undefined): Promise<AuthResponse> {
    const auth = esfAuth();
    if (!auth) throw new EsfSessionError(503, 'ESF_NOT_CONFIGURED', 'Sign-in through eStore Factory is not set up.');
    const token = readCookie(cookieHeader, ESF_ACCESS_COOKIE);
    if (!token) throw new EsfSessionError(401, 'ESF_NO_SESSION', 'Not signed in to eStore Factory.');

    let claims;
    try {
      claims = await auth.verifyUserToken(token);
    } catch (err) {
      if (err instanceof EsfAuthError && err.code === 'JWKS') {
        throw new EsfSessionError(503, 'ESF_UNAVAILABLE', 'eStore Factory could not be reached. Please try again.');
      }
      throw new EsfSessionError(401, 'ESF_NO_SESSION', 'Your eStore Factory session has ended.');
    }

    // The admin is never a provisioned seller account: it opens the Bid Bison super admin.
    const admin = await adminAccountFor(claims);
    let user = admin;
    if (!user) {
      const row = await esfAccountRepository.findBySfUserId(claims.sub);
      // A data-only account is fetched for eStore Factory only: the person has not picked Bid Bison.
      if (!row || Number(row.data_only) === 1) throw new EsfSessionError(404, 'ESF_NOT_PROVISIONED', 'Your Bid Bison account is still being set up.');
      user = await userRepository.findById(row.id);
      if (!user || user.deleted_at) throw new EsfSessionError(404, 'ESF_NOT_PROVISIONED', 'Your Bid Bison account is still being set up.');
    }
    if (admin) logger.info(`esf session: eStore Factory admin signed in as Bid Bison admin userId=${admin.id}`);

    userRepository.stampLastActive(user.id).catch((err: unknown) => {
      logger.warn(`esf session: failed to stamp last_active_at for userId=${user.id}: ${String(err)}`);
    });
    const [agencyState, autopilotEnabled] = await Promise.all([
      agencyAccessService.resolveAccessStateForUser(user),
      appSettingsRepository.getAutopilotEnabled().catch(() => false),
    ]);
    return {
      auth_token: sessionToken(user, claims.exp),
      user_data: { ...toPublic(user), login_source: 'esf', agency_state: agencyState, autopilot_enabled: autopilotEnabled },
    };
  },
};
