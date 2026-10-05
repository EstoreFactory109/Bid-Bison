/**
 * Tests for core/auth/subscriptionAccess — the CLIENT-side subscription gate.
 *
 * THIS MIRRORS THE BACKEND, AND MUST STAY MIRRORED
 * `ACTIVE_STATUSES` here is a copy of `ACTIVE_SUBSCRIPTION_STATUSES` in
 * `backend/src/services/subscription.service.ts`, and `isSubscriptionBlocked`
 * mirrors `subscriptionStatusMiddleware`'s exemption list. The two are enforced
 * independently: the backend 403s (real enforcement), this decides only what the
 * SPA renders. A drift is therefore not a security hole — a stale localStorage
 * value can never grant data — but it produces the worst UX failure available:
 * either a paying customer sees a lockout screen over a working API, or a locked
 * customer sees the full UI where every request 403s.
 *
 * THE UNLOCKED-PATH LIST IS LOAD-BEARING, NOT COSMETIC
 * `/callbacksp` and `/callbackads` are in it for a specific reason recorded in
 * the source: with the collect-card toggle ON a brand-new seller has
 * `stripe_status = null` and is "blocked" from their very first request. Both
 * OAuth callbacks render inside PageIndex, so locking them would swap in the
 * lockout screen before the callback component mounts — burning Amazon's
 * single-use authorization code and making it impossible to connect an account
 * at all. That entry is asserted explicitly below.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  SUBSCRIPTION_REQUIRED_EVENT,
  canLoadPageData,
  isSubscriptionActive,
  isSubscriptionBlocked,
  isUnlockedPath,
  safeLandingPath,
} from '../../core/auth/subscriptionAccess';

const setUserData = (data: unknown) => localStorage.setItem('user_data', JSON.stringify(data));

describe('SUBSCRIPTION_REQUIRED_EVENT', () => {
  it('is the exact string the axios interceptor dispatches', () => {
    expect(SUBSCRIPTION_REQUIRED_EVENT).toBe('subscription-required');
  });
});

describe('isSubscriptionActive — mirrors the backend status set', () => {
  it.each(['trialing', 'active', 'canceling'])('%s is active', (status) => {
    expect(isSubscriptionActive(status)).toBe(true);
  });

  it.each(['paused', 'past_due', 'canceled', 'unpaid', 'incomplete', 'inactive'])(
    '%s is NOT active',
    (status) => {
      expect(isSubscriptionActive(status)).toBe(false);
    },
  );

  it('"canceling" is active — the paid period has not ended yet', () => {
    expect(isSubscriptionActive('canceling')).toBe(true);
  });

  it('is case-insensitive', () => {
    expect(isSubscriptionActive('ACTIVE')).toBe(true);
    expect(isSubscriptionActive('Trialing')).toBe(true);
  });

  it('treats null, undefined and empty as NOT active', () => {
    // A brand-new seller under the collect-card toggle has stripe_status null.
    expect(isSubscriptionActive(null)).toBe(false);
    expect(isSubscriptionActive(undefined)).toBe(false);
    expect(isSubscriptionActive('')).toBe(false);
  });

  it('handles non-string input without throwing', () => {
    for (const value of [42, {}, [], true, Symbol.iterator]) {
      expect(() => isSubscriptionActive(value)).not.toThrow();
      expect(isSubscriptionActive(value)).toBe(false);
    }
  });

  it('does not trim — a padded status reads as inactive, matching the backend', () => {
    expect(isSubscriptionActive(' active ')).toBe(false);
  });

  it('the active set is exactly three statuses — no more, no fewer', () => {
    // The drift tripwire. The backend's ACTIVE_SUBSCRIPTION_STATUSES holds
    // exactly trialing/active/canceling; anything added on one side and not the
    // other desynchronises the lockout.
    const candidates = [
      'trialing', 'active', 'canceling', 'paused', 'past_due', 'canceled',
      'unpaid', 'incomplete', 'incomplete_expired', 'inactive', '',
    ];
    expect(candidates.filter(isSubscriptionActive).sort()).toEqual([
      'active',
      'canceling',
      'trialing',
    ]);
  });
});

describe('isUnlockedPath', () => {
  it('unlocks the billing and account paths a locked user needs', () => {
    for (const path of ['/subscription-plan', '/setting', '/profile', '/support']) {
      expect(isUnlockedPath(path), path).toBe(true);
    }
  });

  it('unlocks BOTH Amazon OAuth callbacks', () => {
    // The load-bearing entry. Locking these would swap in the lockout screen
    // before the callback mounts, burning Amazon's single-use code and making it
    // impossible for a new seller to ever connect an account.
    expect(isUnlockedPath('/callbacksp')).toBe(true);
    expect(isUnlockedPath('/callbackads')).toBe(true);
  });

  it('unlocks the Stripe checkout return paths', () => {
    // The user lands here immediately after paying, before the webhook has
    // necessarily updated their stored status — locking it would show the
    // lockout screen to someone who just paid.
    expect(isUnlockedPath('/subscription/checkout-success')).toBe(true);
    expect(isUnlockedPath('/subscription/checkout-cancel')).toBe(true);
  });

  it('does NOT unlock /add-amazon-account', () => {
    // Deliberate: a locked account should not be connecting ADDITIONAL
    // marketplaces, only fixing its billing.
    expect(isUnlockedPath('/add-amazon-account')).toBe(false);
  });

  it('locks the data pages', () => {
    for (const path of ['/dashboard', '/campaign', '/portfolio', '/ai-strategies', '/automation/rule-book']) {
      expect(isUnlockedPath(path), path).toBe(false);
    }
  });

  it('matches the pathname EXACTLY — no prefix or trailing-slash tolerance', () => {
    // A Set lookup, so these all miss. Callers must pass `location.pathname`
    // verbatim, and a route defined with a trailing slash would need adding.
    expect(isUnlockedPath('/setting/')).toBe(false);
    expect(isUnlockedPath('/setting/credentials')).toBe(false);
    expect(isUnlockedPath('setting')).toBe(false);
    expect(isUnlockedPath('/SETTING')).toBe(false);
  });

  it('handles an empty pathname', () => {
    expect(isUnlockedPath('')).toBe(false);
  });
});

describe('isSubscriptionBlocked — exemptions', () => {
  it('exempts an admin session flagged via isAdmin', () => {
    localStorage.setItem('isAdmin', '1');
    setUserData({ stripe_status: 'canceled' });
    expect(isSubscriptionBlocked()).toBe(false);
  });

  it('the isAdmin check is exact — "true" or "0" is not an admin', () => {
    setUserData({ stripe_status: 'canceled' });
    for (const value of ['true', '0', 'yes', '']) {
      localStorage.setItem('isAdmin', value);
      expect(isSubscriptionBlocked(), value).toBe(true);
    }
  });

  it('exempts user_type 1 (admin) and 2 (agency)', () => {
    setUserData({ stripe_status: 'canceled' });
    for (const userType of ['1', '2']) {
      localStorage.setItem('user_type', userType);
      expect(isSubscriptionBlocked(), userType).toBe(false);
    }
  });

  it('does NOT exempt user_type 3 or 4 — sellers and organizations are gated', () => {
    setUserData({ stripe_status: 'canceled' });
    for (const userType of ['3', '4']) {
      localStorage.setItem('user_type', userType);
      expect(isSubscriptionBlocked(), userType).toBe(true);
    }
  });

  it('exempts an admin impersonation session', () => {
    // Support must be able to inspect a locked account.
    localStorage.setItem('user_type', '3');
    setUserData({ stripe_status: 'canceled', login_source: 'switch_user' });
    expect(isSubscriptionBlocked()).toBe(false);
  });

  it('exempts a session carrying agency_parent_data', () => {
    localStorage.setItem('user_type', '3');
    setUserData({ stripe_status: 'canceled' });
    localStorage.setItem('agency_parent_data', JSON.stringify({ id: 7 }));
    expect(isSubscriptionBlocked()).toBe(false);
  });

  it('malformed agency_parent_data does NOT exempt', () => {
    // safeJsonParse returns the null fallback, so a corrupt value cannot be
    // used to bypass the gate.
    localStorage.setItem('user_type', '3');
    setUserData({ stripe_status: 'canceled' });
    localStorage.setItem('agency_parent_data', '{not json');
    expect(isSubscriptionBlocked()).toBe(true);
  });

  it('exempts a client governed by an agency, whatever its own status', () => {
    // For an agency-managed client `stripe_status` is synthetic; the agency
    // lockout is the relevant gate.
    localStorage.setItem('user_type', '3');
    setUserData({ stripe_status: 'canceled', agency_state: 'active' });
    expect(isSubscriptionBlocked()).toBe(false);
  });

  it('exempts a client whose agency is INACTIVE too — the other gate handles it', () => {
    localStorage.setItem('user_type', '3');
    setUserData({ stripe_status: 'canceled', agency_state: 'inactive' });
    expect(isSubscriptionBlocked()).toBe(false);
  });

  it('an EMPTY agency_state does not exempt', () => {
    // `!= null && String(...) !== ''` — so an empty string is treated as
    // "no agency", and the seller is judged on their own subscription.
    localStorage.setItem('user_type', '3');
    setUserData({ stripe_status: 'canceled', agency_state: '' });
    expect(isSubscriptionBlocked()).toBe(true);
  });

  it('a NULL agency_state does not exempt', () => {
    localStorage.setItem('user_type', '3');
    setUserData({ stripe_status: 'canceled', agency_state: null });
    expect(isSubscriptionBlocked()).toBe(true);
  });
});

describe('isSubscriptionBlocked — the gate itself', () => {
  it.each(['trialing', 'active', 'canceling'])('a %s seller is NOT blocked', (stripe_status) => {
    localStorage.setItem('user_type', '3');
    setUserData({ stripe_status });
    expect(isSubscriptionBlocked()).toBe(false);
  });

  it.each(['paused', 'past_due', 'canceled', 'unpaid', 'incomplete', 'inactive'])(
    'a %s seller IS blocked',
    (stripe_status) => {
      localStorage.setItem('user_type', '3');
      setUserData({ stripe_status });
      expect(isSubscriptionBlocked()).toBe(true);
    },
  );

  it('a brand-new seller with a null status IS blocked', () => {
    // Under the collect-card toggle this is the state on the very first request,
    // which is exactly why the OAuth callbacks are on the unlocked list.
    localStorage.setItem('user_type', '3');
    setUserData({ stripe_status: null });
    expect(isSubscriptionBlocked()).toBe(true);
  });

  it('blocks when there is NO stored user_data at all', () => {
    // Fails toward the lockout. Safe: the backend is the real gate, and the
    // lockout page is reachable.
    localStorage.setItem('user_type', '3');
    expect(isSubscriptionBlocked()).toBe(true);
  });

  it('blocks when the stored user_data is malformed', () => {
    localStorage.setItem('user_type', '3');
    localStorage.setItem('user_data', '{not json');
    expect(isSubscriptionBlocked()).toBe(true);
  });

  it('blocks when user_data has no stripe_status key', () => {
    localStorage.setItem('user_type', '3');
    setUserData({ id: 42 });
    expect(isSubscriptionBlocked()).toBe(true);
  });

  it('never throws, whatever localStorage holds', () => {
    const junk = ['', '{', 'null', 'undefined', '[]', '0', 'false', '"a string"'];
    for (const value of junk) {
      localStorage.setItem('user_type', '3');
      localStorage.setItem('user_data', value);
      expect(() => isSubscriptionBlocked(), value).not.toThrow();
    }
  });

  it('the exemption checks run BEFORE the status check', () => {
    // Order matters: an admin with a dead subscription must not be blocked, and
    // that only holds if isAdmin is consulted first.
    localStorage.setItem('isAdmin', '1');
    localStorage.setItem('user_type', '3');
    setUserData({ stripe_status: 'paused' });
    expect(isSubscriptionBlocked()).toBe(false);
  });
});

describe('the client gate agrees with the status predicate', () => {
  it('a plain seller is blocked exactly when isSubscriptionActive is false', () => {
    // The invariant tying the two exported functions together, so a change to
    // ACTIVE_STATUSES cannot move one without the other.
    const statuses = [
      'trialing', 'active', 'canceling', 'paused', 'past_due',
      'canceled', 'unpaid', 'incomplete', 'inactive', '',
    ];

    for (const stripe_status of statuses) {
      localStorage.clear();
      localStorage.setItem('user_type', '3');
      setUserData({ stripe_status });
      expect(isSubscriptionBlocked(), stripe_status).toBe(!isSubscriptionActive(stripe_status));
    }
  });
});

describe("safeLandingPath", () => {
  /**
   * The fail-open destination when GET /onboarding/status cannot answer.
   *
   * Both redirect paths used to fail open to `/dashboard`, which is NOT in
   * UNLOCKED_PATHS — so for a seller with no live subscription (every new signup
   * while the collect-card toggle is ON, whose stripe_status is null until the
   * wizard's billing step) a single failed probe showed "Choose a Plan" instead of
   * onboarding. That is the regression this guards.
   */
  beforeEach(() => {
    localStorage.clear();
  });

  it("sends a blocked seller to onboarding instead of the locked dashboard", () => {
    localStorage.setItem("user_type", "3");
    localStorage.setItem("user_data", JSON.stringify({ stripe_status: null }));

    expect(safeLandingPath("/dashboard")).toBe("/onboarding-user");
  });

  it("leaves a trialing seller on their intended page", () => {
    localStorage.setItem("user_type", "3");
    localStorage.setItem("user_data", JSON.stringify({ stripe_status: "trialing" }));

    expect(safeLandingPath("/dashboard")).toBe("/dashboard");
  });

  it("does not divert an agency, whose access is governed by agency_state", () => {
    localStorage.setItem("user_type", "2");
    localStorage.setItem("user_data", JSON.stringify({ stripe_status: null }));

    expect(safeLandingPath("/user-accounts")).toBe("/user-accounts");
  });

  it("does not divert an admin", () => {
    localStorage.setItem("user_type", "1");
    localStorage.setItem("isAdmin", "1");
    localStorage.setItem("user_data", JSON.stringify({ stripe_status: null }));

    expect(safeLandingPath("/manage-user")).toBe("/manage-user");
  });

  it("returns a path that is actually reachable while locked", () => {
    // The whole point: whatever it hands back must not itself render the lockout.
    localStorage.setItem("user_type", "3");
    localStorage.setItem("user_data", JSON.stringify({ stripe_status: "paused" }));

    expect(isUnlockedPath(safeLandingPath("/dashboard"))).toBe(true);
  });
});

describe('canLoadPageData — the API gate on data pages', () => {
  it.each(['canceled', 'paused', 'past_due', 'inactive', null, undefined])(
    'lets an admin in Switch Account load data for stripe_status=%j',
    (status) => {
      localStorage.setItem('isAdmin', '1');
      expect(canLoadPageData(status)).toBe(true);
    },
  );

  it.each(['trialing', 'active', 'canceling'])('lets a live subscription load (%s)', (status) => {
    expect(canLoadPageData(status)).toBe(true);
  });

  it.each(['canceled', 'paused', 'past_due', null])(
    'still blocks the seller themselves when the status is %j',
    (status) => {
      expect(canLoadPageData(status)).toBe(false);
    },
  );

  it('only the exact admin flag counts — "0" is a normal session', () => {
    localStorage.setItem('isAdmin', '0');
    expect(canLoadPageData('canceled')).toBe(false);
  });
});
