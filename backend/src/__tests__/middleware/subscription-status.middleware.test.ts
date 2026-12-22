/**
 * Tests for subscriptionStatusMiddleware — the seller subscription gate.
 *
 * WHY THE EXEMPTIONS ARE THE HEART OF THIS FILE
 * `users.stripe_status` does double duty. For a seller it is a real Stripe
 * subscription state. For an AGENCY it is a manual admin on/off switch, set by
 * hand to 'active'/'inactive' because agency billing happens outside Stripe.
 * Judging an agency by this gate reads the column wrong — an agency admin has
 * simply never had a Stripe subscription, so every agency would be locked out.
 *
 * The exemption list is therefore load-bearing, not a convenience:
 *   - impersonating admins,
 *   - super admins,
 *   - agencies,
 *   - clients OF an agency (agencyAccessState !== null).
 *
 * IT REUSES WHAT agencyStatusMiddleware ALREADY LOADED
 * `req.accessUser` and `req.agencyAccessState` are consumed when present, and
 * only re-queried when the middleware is mounted alone. The tests assert both
 * paths, because losing the reuse doubles the query count on every request in
 * the chain without changing any behaviour a feature test would notice.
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

// The real predicate is tiny and pure; mocking it would hide the coupling
// between the middleware's decision and the status set it trusts.
vi.mock('../../services/subscription.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/subscription.service.js')>();
  return { isSubscriptionActive: actual.isSubscriptionActive };
});

const { subscriptionStatusMiddleware } = await import(
  '../../middleware/subscription-status.middleware.js'
);

const seller = (stripe_status: string | null) => ({
  id: '42',
  user_type: USER_TYPE.ROLE_SELLER,
  stripe_status,
});

let res: ReturnType<typeof mockResponse>;
let next: ReturnType<typeof mockNext>;

beforeEach(() => {
  res = mockResponse();
  next = mockNext();
  findById.mockResolvedValue(seller('active'));
  resolveAccessStateForUser.mockResolvedValue(null);
});

/** A request already primed by agencyStatusMiddleware. */
const primed = (user: unknown, agencyAccessState: unknown = null, overrides = {}) =>
  mockRequest({
    user: { id: '42', email: 'a@b.c' },
    accessUser: user,
    agencyAccessState,
    ...overrides,
  } as never);

describe('unauthenticated', () => {
  it('401s when req.user is missing', async () => {
    await subscriptionStatusMiddleware(mockRequest(), res as never, next);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ status: false, message: 'Unauthorized' });
    expect(next).not.toHaveBeenCalled();
  });

  it('does not query anything when unauthenticated', async () => {
    await subscriptionStatusMiddleware(mockRequest(), res as never, next);
    expect(findById).not.toHaveBeenCalled();
  });
});

