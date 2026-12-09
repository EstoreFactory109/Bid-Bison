/**
 * The common login exchange: the eStore Factory cookie (esf_at) is checked against eStore Factory's keys, mapped to the
 * account eStore Factory provisioned, and traded for a short Bid Bison token that /user-token will not stretch.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, string>), kid: 'k1', alg: 'RS256', use: 'sig' };
const fetchJwks = vi.fn(async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 }));

vi.mock('../../lib/esf-auth.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/esf-auth.js')>();
  let instance: ReturnType<typeof real.createEsfAuth> | null = null;
  return {
    ...real,
    esfAuth: () => (instance ??= real.createEsfAuth({ baseUrl: 'https://esf.example.com', audience: 'bidbison', fetchImpl: fetchJwks as unknown as typeof fetch })),
  };
});
vi.mock('../../repositories/esf-account.repository.js', () => ({ esfAccountRepository: { findBySfUserId: vi.fn() } }));
vi.mock('../../repositories/user.repository.js', () => ({ userRepository: { findById: vi.fn(), stampLastActive: vi.fn(async () => undefined) } }));
vi.mock('../../repositories/app-settings.repository.js', () => ({ appSettingsRepository: { getAutopilotEnabled: vi.fn(async () => true) } }));
vi.mock('../../services/agency-access.service.js', () => ({ agencyAccessService: { resolveAccessStateForUser: vi.fn(async () => 'active') } }));
vi.mock('../../services/auth.service.js', () => ({ toPublic: ({ password: _p, ...rest }: Record<string, unknown>) => rest }));

const { esfAccountRepository } = await import('../../repositories/esf-account.repository.js');
const { userRepository } = await import('../../repositories/user.repository.js');
const { jwtConfig } = await import('../../config/jwt.config.js');
const { esfSessionService, readCookie, EsfSessionError } = await import('../../services/esf-session.service.js');

const esfToken = (over: Record<string, unknown> = {}, opts: jwt.SignOptions = {}) => jwt.sign(
  { token_use: 'user', email: 'ada@example.com', role: 'user', ...over },
  privateKey,
  { algorithm: 'RS256', keyid: 'k1', issuer: 'estorefactory', audience: 'estorefactory-apps', subject: 'esf-u1', expiresIn: 900, jwtid: randomUUID(), ...opts },
);
const cookie = (token: string) => `theme=dark; esf_at=${token}; other=1`;
const rejectsWith = async (p: Promise<unknown>, status: number, code: string) => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(EsfSessionError);
  expect(err).toMatchObject({ status, code });
};

beforeEach(() => {
  vi.mocked(esfAccountRepository.findBySfUserId).mockReset().mockResolvedValue({ id: 77 } as never);
  vi.mocked(userRepository.findById).mockReset().mockResolvedValue({ id: 77, email: 'ada@example.com', password: 'hash', user_type: 3, deleted_at: null } as never);
});

describe('readCookie', () => {
  it('finds one cookie in a Cookie header', () => {
    expect(readCookie('a=1; esf_at=abc.def; b=2', 'esf_at')).toBe('abc.def');
    expect(readCookie('a=1; xesf_at=nope', 'esf_at')).toBeUndefined();
    expect(readCookie(undefined, 'esf_at')).toBeUndefined();
  });
});

describe('POST /esf/session (esfSessionService.exchange)', () => {
  it('trades a valid eStore Factory cookie for a short Bid Bison session of the provisioned account', async () => {
    const result = await esfSessionService.exchange(cookie(esfToken()));
    expect(esfAccountRepository.findBySfUserId).toHaveBeenCalledWith('esf-u1');
    expect(result.user_data).toMatchObject({ id: 77, login_source: 'esf', agency_state: 'active' });
    expect(result.user_data).not.toHaveProperty('password');
    const claims = jwt.verify(result.auth_token, jwtConfig.secret, { issuer: jwtConfig.issuer, audience: jwtConfig.audience }) as jwt.JwtPayload;
    expect(claims).toMatchObject({ id: '77', email: 'ada@example.com', esf: true });
    expect(claims.exp! - claims.iat!).toBeLessThanOrEqual(15 * 60);
  });

  it('answers 401 with no cookie, a forged token, an expired one, or a token for services', async () => {
    await rejectsWith(esfSessionService.exchange('theme=dark'), 401, 'ESF_NO_SESSION');
    const { privateKey: other } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const forged = jwt.sign({ token_use: 'user' }, other, { algorithm: 'RS256', keyid: 'k1', issuer: 'estorefactory', audience: 'estorefactory-apps', subject: 'esf-u1', expiresIn: 900, jwtid: 'j' });
    await rejectsWith(esfSessionService.exchange(cookie(forged)), 401, 'ESF_NO_SESSION');
    await rejectsWith(esfSessionService.exchange(cookie(esfToken({}, { expiresIn: -60 }))), 401, 'ESF_NO_SESSION');
    await rejectsWith(esfSessionService.exchange(cookie(esfToken({ token_use: 'service' }))), 401, 'ESF_NO_SESSION');
    expect(esfAccountRepository.findBySfUserId).not.toHaveBeenCalled();
  });

  it('answers 404 while eStore Factory has not provisioned the account yet', async () => {
    vi.mocked(esfAccountRepository.findBySfUserId).mockResolvedValue(undefined as never);
    await rejectsWith(esfSessionService.exchange(cookie(esfToken())), 404, 'ESF_NOT_PROVISIONED');
  });
});
