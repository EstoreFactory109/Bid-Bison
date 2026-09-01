/**
 * Tests for adminMiddleware — the super-admin authorisation gate.
 *
 * IT FAILS CLOSED, THE OPPOSITE OF THE TWO ACCESS GATES
 * A thrown lookup error returns 500, not next(). That is the correct direction
 * for an AUTHORISATION check: if we cannot prove the caller is an admin, we must
 * not let them into the admin surface (queue drain, job replay, impersonation
 * minting, user CRUD). agencyStatusMiddleware and subscriptionStatusMiddleware
 * deliberately fail OPEN because they gate *billing*, where a DB blip locking
 * out paying customers is worse than a brief over-grant.
 *
 * The two directions are asserted in both files so a "let's make these
 * consistent" refactor has to confront the distinction rather than pick one.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockNext, mockRequest, mockResponse } from '../helpers/express.js';
import { USER_TYPE } from '../../constants/user-types.js';

const findById = vi.fn();
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: (...args: unknown[]) => findById(...args) },
}));

const { adminMiddleware } = await import('../../middleware/admin.middleware.js');

let res: ReturnType<typeof mockResponse>;
let next: ReturnType<typeof mockNext>;

beforeEach(() => {
  res = mockResponse();
  next = mockNext();
  findById.mockResolvedValue({ id: '1', user_type: USER_TYPE.ROLE_SUPER_ADMIN });
});

const authed = () => mockRequest({ user: { id: '1', email: 'a@b.c' } } as never);

describe('unauthenticated', () => {
  it('401s when req.user is missing', async () => {
    // Defensive only — authMiddleware should have rejected first. Pinned so the
    // guard is not removed as "unreachable": mounting adminMiddleware without
    // authMiddleware would otherwise pass `undefined` to the repository.
    await adminMiddleware(mockRequest(), res as never, next);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ message: 'Unauthorized' });
    expect(next).not.toHaveBeenCalled();
  });

  it('401s on an empty id', async () => {
    await adminMiddleware(
      mockRequest({ user: { id: '', email: 'a@b.c' } } as never),
      res as never,
      next,
    );
    expect(res.statusCode).toBe(401);
  });

  it('does not query when unauthenticated', async () => {
    await adminMiddleware(mockRequest(), res as never, next);
    expect(findById).not.toHaveBeenCalled();
  });
});

describe('authorisation', () => {
  it('calls next() for a super admin', async () => {
    await adminMiddleware(authed(), res as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('403s for every non-admin role', async () => {
    for (const user_type of [
      USER_TYPE.ROLE_USER,
      USER_TYPE.ROLE_SELLER,
      USER_TYPE.ROLE_ORGANIZATION,
    ]) {
      findById.mockResolvedValue({ id: '1', user_type });
      const localRes = mockResponse();
      const localNext = mockNext();
      await adminMiddleware(authed(), localRes as never, localNext);

      expect(localRes.statusCode, `user_type=${user_type}`).toBe(403);
      expect(localRes.body).toEqual({ message: 'Forbidden: admin access required' });
      expect(localNext).not.toHaveBeenCalled();
    }
  });

  it('403s for an unknown role code', async () => {
    findById.mockResolvedValue({ id: '1', user_type: 99 });
    await adminMiddleware(authed(), res as never, next);
    expect(res.statusCode).toBe(403);
  });

  it('403s when user_type is missing entirely', async () => {
    findById.mockResolvedValue({ id: '1' });
    await adminMiddleware(authed(), res as never, next);
    expect(res.statusCode).toBe(403);
  });

  it('403s when the user row is not found', async () => {
    // Fail closed: an id with no row cannot be proven to be an admin.
    findById.mockResolvedValue(null);
    await adminMiddleware(authed(), res as never, next);
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('403s for the STRING "1" — the comparison is strictly numeric', async () => {
    // `user.user_type !== USER_TYPE.ROLE_SUPER_ADMIN` with `!==`. mysql2 returns
    // TINYINT/INT as a number, so this holds today; a driver or schema change
    // that produced a string would lock admins out rather than let anyone in,
    // which is the safe direction. Pinned so the failure mode is understood.
    findById.mockResolvedValue({ id: '1', user_type: '1' });
    await adminMiddleware(authed(), res as never, next);
    expect(res.statusCode).toBe(403);
  });

  it('checks the DATABASE row, never a token claim', async () => {
    // An attacker who could add `user_type: 1` to a JWT payload still gets 403,
    // because the role is read from the users table on every request.
    findById.mockResolvedValue({ id: '1', user_type: USER_TYPE.ROLE_SELLER });
    const req = mockRequest({ user: { id: '1', email: 'a@b.c', user_type: 1 } } as never);
    await adminMiddleware(req, res as never, next);
    expect(res.statusCode).toBe(403);
  });

  it('looks the user up by the authenticated id, exactly once', async () => {
    await adminMiddleware(authed(), res as never, next);
    expect(findById).toHaveBeenCalledExactlyOnceWith('1');
  });

  it('does not trust req.impersonated to grant admin', async () => {
    // Impersonation exempts the BILLING gates, not this one. An impersonated
    // session belongs to the target user, so it must not inherit admin rights.
    findById.mockResolvedValue({ id: '3', user_type: USER_TYPE.ROLE_SELLER });
    const req = mockRequest({
      user: { id: '3', email: 'a@b.c' },
      impersonated: true,
    } as never);
    await adminMiddleware(req, res as never, next);
    expect(res.statusCode).toBe(403);
  });
});

describe('failing CLOSED', () => {
  it('500s when the lookup THROWS', async () => {
    findById.mockRejectedValue(new Error('ECONNREFUSED'));
    await adminMiddleware(authed(), res as never, next);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ message: 'Authorization check failed' });
    expect(next).not.toHaveBeenCalled();
  });

  it('500s on a synchronous throw too', async () => {
    findById.mockImplementation(() => {
      throw new Error('boom');
    });
    await adminMiddleware(authed(), res as never, next);
    expect(res.statusCode).toBe(500);
    expect(next).not.toHaveBeenCalled();
  });

  it('does NOT fail open — a DB error must never grant admin access', async () => {
    // The property that distinguishes this middleware from the billing gates.
    // If this ever passes next(), the admin surface is reachable during any DB
    // outage: queue drain, job replay, impersonation-token minting, user CRUD.
    findById.mockRejectedValue(new Error('connection lost'));
    await adminMiddleware(authed(), res as never, next);
    expect(next).not.toHaveBeenCalled();
  });

  it('does not leak the underlying error to the client', async () => {
    findById.mockRejectedValue(new Error("Unknown database 'esf_prod'"));
    await adminMiddleware(authed(), res as never, next);
    expect(JSON.stringify(res.body)).not.toContain('esf_prod');
  });

  it('every rejection path leaves next() uncalled', async () => {
    const cases: Array<() => void> = [
      () => findById.mockResolvedValue(null),
      () => findById.mockResolvedValue({ user_type: USER_TYPE.ROLE_SELLER }),
      () => findById.mockRejectedValue(new Error('boom')),
    ];
    for (const setup of cases) {
      setup();
      const localNext = mockNext();
      await adminMiddleware(authed(), mockResponse() as never, localNext);
      expect(localNext).not.toHaveBeenCalled();
    }
  });
});
