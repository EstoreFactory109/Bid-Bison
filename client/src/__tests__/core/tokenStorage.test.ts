/**
 * Tests for core/auth/tokenStorage.
 *
 * `getAuthToken` DECIDES WHICH TOKEN EVERY REQUEST CARRIES
 * The axios interceptor calls it on every single request, so its truth table is
 * the app's effective identity resolution. Agency users (type 2) act as their
 * selected client via `sub_user_token`; everyone else uses the main `token`. The
 * full userType × tokenType matrix is asserted below because a wrong branch does
 * not error — it silently sends the wrong account's token, and the API answers
 * with someone else's data.
 *
 * TWO THINGS ABOUT clearSession WORTH KNOWING
 *   1. It calls `safeLocal.clear()`, wiping ALL of localStorage — not just the
 *      app's own keys. Fine while the app owns the origin; it would destroy a
 *      co-hosted app's state.
 *   2. It calls `sessionStorage.removeItem` DIRECTLY rather than through
 *      `safeSession`, so it is the one unguarded storage access in a file whose
 *      entire purpose is guarding them. In Safari private browsing that throws
 *      mid-logout, leaving cookies cleared but localStorage intact.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearSession,
  getAuthToken,
  getTempToken,
  getUserData,
  getUserId,
  hasAuthToken,
  setAuthToken,
  setSubUserToken,
  setTempToken,
} from '../../core/auth/tokenStorage';
import { safeCookie, safeLocal } from '../../core/storage/safeStorage';
import { STORAGE_KEYS } from '../../core/storage/storageKeys';

/** Seed the session state a real logged-in user would have. */
const seed = (opts: {
  userType?: string;
  tokenType?: string;
  token?: string;
  subToken?: string;
}) => {
  if (opts.userType !== undefined) safeLocal.set(STORAGE_KEYS.USER_TYPE, opts.userType);
  if (opts.tokenType !== undefined) safeLocal.set(STORAGE_KEYS.TOKEN_TYPE, opts.tokenType);
  if (opts.token !== undefined) safeCookie.set(STORAGE_KEYS.TOKEN, opts.token);
  if (opts.subToken !== undefined) safeCookie.set(STORAGE_KEYS.SUB_USER_TOKEN, opts.subToken);
};

describe('getAuthToken — the userType × tokenType truth table', () => {
  beforeEach(() => {
    seed({ token: 'MAIN', subToken: 'SUB' });
  });

  it.each([
    ['1', undefined, 'MAIN', 'admin uses the main token'],
    ['1', 'main_token', 'MAIN', 'admin ignores tokenType'],
    ['1', 'anything', 'MAIN', 'admin ignores tokenType'],
    ['3', undefined, 'MAIN', 'seller uses the main token'],
    ['4', undefined, 'MAIN', 'organization uses the main token'],
    ['2', 'main_token', 'MAIN', 'agency acting as itself uses the main token'],
    ['2', undefined, 'SUB', 'agency defaults to the sub-user token'],
    ['2', 'sub_token', 'SUB', 'agency acting as a client uses the sub-user token'],
    ['2', '', 'SUB', 'agency with an empty tokenType uses the sub-user token'],
    [undefined, undefined, 'SUB', 'an unknown userType falls to the sub-token branch'],
    ['99', undefined, 'SUB', 'an unrecognised userType falls to the sub-token branch'],
  ])('userType=%s tokenType=%s → %s (%s)', (userType, tokenType, expected) => {
    if (userType !== undefined) safeLocal.set(STORAGE_KEYS.USER_TYPE, userType);
    if (tokenType !== undefined) safeLocal.set(STORAGE_KEYS.TOKEN_TYPE, tokenType);

    expect(getAuthToken().token).toBe(expected);
  });

  it('the sub-token branch FALLS BACK to the main token when no sub-token is set', () => {
    // An agency that has not switched into a client yet. Without the fallback
    // every agency request would go out unauthenticated.
    safeCookie.remove(STORAGE_KEYS.SUB_USER_TOKEN);
    seed({ userType: '2' });
    expect(getAuthToken().token).toBe('MAIN');
  });

  it('returns null when neither cookie is present', () => {
    safeCookie.remove(STORAGE_KEYS.TOKEN);
    safeCookie.remove(STORAGE_KEYS.SUB_USER_TOKEN);
    seed({ userType: '2' });
    expect(getAuthToken().token).toBeNull();
  });

  it('an admin with only a sub-token still gets null, not the sub-token', () => {
    // The main-token branch does NOT fall back. Correct: an admin has no
    // business sending a client's token.
    safeCookie.remove(STORAGE_KEYS.TOKEN);
    seed({ userType: '1' });
    expect(getAuthToken().token).toBeNull();
  });

  it('reports userType and tokenType alongside the token', () => {
    seed({ userType: '2', tokenType: 'main_token' });
    expect(getAuthToken()).toEqual({
      userType: '2',
      tokenType: 'main_token',
      token: 'MAIN',
    });
  });

  it('is case- and type-sensitive about userType — the numbers are STRINGS', () => {
    // localStorage only holds strings, and the comparison is `=== "1"`. A
    // caller that stored a number would round-trip to "1" anyway, but a value
    // like " 1 " would take the sub-token branch.
    seed({ userType: ' 1 ' });
    expect(getAuthToken().token).toBe('SUB');
  });

  it('tokenType is matched exactly — "main" is not "main_token"', () => {
    seed({ userType: '2', tokenType: 'main' });
    expect(getAuthToken().token).toBe('SUB');
  });
});

