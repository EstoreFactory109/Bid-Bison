/**
 * Tests for agencyStatusMiddleware — the suspended-agency lockout.
 *
 * IT FAILS OPEN, AND THAT IS DELIBERATE
 * Both a thrown lookup error and a user row that cannot be found call next()
 * rather than rejecting. A transient DB blip must never lock out an otherwise-
 * valid session across the whole product. The trade-off is explicit: during a
 * database outage suspended agencies briefly regain access, which is far cheaper
 * than every paying customer being locked out by a connection hiccup.
 *
 * Contrast adminMiddleware, which fails CLOSED on the same kind of error. Both
 * directions are correct for their respective jobs — a billing gate should
 * degrade permissively, an authorisation gate must not — and both are pinned so
 * a future "consistency" refactor cannot quietly flip either one.
 *
 * IT ALSO PRIMES THE NEXT MIDDLEWARE
 * `req.accessUser` and `req.agencyAccessState` are set so
 * subscriptionStatusMiddleware, which runs immediately after, does not re-query
 * the same two rows. Those assignments are part of the contract, not an
 * implementation detail — the tests below assert them, because dropping them
 * doubles the per-request query count silently.
 *
 * THE 403 BODY IS A CROSS-BOUNDARY CONTRACT
 * `code: 'AGENCY_INACTIVE'` is matched as an exact string by the client's axios
 * interceptor to swap in the lockout screen. Changing it breaks the frontend
 * with no server-side error.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockNext, mockRequest, mockResponse } from '../helpers/express.js';
import { USER_TYPE } from '../../constants/user-types.js';

const findById = vi.fn();
vi.mock('../../repositories/user-management.repository.js', () => ({
  userManagementRepository: {
    findById: (...args: unknown[]) => findById(...args),
    getAgencyIdsForSeller: vi.fn().mockResolvedValue([]),
    findSellersByIds: vi.fn().mockResolvedValue([]),
  },
}));

const resolveAccessStateForUser = vi.fn();
vi.mock('../../services/agency-access.service.js', () => ({
  agencyAccessService: {
    resolveAccessStateForUser: (...args: unknown[]) => resolveAccessStateForUser(...args),
    resolveAccessStateById: vi.fn(),
  },
}));

const { agencyStatusMiddleware } = await import('../../middleware/agency-status.middleware.js');

const SELLER = { id: '42', user_type: USER_TYPE.ROLE_SELLER, stripe_status: 'active' };

let res: ReturnType<typeof mockResponse>;
let next: ReturnType<typeof mockNext>;

beforeEach(() => {
  res = mockResponse();
  next = mockNext();
  findById.mockResolvedValue(SELLER);
  resolveAccessStateForUser.mockResolvedValue('active');
});

const authed = (overrides = {}) =>
  mockRequest({ user: { id: '42', email: 'a@b.c' }, ...overrides } as never);

describe('unauthenticated', () => {
  it('401s when req.user is missing', async () => {
    await agencyStatusMiddleware(mockRequest(), res as never, next);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ status: false, message: 'Unauthorized' });
    expect(next).not.toHaveBeenCalled();
  });

  it('401s when req.user.id is an empty string', async () => {
    // authMiddleware maps a missing id claim to '', so this is reachable from a
    // real (if malformed) token, not only from a programming error.
    await agencyStatusMiddleware(
      mockRequest({ user: { id: '', email: 'a@b.c' } } as never),
      res as never,
      next,
    );
    expect(res.statusCode).toBe(401);
  });

  it('does not touch the database when unauthenticated', async () => {
    await agencyStatusMiddleware(mockRequest(), res as never, next);
    expect(findById).not.toHaveBeenCalled();
    expect(resolveAccessStateForUser).not.toHaveBeenCalled();
  });
});

describe('impersonation bypass', () => {
  it('calls next() immediately for an impersonated session', async () => {
    await agencyStatusMiddleware(authed({ impersonated: true }), res as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('does not query anything when impersonating', async () => {
    // Admins must reach a suspended agency; skipping the queries also means an
    // admin can still get in while the lookup itself is failing.
    await agencyStatusMiddleware(authed({ impersonated: true }), res as never, next);
    expect(findById).not.toHaveBeenCalled();
    expect(resolveAccessStateForUser).not.toHaveBeenCalled();
  });

  it('bypasses even when the account WOULD be inactive', async () => {
    resolveAccessStateForUser.mockResolvedValue('inactive');
    await agencyStatusMiddleware(authed({ impersonated: true }), res as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBeNull();
  });

  it('does NOT bypass for a falsy impersonated flag', async () => {
    resolveAccessStateForUser.mockResolvedValue('inactive');
    for (const impersonated of [false, undefined, null, 0, '']) {
      const localRes = mockResponse();
      const localNext = mockNext();
      await agencyStatusMiddleware(authed({ impersonated }), localRes as never, localNext);
      expect(localRes.statusCode, `impersonated=${JSON.stringify(impersonated)}`).toBe(403);
      expect(localNext).not.toHaveBeenCalled();
    }
  });
});

describe('access states', () => {
  it('calls next() for an active account', async () => {
    resolveAccessStateForUser.mockResolvedValue('active');
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('calls next() for a null state — an account no agency governs', async () => {
    // Regular sellers and admins resolve to null. They must pass through, or
    // the lockout would apply to everyone.
    resolveAccessStateForUser.mockResolvedValue(null);
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('403s with the exact machine-readable code for an inactive account', async () => {
    resolveAccessStateForUser.mockResolvedValue('inactive');
    await agencyStatusMiddleware(authed(), res as never, next);

    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({
      status: false,
      code: 'AGENCY_INACTIVE',
      message: 'Please contact support to activate your agency account.',
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('the code is exactly AGENCY_INACTIVE — the client matches this string', async () => {
    resolveAccessStateForUser.mockResolvedValue('inactive');
    await agencyStatusMiddleware(authed(), res as never, next);
    expect((res.body as { code: string }).code).toBe('AGENCY_INACTIVE');
  });

  it('loads the user by the authenticated id and resolves state from that ROW', async () => {
    // The row-based overload, not the id-based one — that is what lets the
    // result be handed on to the next middleware.
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(findById).toHaveBeenCalledWith('42');
    expect(resolveAccessStateForUser).toHaveBeenCalledWith(SELLER);
  });

  it('queries each row exactly once per request', async () => {
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(findById).toHaveBeenCalledOnce();
    expect(resolveAccessStateForUser).toHaveBeenCalledOnce();
  });

  it('only "inactive" blocks — any other value passes', async () => {
    // Defensive: if the service ever gains a third state, the middleware must
    // not start blocking it by accident.
    for (const state of ['active', null, undefined, 'suspended', 'ACTIVE', 'pending']) {
      resolveAccessStateForUser.mockResolvedValue(state);
      const localNext = mockNext();
      await agencyStatusMiddleware(authed(), mockResponse() as never, localNext);
      expect(localNext, `state=${String(state)}`).toHaveBeenCalledOnce();
    }
  });

  it('is case-SENSITIVE about "inactive"', async () => {
    // The service lowercases before returning, so this holds in practice; the
    // test records that the middleware itself does no normalisation.
    resolveAccessStateForUser.mockResolvedValue('INACTIVE');
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(next).toHaveBeenCalledOnce();
  });
});

describe('priming subscriptionStatusMiddleware', () => {
  it('attaches the user row and the resolved state on the pass-through path', async () => {
    resolveAccessStateForUser.mockResolvedValue('active');
    const req = authed();
    await agencyStatusMiddleware(req, res as never, next);

    expect(req.accessUser).toBe(SELLER);
    expect(req.agencyAccessState).toBe('active');
  });

  it('attaches a null state too, so the next middleware can tell "resolved" from "absent"', async () => {
    // subscriptionStatusMiddleware branches on `!== undefined`, so a resolved
    // null MUST be assigned rather than left unset — otherwise it re-queries.
    resolveAccessStateForUser.mockResolvedValue(null);
    const req = authed();
    await agencyStatusMiddleware(req, res as never, next);

    expect(req).toHaveProperty('agencyAccessState');
    expect(req.agencyAccessState).toBeNull();
  });

  it('attaches both BEFORE deciding to reject, so the values exist even on a 403', async () => {
    resolveAccessStateForUser.mockResolvedValue('inactive');
    const req = authed();
    await agencyStatusMiddleware(req, res as never, next);

    expect(req.accessUser).toBe(SELLER);
    expect(req.agencyAccessState).toBe('inactive');
  });

  it('leaves them unset when the request is bypassed or fails open', async () => {
    const impersonated = authed({ impersonated: true });
    await agencyStatusMiddleware(impersonated, mockResponse() as never, mockNext());
    expect(impersonated.accessUser).toBeUndefined();

    findById.mockResolvedValue(null);
    const notFound = authed();
    await agencyStatusMiddleware(notFound, mockResponse() as never, mockNext());
    expect(notFound.accessUser).toBeUndefined();
  });
});

describe('failing OPEN', () => {
  it('calls next() when the user row cannot be found', async () => {
    // The token verified, so a missing row is a lookup anomaly rather than a
    // suspended account — treating it as a lockout would be wrong.
    findById.mockResolvedValue(null);
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('does not resolve state at all when the row is missing', async () => {
    findById.mockResolvedValue(null);
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(resolveAccessStateForUser).not.toHaveBeenCalled();
  });

  it('calls next() when the lookup THROWS', async () => {
    findById.mockRejectedValue(new Error('ECONNREFUSED'));
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('calls next() when state resolution THROWS', async () => {
    resolveAccessStateForUser.mockRejectedValue(new Error('boom'));
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('calls next() on a synchronous throw too', async () => {
    findById.mockImplementation(() => {
      throw new Error('boom');
    });
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('does not leak the error to the client', async () => {
    findById.mockRejectedValue(new Error('Unknown database esf_db_x'));
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(res.json).not.toHaveBeenCalled();
  });

  it('does not pass the error to next() — it swallows it entirely', async () => {
    // `next()` with no argument, not `next(err)`. Passing the error would route
    // to errorMiddleware and produce a 500, which is exactly the lockout this
    // is written to avoid.
    findById.mockRejectedValue(new Error('boom'));
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(next).toHaveBeenCalledWith();
  });

  it('a DB outage means suspended agencies briefly regain access — the accepted trade-off', async () => {
    // Stated as an assertion so the trade-off is a decision on record rather
    // than an accident of implementation.
    findById.mockRejectedValue(new Error('connection lost'));
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).not.toBe(403);
  });
});

describe('response shape', () => {
  it('every rejection uses `status: false`, matching the API envelope', async () => {
    resolveAccessStateForUser.mockResolvedValue('inactive');
    await agencyStatusMiddleware(authed(), res as never, next);
    expect((res.body as { status: boolean }).status).toBe(false);

    const unauth = mockResponse();
    await agencyStatusMiddleware(mockRequest(), unauth as never, mockNext());
    expect((unauth.body as { status: boolean }).status).toBe(false);
  });

  it('sends the body exactly once per request', async () => {
    resolveAccessStateForUser.mockResolvedValue('inactive');
    await agencyStatusMiddleware(authed(), res as never, next);
    expect(res.json).toHaveBeenCalledOnce();
  });
});
