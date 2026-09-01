/**
 * Tests for authMiddleware — the gate on every authenticated route.
 *
 * TWO CONTRACTS, BOTH LOAD-BEARING
 *
 * 1. `req.user.id` is a STRING, always. Downstream repositories interpolate it
 *    into queries and compare it against DB rows; a number leaking through
 *    would make `===` comparisons against string ids fail silently.
 *
 * 2. `req.impersonated` is true iff the token carries an `imp` claim. That flag
 *    is what makes agencyStatusMiddleware step aside, so an admin can reach a
 *    suspended agency. Getting it wrong in one direction locks admins out of
 *    the accounts they most need to reach; in the other it hands every user a
 *    bypass of the agency lockout.
 *
 * The `imp` truthiness cases below matter because the check is
 * `!== undefined && !== null`, not truthiness — so `imp: 0` and `imp: ""` both
 * count as impersonation.
 */

import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it } from 'vitest';
import { authMiddleware } from '../../middleware/auth.middleware.js';
import { jwtConfig } from '../../config/jwt.config.js';
import { bearer, mockNext, mockRequest, mockResponse } from '../helpers/express.js';

/** A token signed exactly the way generateUserToken does. */
const sign = (payload: Record<string, unknown>, overrides: jwt.SignOptions = {}) =>
  jwt.sign(payload, jwtConfig.secret, {
    issuer: jwtConfig.issuer,
    audience: jwtConfig.audience,
    jwtid: jwtConfig.jwtId,
    expiresIn: '7d',
    ...overrides,
  });

let res: ReturnType<typeof mockResponse>;
let next: ReturnType<typeof mockNext>;

beforeEach(() => {
  res = mockResponse();
  next = mockNext();
});