describe('hasAuthToken', () => {
  it('is true when the main token cookie is present', () => {
    safeCookie.set(STORAGE_KEYS.TOKEN, 'abc');
    expect(hasAuthToken()).toBe(true);
  });

  it('is false when it is absent', () => {
    expect(hasAuthToken()).toBe(false);
  });

  it('reads ONLY the main token — a sub-token alone is not a session', () => {
    // The auth guard uses this to decide whether to redirect to /sign-in. An
    // agency always has a main token, so keying on it is correct; keying on
    // either would let a stale sub-token pass as a live session.
    safeCookie.set(STORAGE_KEYS.SUB_USER_TOKEN, 'sub');
    expect(hasAuthToken()).toBe(false);
  });

  it('is unaffected by localStorage state', () => {
    safeLocal.set(STORAGE_KEYS.USER_TYPE, '2');
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 1 });
    expect(hasAuthToken()).toBe(false);
  });
});

describe('writers', () => {
  it('setAuthToken stores the main token where getAuthToken reads it', () => {
    setAuthToken('written');
    safeLocal.set(STORAGE_KEYS.USER_TYPE, '3');
    expect(getAuthToken().token).toBe('written');
    expect(hasAuthToken()).toBe(true);
  });

  it('setSubUserToken stores a truthy token', () => {
    setSubUserToken('sub-written');
    seed({ userType: '2' });
    expect(getAuthToken().token).toBe('sub-written');
  });

  it('setSubUserToken REMOVES the cookie for a falsy value', () => {
    // How "switch back to the agency itself" is expressed. Storing the empty
    // string instead would leave the agency sending an empty bearer token.
    setSubUserToken('sub');
    setAuthToken('MAIN');
    seed({ userType: '2' });
    expect(getAuthToken().token).toBe('sub');

    for (const falsy of [null, undefined, '']) {
      setSubUserToken('sub');
      setSubUserToken(falsy);
      expect(getAuthToken().token, String(falsy)).toBe('MAIN');
    }
  });

  it('setTempToken and getTempToken round-trip', () => {
    setTempToken('temp-abc');
    expect(getTempToken()).toBe('temp-abc');
  });

  it('getTempToken is null when unset', () => {
    expect(getTempToken()).toBeNull();
  });

  it('the three token cookies are independent', () => {
    setAuthToken('A');
    setSubUserToken('B');
    setTempToken('C');

    expect(safeCookie.get(STORAGE_KEYS.TOKEN)).toBe('A');
    expect(safeCookie.get(STORAGE_KEYS.SUB_USER_TOKEN)).toBe('B');
    expect(safeCookie.get(STORAGE_KEYS.TEMP_USER_TOKEN)).toBe('C');
  });
});

describe('getUserData / getUserId', () => {
  it('parses the stored user_data JSON', () => {
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 42, name: 'Alice' });
    expect(getUserData()).toEqual({ id: 42, name: 'Alice' });
  });

  it('returns null when nothing is stored', () => {
    expect(getUserData()).toBeNull();
    expect(getUserId()).toBeNull();
  });

  it('returns null for malformed stored JSON rather than throwing', () => {
    safeLocal.set(STORAGE_KEYS.USER_DATA, '{not json');
    expect(getUserData()).toBeNull();
    expect(getUserId()).toBeNull();
  });

  it('extracts the id', () => {
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 42 });
    expect(getUserId()).toBe(42);
  });

  it('preserves a string id as a string — no coercion', () => {
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: '42' });
    expect(getUserId()).toBe('42');
  });

  it('returns null when user_data exists but has no id', () => {
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { name: 'Alice' });
    expect(getUserId()).toBeNull();
  });

  it('returns null for a stored id of null', () => {
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: null });
    expect(getUserId()).toBeNull();
  });

  it('GAP: an id of 0 becomes null, because the fallback uses `??` on an already-null value', () => {
    // `(...)?.id as ... ?? null` — `0 ?? null` is 0, so 0 actually survives.
    // Asserted to pin which it is, since a truthiness fallback would differ.
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 0 });
    expect(getUserId()).toBe(0);
  });
});

