/**
 * eStore Factory platform auth (TypeScript port of estorefactory-site/server/auth-reference/esf-auth.cjs; keep the two in step;
 * its tokenClient, for calls from Bid Bison to eStore Factory, is not ported yet: nothing here calls eStore Factory).
 *
 * eStore Factory owns sign-up, the Amazon connection, the card and every subscription. It pushes accounts and billing
 * changes to Bid Bison over POST /internal/v1/* with a short-lived RS256 token it signs itself (aud = 'bidbison',
 * sub = 'estorefactory', scope = what the call may do). Bid Bison checks it against eStore Factory's public keys
 * (JWKS, cached). No shared secret: nothing to copy between the two servers except ESF_BASE_URL.
 *
 * Enforced: RS256 only, a known key id, issuer, audience, expiry (+5 s), token_use, a maximum lifetime, and the scope.
 * Errors carry a `code`: CONFIG, TOKEN (bad / expired / forged), SCOPE (valid, not allowed), JWKS (keys unavailable).
 */
import crypto, { type KeyObject } from 'node:crypto';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';

export type EsfAuthErrorCode = 'CONFIG' | 'TOKEN' | 'SCOPE' | 'JWKS' | 'AUTH';

export class EsfAuthError extends Error {
  constructor(public readonly code: EsfAuthErrorCode, message: string) {
    super(message);
    this.name = 'EsfAuthError';
  }
}

export type EsfClaims = JwtPayload & { sub: string; jti: string; iat: number; exp: number; token_use: string; scope?: string };
export type EsfServiceClaims = EsfClaims & { scopes: string[] };

const MAX_SERVICE_LIFETIME_SEC = 15 * 60;
const MAX_USER_LIFETIME_SEC = 60 * 60;
const USER_AUDIENCE = 'estorefactory-apps';
const ESF_SUBJECT = 'estorefactory';

export type EsfAuthOptions = {
  baseUrl?: string;
  audience: string;
  issuer?: string;
  jwksUrl?: string;
  fetchImpl?: typeof fetch;
  jwksCacheMs?: number;
};