describe('rejecting the request', () => {
  it('401s when the Authorization header is absent', () => {
    authMiddleware(mockRequest(), res as never, next);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ message: 'Missing or invalid authorization header' });
    expect(next).not.toHaveBeenCalled();
  });

  it('401s when the scheme is not Bearer', () => {
    for (const authorization of ['Basic abc', 'bearer abc', 'Token abc', 'abc']) {
      const localRes = mockResponse();
      const localNext = mockNext();
      authMiddleware(mockRequest({ headers: { authorization } }), localRes as never, localNext);
      expect(localRes.statusCode, authorization).toBe(401);
      expect(localNext).not.toHaveBeenCalled();
    }
  });

  it('is case-SENSITIVE about the Bearer prefix', () => {
    // `startsWith('Bearer ')`. A client sending lowercase 'bearer' is rejected
    // with the header message rather than the token message — worth knowing
    // when debugging a 401 from a new client.
    authMiddleware(mockRequest({ headers: { authorization: 'bearer x' } }), res as never, next);
    expect(res.body).toEqual({ message: 'Missing or invalid authorization header' });
  });

  it('401s on an empty token after the prefix', () => {
    authMiddleware(mockRequest({ headers: { authorization: 'Bearer ' } }), res as never, next);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ message: 'Invalid or expired token' });
  });

  it('401s on a structurally invalid token', () => {
    authMiddleware(mockRequest({ headers: bearer('not.a.jwt') }), res as never, next);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ message: 'Invalid or expired token' });
  });

  it('401s on a token signed with the wrong secret', () => {
    const foreign = jwt.sign({ id: '1', email: 'a@b.c' }, 'a-different-secret', {
      issuer: jwtConfig.issuer,
      audience: jwtConfig.audience,
    });
    authMiddleware(mockRequest({ headers: bearer(foreign) }), res as never, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('401s on an EXPIRED token', () => {
    const expired = sign({ id: '1', email: 'a@b.c' }, { expiresIn: '-1s' });
    authMiddleware(mockRequest({ headers: bearer(expired) }), res as never, next);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ message: 'Invalid or expired token' });
  });

  it('401s on the wrong issuer', () => {
    const wrongIssuer = sign({ id: '1', email: 'a@b.c' }, { issuer: 'somebody-else' });
    authMiddleware(mockRequest({ headers: bearer(wrongIssuer) }), res as never, next);
    expect(res.statusCode).toBe(401);
  });

  it('401s on the wrong audience', () => {
    const wrongAudience = sign({ id: '1', email: 'a@b.c' }, { audience: 'another-app' });
    authMiddleware(mockRequest({ headers: bearer(wrongAudience) }), res as never, next);
    expect(res.statusCode).toBe(401);
  });

  it('401s on an unsigned (alg: none) token', () => {
    // The classic JWT attack. jsonwebtoken refuses `alg: none` when a secret is
    // supplied, so this must never reach next().
    const unsigned = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ id: '1', email: 'a@b.c' })).toString('base64url')}.`;
    authMiddleware(mockRequest({ headers: bearer(unsigned) }), res as never, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('never calls next() on any rejection path', () => {
    for (const headers of [{}, { authorization: 'Basic x' }, bearer('garbage'), bearer('')]) {
      const localNext = mockNext();
      authMiddleware(mockRequest({ headers }), mockResponse() as never, localNext);
      expect(localNext).not.toHaveBeenCalled();
    }
  });
});

describe('accepting the request', () => {
  it('sets req.user and calls next() for a valid token', () => {
    const req = mockRequest({ headers: bearer(sign({ id: '42', email: 'a@b.c' })) });
    authMiddleware(req, res as never, next);

    expect(next).toHaveBeenCalledOnce();
    expect(req.user).toEqual({ id: '42', email: 'a@b.c' });
    expect(res.status).not.toHaveBeenCalled();
  });

  it('coerces a NUMERIC id claim to a string', () => {
    // The repositories compare req.user.id against string ids from mysql2; a
    // number here would break those comparisons without any error.
    const req = mockRequest({ headers: bearer(sign({ id: 42, email: 'a@b.c' })) });
    authMiddleware(req, res as never, next);
    expect(req.user?.id).toBe('42');
    expect(typeof req.user?.id).toBe('string');
  });

  it('coerces id 0 to "0", not to an empty string', () => {
    // The guard is `=== undefined || === null`, not truthiness, so a falsy-but-
    // present id survives as its string form.
    const req = mockRequest({ headers: bearer(sign({ id: 0, email: 'a@b.c' })) });
    authMiddleware(req, res as never, next);
    expect(req.user?.id).toBe('0');
  });

  it('maps a missing or null id claim to an empty string, and still calls next()', () => {
    // The token verified, so authentication succeeded; the id being unusable is
    // left to the next layer. Pinned because it means downstream code must not
    // assume req.user.id is non-empty.
    for (const payload of [{ email: 'a@b.c' }, { id: null, email: 'a@b.c' }]) {
      const req = mockRequest({ headers: bearer(sign(payload)) });
      const localNext = mockNext();
      authMiddleware(req, mockResponse() as never, localNext);
      expect(req.user?.id).toBe('');
      expect(localNext).toHaveBeenCalledOnce();
    }
  });

  it('passes the email through unchanged, without normalisation', () => {
    const req = mockRequest({ headers: bearer(sign({ id: '1', email: 'MiXeD@Case.COM' })) });
    authMiddleware(req, res as never, next);
    expect(req.user?.email).toBe('MiXeD@Case.COM');
  });

  it('a token with extra claims is accepted and the extras are not copied onto req.user', () => {
    const req = mockRequest({
      headers: bearer(sign({ id: '1', email: 'a@b.c', role: 'admin', isAdmin: true })),
    });
    authMiddleware(req, res as never, next);
    expect(req.user).toEqual({ id: '1', email: 'a@b.c' });
    expect(req.user).not.toHaveProperty('role');
    expect(req.user).not.toHaveProperty('isAdmin');
  });
});

describe('req.impersonated — the admin Switch Account flag', () => {
  it('is false for an ordinary login token', () => {
    const req = mockRequest({ headers: bearer(sign({ id: '1', email: 'a@b.c' })) });
    authMiddleware(req, res as never, next);
    expect(req.impersonated).toBe(false);
  });

  it('is true when an imp claim is present', () => {
    const req = mockRequest({ headers: bearer(sign({ id: '2', email: 'a@b.c', imp: '1' })) });
    authMiddleware(req, res as never, next);
    expect(req.impersonated).toBe(true);
  });

  it('is true for FALSY-but-present imp values', () => {
    // The check is `!== undefined && !== null`. An admin id of 0, or an empty
    // string from a coercion, still marks the session as impersonated — which
    // is the safe direction: a real impersonation must never be missed.
    for (const imp of [0, '', false]) {
      const req = mockRequest({ headers: bearer(sign({ id: '2', email: 'a@b.c', imp })) });
      authMiddleware(req, mockResponse() as never, mockNext());
      expect(req.impersonated, `imp=${JSON.stringify(imp)}`).toBe(true);
    }
  });

  it('is false when imp is explicitly null', () => {
    const req = mockRequest({ headers: bearer(sign({ id: '2', email: 'a@b.c', imp: null })) });
    authMiddleware(req, res as never, next);
    expect(req.impersonated).toBe(false);
  });

  it('is set on EVERY accepted request, so it is never left undefined', () => {
    // agencyStatusMiddleware branches on it; an undefined would be falsy and
    // work by accident, but a missing assignment would also leave a stale value
    // if the request object were ever reused.
    const req = mockRequest({ headers: bearer(sign({ id: '1', email: 'a@b.c' })) });
    authMiddleware(req, res as never, next);
    expect(req).toHaveProperty('impersonated');
    expect(typeof req.impersonated).toBe('boolean');
  });

  it('an imp claim cannot be forged without the signing secret', () => {
    const forged = jwt.sign({ id: '2', email: 'a@b.c', imp: '1' }, 'wrong-secret', {
      issuer: jwtConfig.issuer,
      audience: jwtConfig.audience,
    });
    const req = mockRequest({ headers: bearer(forged) });
    authMiddleware(req, res as never, next);
    expect(res.statusCode).toBe(401);
    expect(req.impersonated).toBeUndefined();
  });
});

describe('header parsing', () => {
  it('slices exactly 7 characters, so the token keeps any internal spacing', () => {
    // 'Bearer '.length === 7. A token with a trailing space would be passed
    // with that space intact and fail verification — pinned so the failure is
    // understood as a client bug, not a middleware one.
    const token = sign({ id: '1', email: 'a@b.c' });
    const req = mockRequest({ headers: { authorization: `Bearer ${token} ` } });
    authMiddleware(req, res as never, next);
    expect(res.statusCode).toBe(401);
  });

  it('ignores other headers entirely', () => {
    const req = mockRequest({
      headers: { ...bearer(sign({ id: '1', email: 'a@b.c' })), cookie: 'token=evil' },
    });
    authMiddleware(req, res as never, next);
    expect(req.user?.id).toBe('1');
  });
});