describe('clearSession', () => {
  const seedFullSession = () => {
    setAuthToken('MAIN');
    setSubUserToken('SUB');
    setTempToken('TEMP');
    safeLocal.set(STORAGE_KEYS.USER_TYPE, '2');
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 42 });
    safeLocal.set(STORAGE_KEYS.SELECTED_SUB_USER, 'client-1');
    sessionStorage.setItem('onboarding_credentials_ok', '1');
  };

  it('removes all three auth cookies', () => {
    seedFullSession();
    clearSession();

    expect(safeCookie.get(STORAGE_KEYS.TOKEN)).toBeNull();
    expect(safeCookie.get(STORAGE_KEYS.SUB_USER_TOKEN)).toBeNull();
    expect(safeCookie.get(STORAGE_KEYS.TEMP_USER_TOKEN)).toBeNull();
    expect(hasAuthToken()).toBe(false);
  });

  it('clears the localStorage session data', () => {
    seedFullSession();
    clearSession();

    expect(safeLocal.get(STORAGE_KEYS.USER_TYPE)).toBeNull();
    expect(getUserData()).toBeNull();
    expect(safeLocal.get(STORAGE_KEYS.SELECTED_SUB_USER)).toBeNull();
  });

  it('clears the onboarding sessionStorage cache, so the next login re-checks', () => {
    seedFullSession();
    clearSession();
    expect(sessionStorage.getItem('onboarding_credentials_ok')).toBeNull();
  });

  it('wipes ALL of localStorage, not just the app\'s own keys', () => {
    // `safeLocal.clear()`. Fine while this app owns the origin, but it would
    // destroy a co-hosted app's state — worth knowing before anything else is
    // served from the same domain.
    safeLocal.set('unrelated-third-party-key', 'value');
    clearSession();
    expect(safeLocal.get('unrelated-third-party-key')).toBeNull();
  });

  it('is idempotent — logging out twice is harmless', () => {
    seedFullSession();
    clearSession();
    expect(() => clearSession()).not.toThrow();
    expect(hasAuthToken()).toBe(false);
  });

  it('works from a clean state', () => {
    expect(() => clearSession()).not.toThrow();
  });

  it('GAP: THROWS when sessionStorage is unavailable, unlike the rest of the file', () => {
    // The one unguarded access: `sessionStorage.removeItem(...)` rather than
    // `safeSession.remove(...)`. In Safari private browsing this throws
    // mid-logout — after the cookies are cleared but before the caller's
    // redirect — leaving a half-logged-out state.
    //
    // Pinned as current behaviour. The one-line fix is to route it through
    // safeSession like every other access in this module.
    seedFullSession();
    const original = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      value: {
        removeItem: () => {
          throw new DOMException('The operation is insecure.', 'SecurityError');
        },
      },
    });

    try {
      expect(() => clearSession()).toThrow();
      // The cookies WERE cleared first, so the failure is partial, not total.
      expect(safeCookie.get(STORAGE_KEYS.TOKEN)).toBeNull();
    } finally {
      if (original) Object.defineProperty(window, 'sessionStorage', original);
    }
  });
});

describe('STORAGE_KEYS', () => {
  it('every key is unique, so two concerns cannot share a slot', () => {
    const values = Object.values(STORAGE_KEYS);
    expect(new Set(values).size).toBe(values.length);
  });

  it('the three token keys are distinct', () => {
    expect(
      new Set([STORAGE_KEYS.TOKEN, STORAGE_KEYS.SUB_USER_TOKEN, STORAGE_KEYS.TEMP_USER_TOKEN]).size,
    ).toBe(3);
  });

  it('no token key is a prefix of another, which the cookie read relies on', () => {
    // safeCookie.get anchors on `name=`, so a prefix would not actually
    // collide — but keeping them non-prefixing means the raw document.cookie
    // string is also unambiguous to a human reading it.
    const keys = [STORAGE_KEYS.TOKEN, STORAGE_KEYS.SUB_USER_TOKEN, STORAGE_KEYS.TEMP_USER_TOKEN];
    for (const a of keys) {
      for (const b of keys) {
        if (a !== b) expect(a.startsWith(b)).toBe(false);
      }
    }
  });
});

describe("withAgencyToken", () => {
  it("sends the call with the agency's own token and puts the token type back after", async () => {
    const { withAgencyToken } = await import("../../core/auth/tokenStorage");
    localStorage.setItem("token_type", "");
    const seen = await withAgencyToken(async () => localStorage.getItem("token_type"));
    expect(seen).toBe("main_token");
    expect(localStorage.getItem("token_type")).toBe("");
  });

  it("puts it back when the call fails", async () => {
    const { withAgencyToken } = await import("../../core/auth/tokenStorage");
    localStorage.setItem("token_type", "sub");
    await expect(withAgencyToken(async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(localStorage.getItem("token_type")).toBe("sub");
  });
});