export function createEsfAuth(opts: EsfAuthOptions) {
  const { baseUrl, audience, issuer = 'estorefactory', jwksUrl, fetchImpl = globalThis.fetch, jwksCacheMs = 10 * 60 * 1000 } = opts;
  if (!baseUrl && !jwksUrl) throw new EsfAuthError('CONFIG', 'baseUrl (the eStore Factory API URL) is required');
  if (!audience) throw new EsfAuthError('CONFIG', 'audience (this app name) is required');
  const base = String(baseUrl ?? '').replace(/\/+$/, '');
  const keysUrl = jwksUrl || `${base}/.well-known/jwks.json`;

  let keys = new Map<string, KeyObject>();
  let loadedAt = 0;
  let lastForcedLoad = 0;
  let loading: Promise<void> | null = null;

  const loadKeys = (): Promise<void> => {
    loading = loading ?? (async () => {
      try {
        const res = await fetchImpl(keysUrl, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) throw new EsfAuthError('JWKS', `JWKS answered HTTP ${res.status}`);
        const body = (await res.json()) as { keys?: Array<Record<string, unknown>> };
        const next = new Map<string, KeyObject>();
        for (const jwk of body?.keys ?? []) {
          if (jwk['kty'] !== 'RSA' || !jwk['kid'] || (jwk['alg'] && jwk['alg'] !== 'RS256')) continue;
          next.set(String(jwk['kid']), crypto.createPublicKey({ key: jwk as unknown as JsonWebKey, format: 'jwk' }));
        }
        keys = next;
        loadedAt = Date.now();
      } catch (error) {
        throw error instanceof EsfAuthError ? error : new EsfAuthError('JWKS', `Could not load eStore Factory keys: ${(error as Error).message}`);
      } finally {
        loading = null;
      }
    })();
    return loading;
  };

  const keyFor = async (kid: string | undefined): Promise<KeyObject> => {
    if (!kid) throw new EsfAuthError('TOKEN', 'token has no key id');
    if (!loadedAt || Date.now() - loadedAt > jwksCacheMs) await loadKeys();
    if (!keys.has(kid) && Date.now() - lastForcedLoad > 30 * 1000) {
      // An unseen key: eStore Factory may have rotated. Reload, at most every 30 s so junk tokens cannot hammer it.
      lastForcedLoad = Date.now();
      await loadKeys();
    }
    const key = keys.get(kid);
    if (!key) throw new EsfAuthError('TOKEN', 'token signed with an unknown key');
    return key;
  };

  const verify = async (token: unknown, o: { aud: string; tokenUse: string; maxLifetime: number }): Promise<EsfClaims> => {
    if (typeof token !== 'string' || !token || token.length > 4096) throw new EsfAuthError('TOKEN', 'missing or malformed token');
    const decoded = jwt.decode(token, { complete: true });
    if (!decoded || typeof decoded !== 'object' || decoded.header.alg !== 'RS256') throw new EsfAuthError('TOKEN', 'malformed token');
    const key = await keyFor(decoded.header.kid);
    let claims: EsfClaims;
    try {
      claims = jwt.verify(token, key, { algorithms: ['RS256'], issuer, audience: o.aud, clockTolerance: 5 }) as EsfClaims;
    } catch (error) {
      throw new EsfAuthError('TOKEN', (error as Error).message);
    }
    if (claims.token_use !== o.tokenUse) throw new EsfAuthError('TOKEN', 'wrong kind of token');
    if (!claims.sub || !claims.jti || !claims.iat || !claims.exp) throw new EsfAuthError('TOKEN', 'token is missing required claims');
    if (claims.exp - claims.iat > o.maxLifetime) throw new EsfAuthError('TOKEN', 'token lifetime is too long');
    return claims;
  };

  const verifyServiceToken = async (token: unknown, { scope }: { scope?: string } = {}): Promise<EsfServiceClaims> => {
    const claims = await verify(token, { aud: audience, tokenUse: 'service', maxLifetime: MAX_SERVICE_LIFETIME_SEC });
    if (claims.sub !== ESF_SUBJECT) throw new EsfAuthError('TOKEN', 'token was not issued for eStore Factory calls');
    const scopes = String(claims.scope ?? '').split(/\s+/).filter(Boolean);
    if (scope && !scopes.includes(scope)) throw new EsfAuthError('SCOPE', `token does not allow ${scope}`);
    return { ...claims, scopes };
  };

  const verifyUserToken = (token: unknown): Promise<EsfClaims> =>
    verify(token, { aud: USER_AUDIENCE, tokenUse: 'user', maxLifetime: MAX_USER_LIFETIME_SEC });

  // Express middleware: 401 bad token, 403 missing scope, 503 keys unavailable. Never logs the token.
  const requireService = (scope: string) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const header = req.get('authorization');
    const token = header && header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    try {
      res.locals['esfService'] = await verifyServiceToken(token, { scope });
      next();
    } catch (error) {
      const code = (error as EsfAuthError).code;
      const status = code === 'SCOPE' ? 403 : code === 'JWKS' ? 503 : 401;
      res.status(status).json({ error: status === 403 ? 'insufficient_scope' : status === 503 ? 'temporarily_unavailable' : 'invalid_token' });
    }
  };

  return { verifyServiceToken, verifyUserToken, requireService };
}

let shared: ReturnType<typeof createEsfAuth> | null = null;

/** The app-wide instance (aud 'bidbison', keys from ESF_BASE_URL). Null when eStore Factory is not configured. */
export function esfAuth(): ReturnType<typeof createEsfAuth> | null {
  if (shared) return shared;
  const baseUrl = process.env['ESF_BASE_URL'];
  const jwksUrl = process.env['ESF_JWKS_URL'];
  if (!baseUrl && !jwksUrl) return null;
  shared = createEsfAuth({ audience: 'bidbison', ...(baseUrl ? { baseUrl } : {}), ...(jwksUrl ? { jwksUrl } : {}) });
  return shared;
}