describe('exemptions, accounts this gate must never judge', () => {
  it('an impersonating admin passes without any lookup', async () => {
    await subscriptionStatusMiddleware(
      primed(seller('paused'), null, { impersonated: true }),
      res as never,
      next,
    );
    expect(next).toHaveBeenCalledOnce();
    expect(findById).not.toHaveBeenCalled();
  });

  it('a super admin passes even with a dead subscription status', async () => {
    const admin = { id: '1', user_type: USER_TYPE.ROLE_SUPER_ADMIN, stripe_status: 'canceled' };
    await subscriptionStatusMiddleware(primed(admin), res as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('an AGENCY passes even with a dead subscription status', async () => {
    // The crux: for an agency this column is an admin switch, not a Stripe
    // state. An agency has no Stripe subscription at all, so judging it here
    // would lock out every agency in the product.
    const agency = { id: '2', user_type: USER_TYPE.ROLE_USER, stripe_status: 'canceled' };
    await subscriptionStatusMiddleware(primed(agency), res as never, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('an agency with a NULL status passes', async () => {
    const agency = { id: '2', user_type: USER_TYPE.ROLE_USER, stripe_status: null };
    await subscriptionStatusMiddleware(primed(agency), res as never, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('a client OF an agency passes, that access is the agency\'s to grant', async () => {
    // agencyAccessState non-null means an agency manages this client, and
    // agencyStatusMiddleware has already ruled on it. Both 'active' and
    // 'inactive' are non-null; the latter was already rejected upstream.
    await subscriptionStatusMiddleware(primed(seller('canceled'), 'active'), res as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('an ORGANIZATION is NOT exempt, it is billed like a seller', async () => {
    const org = { id: '4', user_type: USER_TYPE.ROLE_ORGANIZATION, stripe_status: 'paused' };
    await subscriptionStatusMiddleware(primed(org), res as never, next);
    expect(res.statusCode).toBe(403);
  });
});

describe('the gate itself', () => {
  it.each(['trialing', 'active', 'canceling'])('passes a %s seller', async (status) => {
    await subscriptionStatusMiddleware(primed(seller(status)), res as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });

  it.each(['paused', 'past_due', 'canceled', 'unpaid', 'incomplete', 'inactive', ''])(
    'blocks a %s seller',
    async (status) => {
      const localRes = mockResponse();
      const localNext = mockNext();
      await subscriptionStatusMiddleware(primed(seller(status)), localRes as never, localNext);
      expect(localRes.statusCode).toBe(403);
      expect(localNext).not.toHaveBeenCalled();
    },
  );

  it('blocks a seller with a NULL status, never subscribed', async () => {
    await subscriptionStatusMiddleware(primed(seller(null)), res as never, next);
    expect(res.statusCode).toBe(403);
  });

  it('is case-insensitive about the status', async () => {
    // isSubscriptionActive lowercases, so a DB row with odd casing still works.
    await subscriptionStatusMiddleware(primed(seller('ACTIVE')), res as never, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('uses the exact code the client interceptor matches', async () => {
    await subscriptionStatusMiddleware(primed(seller('paused')), res as never, next);
    expect((res.body as { code: string }).code).toBe('SUBSCRIPTION_REQUIRED');
  });

  it('returns the raw stripe_status in data, so the UI can branch on it', async () => {
    await subscriptionStatusMiddleware(primed(seller('paused')), res as never, next);
    expect(res.body).toMatchObject({
      status: false,
      code: 'SUBSCRIPTION_REQUIRED',
      data: { stripe_status: 'paused' },
    });
  });

  it('reports a null status as null in data, not as an empty string', async () => {
    await subscriptionStatusMiddleware(primed(seller(null)), res as never, next);
    expect((res.body as { data: { stripe_status: unknown } }).data.stripe_status).toBeNull();
  });
});

describe('viewing is free, changes need a card (Dec 2026)', () => {
  const asReq = (method: string, originalUrl: string) => primed(seller(null), null, { method, originalUrl });

  it('lets a seller with no plan make every read', async () => {
    for (const [method, url] of [
      ['GET', '/api/v1/advertising/dashboard/kpis?marketplace_id=X'],
      ['POST', '/api/v1/advertising/bid-suggestions'],
      ['POST', '/api/v1/rule-presets/12/preview'],
      ['GET', '/api/v1/bmate/summary'],
      ['PUT', '/api/v1/ai-activity/locks'],
    ]) {
      const localNext = mockNext();
      const localRes = mockResponse();
      await subscriptionStatusMiddleware(asReq(method, url), localRes as never, localNext);
      expect(localNext, `${method} ${url}`).toHaveBeenCalledTimes(1);
      expect(localRes.statusCode, url).not.toBe(403);
    }
    expect(findById).not.toHaveBeenCalled();
  });

  it('asks for a card before a change on Amazon, automation or using B Mate', async () => {
    for (const [method, url] of [
      ['PUT', '/api/v1/advertising/keyword-targeting/update-bid'],
      ['POST', '/api/v1/advertising/create-campaign'],
      ['POST', '/api/v1/rule-presets/apply'],
      ['PUT', '/api/v1/autopilot/settings'],
      ['POST', '/api/v1/history/9/undo'],
      ['POST', '/api/v1/bmate/actions/5/confirm'],
      ['POST', '/api/v1/bmate/chat/stream'],
      ['POST', '/api/v1/bmate/chat'],
    ]) {
      const localNext = mockNext();
      const localRes = mockResponse();
      await subscriptionStatusMiddleware(asReq(method, url), localRes as never, localNext);
      expect(localNext, url).not.toHaveBeenCalled();
      expect(localRes.statusCode, url).toBe(403);
      expect((localRes.body as { code: string }).code).toBe('SUBSCRIPTION_REQUIRED');
    }
  });

  it('says viewing stays free, and points a past-due customer to their payment method', async () => {
    await subscriptionStatusMiddleware(primed(seller('past_due')), res as never, next);
    expect((res.body as { message: string }).message).toBe(
      'We could not process your last payment. Update your payment method to make changes. Viewing your data stays free.',
    );
    for (const status of ['paused', 'canceled', '', null]) {
      const localRes = mockResponse();
      await subscriptionStatusMiddleware(primed(seller(status)), localRes as never, mockNext());
      expect((localRes.body as { message: string }).message, String(status)).toBe(
        'Add a card to make changes to your ads or run automation. Viewing your data stays free.',
      );
    }
  });
});

describe('reusing the primed request', () => {
  it('does NOT re-query when accessUser is already present', async () => {
    await subscriptionStatusMiddleware(primed(seller('active')), res as never, next);
    expect(findById).not.toHaveBeenCalled();
  });

  it('does NOT re-resolve when agencyAccessState is already present, even as null', async () => {
    // The check is `!== undefined`, so a resolved null counts as "known".
    await subscriptionStatusMiddleware(primed(seller('active'), null), res as never, next);
    expect(resolveAccessStateForUser).not.toHaveBeenCalled();
  });

  it('re-queries the user row when mounted WITHOUT agencyStatusMiddleware', async () => {
    findById.mockResolvedValue(seller('paused'));
    const req = mockRequest({ user: { id: '42', email: 'a@b.c' } } as never);
    await subscriptionStatusMiddleware(req, res as never, next);

    expect(findById).toHaveBeenCalledWith('42');
    expect(res.statusCode).toBe(403);
  });

  it('re-resolves the agency state when it was not primed', async () => {
    resolveAccessStateForUser.mockResolvedValue('active');
    const req = mockRequest({ user: { id: '42', email: 'a@b.c' }, accessUser: seller('canceled') } as never);
    await subscriptionStatusMiddleware(req, res as never, next);

    expect(resolveAccessStateForUser).toHaveBeenCalledOnce();
    // Resolved non-null → agency-managed → exempt.
    expect(next).toHaveBeenCalledOnce();
  });
});

describe('failing OPEN', () => {
  it('calls next() when the user row cannot be found', async () => {
    findById.mockResolvedValue(null);
    await subscriptionStatusMiddleware(
      mockRequest({ user: { id: '42', email: 'a@b.c' } } as never),
      res as never,
      next,
    );
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('calls next() when the lookup THROWS', async () => {
    findById.mockRejectedValue(new Error('ECONNREFUSED'));
    await subscriptionStatusMiddleware(
      mockRequest({ user: { id: '42', email: 'a@b.c' } } as never),
      res as never,
      next,
    );
    expect(next).toHaveBeenCalledOnce();
  });

  it('calls next() when agency-state resolution THROWS', async () => {
    resolveAccessStateForUser.mockRejectedValue(new Error('boom'));
    const req = mockRequest({ user: { id: '42', email: 'a@b.c' }, accessUser: seller('paused') } as never);
    await subscriptionStatusMiddleware(req, res as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).not.toBe(403);
  });

  it('swallows the error rather than passing it to next()', async () => {
    findById.mockRejectedValue(new Error('boom'));
    await subscriptionStatusMiddleware(
      mockRequest({ user: { id: '42', email: 'a@b.c' } } as never),
      res as never,
      next,
    );
    expect(next).toHaveBeenCalledWith();
  });

  it('a paying customer is never locked out by a DB blip, the accepted trade-off', async () => {
    findById.mockRejectedValue(new Error('connection lost'));
    await subscriptionStatusMiddleware(
      mockRequest({ user: { id: '42', email: 'a@b.c' } } as never),
      res as never,
      next,
    );
    expect(res.json).not.toHaveBeenCalled();
  });
});
