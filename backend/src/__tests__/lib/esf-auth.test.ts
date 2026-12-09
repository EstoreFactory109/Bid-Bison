/**
 * eStore Factory service tokens: only an RS256 token from eStore Factory's own keys, for Bid Bison, with the scope
 * the route needs, is accepted.
 */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { describe, it, expect } from 'vitest';
import { createEsfAuth, EsfAuthError } from '../../lib/esf-auth.js';

const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const esf = pair();
const other = pair();
const jwks = { keys: [{ ...esf.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] };
const fetchImpl = (async () => ({ ok: true, status: 200, json: async () => jwks })) as unknown as typeof fetch;
const auth = createEsfAuth({ baseUrl: 'https://esf.test', audience: 'bidbison', fetchImpl });

const sign = (over: Record<string, unknown> = {}, opts: { key?: typeof esf.privateKey; kid?: string; ttl?: number; aud?: string; sub?: string } = {}) =>
  jwt.sign({ token_use: 'service', scope: 'accounts:write', jti: randomUUID(), ...over }, opts.key ?? esf.privateKey, {
    algorithm: 'RS256', keyid: opts.kid ?? 'k1', issuer: 'estorefactory', audience: opts.aud ?? 'bidbison', subject: opts.sub ?? 'estorefactory', expiresIn: opts.ttl ?? 300,
  });

const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e: EsfAuthError) => e.code);

describe('verifyServiceToken', () => {
  it('accepts a token from eStore Factory with the right scope', async () => {
    const claims = await auth.verifyServiceToken(sign(), { scope: 'accounts:write' });
    expect(claims.sub).toBe('estorefactory');
    expect(claims.scopes).toEqual(['accounts:write']);
  });

  it('refuses the wrong scope, audience, signer, subject, kind or lifetime', async () => {
    expect(await code(auth.verifyServiceToken(sign(), { scope: 'billing:write' }))).toBe('SCOPE');
    expect(await code(auth.verifyServiceToken(sign({}, { aud: 'sellerqi' })))).toBe('TOKEN');
    expect(await code(auth.verifyServiceToken(sign({}, { key: other.privateKey })))).toBe('TOKEN');
    expect(await code(auth.verifyServiceToken(sign({}, { kid: 'unknown' })))).toBe('TOKEN');
    expect(await code(auth.verifyServiceToken(sign({}, { sub: 'someone' })))).toBe('TOKEN');
    expect(await code(auth.verifyServiceToken(sign({ token_use: 'user' })))).toBe('TOKEN');
    expect(await code(auth.verifyServiceToken(sign({}, { ttl: 3600 })))).toBe('TOKEN');
    expect(await code(auth.verifyServiceToken(jwt.sign({ token_use: 'service' }, 'shared-secret', { algorithm: 'HS256' })))).toBe('TOKEN');
    expect(await code(auth.verifyServiceToken(''))).toBe('TOKEN');
  });

  it('the middleware answers 401 / 403 and passes a good token on', async () => {
    const run = async (token: string) => {
      let status = 200;
      let passed = false;
      const res = { locals: {} as Record<string, unknown>, status(s: number) { status = s; return this; }, json() { return this; } };
      const req = { get: () => `Bearer ${token}` };
      await auth.requireService('billing:write')(req as never, res as never, () => { passed = true; });
      return { status, passed, locals: res.locals };
    };
    expect((await run('nope')).status).toBe(401);
    expect((await run(sign())).status).toBe(403);
    const ok = await run(sign({ scope: 'billing:write' }));
    expect(ok.passed).toBe(true);
    expect((ok.locals['esfService'] as { sub: string }).sub).toBe('estorefactory');
  });
});
