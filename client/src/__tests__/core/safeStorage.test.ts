/**
 * Tests for core/storage/safeStorage — every browser-storage access in the app.
 *
 * WHY EVERY ACCESSOR IS WRAPPED
 * `localStorage.getItem` THROWS in Safari private browsing and when a user
 * blocks site data; `setItem` throws on quota exhaustion. An unguarded read
 * anywhere in the boot path would white-screen the app for those users. Each
 * accessor swallows and degrades — reads to null, writes to a no-op — and the
 * throwing cases below are the reason the wrapper exists at all.
 *
 * TOKENS LIVE IN COOKIES, NOT localStorage
 * The cookie helpers exist so an injected third-party script cannot read the
 * auth token out of localStorage. `SameSite=Strict` and `Path=/` are always set;
 * `Secure` is added only on HTTPS, because a Secure cookie is silently dropped
 * on http://localhost and would break local development.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { safeCookie, safeLocal, safeSession } from '../../core/storage/safeStorage';

/** Replace a storage object with one whose every method throws. */
const breakStorage = (name: 'localStorage' | 'sessionStorage') => {
  const thrower = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };
  const original = Object.getOwnPropertyDescriptor(window, name);
  Object.defineProperty(window, name, {
    configurable: true,
    value: {
      getItem: thrower,
      setItem: thrower,
      removeItem: thrower,
      clear: thrower,
    },
  });
  return () => {
    if (original) Object.defineProperty(window, name, original);
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  ['safeLocal', safeLocal, 'localStorage'] as const,
  ['safeSession', safeSession, 'sessionStorage'] as const,
])('%s', (_label, store, storageName) => {
  it('round-trips a string', () => {
    store.set('k', 'v');
    expect(store.get('k')).toBe('v');
  });

  it('returns null for a missing key', () => {
    expect(store.get('nope')).toBeNull();
  });

  it('round-trips JSON', () => {
    store.setJson('k', { a: 1, b: [2, 3] });
    expect(store.getJson('k')).toEqual({ a: 1, b: [2, 3] });
  });

  it('getJson returns null for a missing key', () => {
    expect(store.getJson('nope')).toBeNull();
  });

  it('getJson returns null for MALFORMED JSON rather than throwing', () => {
    // The realistic case: a half-written value, or a key another script set.
    store.set('k', '{not json');
    expect(store.getJson('k')).toBeNull();
  });

  it('getJson returns null for the literal string "undefined"', () => {
    // What `JSON.stringify(undefined)` leaves behind if a caller stored it via
    // setItem directly — JSON.parse throws on it.
    store.set('k', 'undefined');
    expect(store.getJson('k')).toBeNull();
  });

  it('getJson handles a stored JSON null, empty string and 0', () => {
    store.setJson('a', null);
    expect(store.getJson('a')).toBeNull();

    store.set('b', '');
    // `raw ? parse : null` — an empty string is falsy, so it short-circuits.
    expect(store.getJson('b')).toBeNull();

    store.setJson('c', 0);
    expect(store.getJson('c')).toBe(0);
  });

  it('removes a key', () => {
    store.set('k', 'v');
    store.remove('k');
    expect(store.get('k')).toBeNull();
  });

  it('clears everything', () => {
    store.set('a', '1');
    store.set('b', '2');
    store.clear();
    expect(store.get('a')).toBeNull();
    expect(store.get('b')).toBeNull();
  });

  it('overwrites an existing value', () => {
    store.set('k', 'first');
    store.set('k', 'second');
    expect(store.get('k')).toBe('second');
  });

  describe('when storage throws (private mode / blocked site data)', () => {
    it('get returns null instead of throwing', () => {
      const restore = breakStorage(storageName);
      try {
        expect(() => store.get('k')).not.toThrow();
        expect(store.get('k')).toBeNull();
      } finally {
        restore();
      }
    });

    it('getJson returns null instead of throwing', () => {
      const restore = breakStorage(storageName);
      try {
        expect(store.getJson('k')).toBeNull();
      } finally {
        restore();
      }
    });

    it('set, setJson, remove and clear are silent no-ops', () => {
      const restore = breakStorage(storageName);
      try {
        expect(() => store.set('k', 'v')).not.toThrow();
        expect(() => store.setJson('k', { a: 1 })).not.toThrow();
        expect(() => store.remove('k')).not.toThrow();
        expect(() => store.clear()).not.toThrow();
      } finally {
        restore();
      }
    });
  });
});

describe('safeLocal and safeSession are separate stores', () => {
  it('a key written to one is not visible in the other', () => {
    safeLocal.set('shared', 'from-local');
    safeSession.set('shared', 'from-session');

    expect(safeLocal.get('shared')).toBe('from-local');
    expect(safeSession.get('shared')).toBe('from-session');
  });

  it('clearing one does not clear the other', () => {
    safeLocal.set('k', 'v');
    safeSession.set('k', 'v');

    safeLocal.clear();
    expect(safeLocal.get('k')).toBeNull();
    expect(safeSession.get('k')).toBe('v');
  });
});

describe('safeCookie', () => {
  it('round-trips a value', () => {
    safeCookie.set('token', 'abc123');
    expect(safeCookie.get('token')).toBe('abc123');
  });

  it('returns null for a missing cookie', () => {
    expect(safeCookie.get('nope')).toBeNull();
  });

  it('URL-encodes and decodes the value transparently', () => {
    // A JWT contains dots and can contain characters that would break the
    // cookie grammar; encoding is what makes it safe to store raw.
    const value = 'a b;c=d,e';
    safeCookie.set('k', value);
    expect(safeCookie.get('k')).toBe(value);
  });

  it('round-trips a realistic JWT', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6IjQyIiwiZW1haWwiOiJhQGIuY28ifQ.abc-_123';
    safeCookie.set('token', jwt);
    expect(safeCookie.get('token')).toBe(jwt);
  });

  it('round-trips a value containing unicode', () => {
    safeCookie.set('k', 'পাসওয়ার্ড🔐');
    expect(safeCookie.get('k')).toBe('পাসওয়ার্ড🔐');
  });

  it('overwrites an existing cookie', () => {
    safeCookie.set('k', 'first');
    safeCookie.set('k', 'second');
    expect(safeCookie.get('k')).toBe('second');
  });

  it('removes a cookie', () => {
    safeCookie.set('k', 'v');
    safeCookie.remove('k');
    expect(safeCookie.get('k')).toBeNull();
  });

  it('removing a cookie that does not exist is harmless', () => {
    expect(() => safeCookie.remove('nope')).not.toThrow();
    expect(safeCookie.get('nope')).toBeNull();
  });

  it('keeps cookies with different names independent', () => {
    safeCookie.set('token', 'main');
    safeCookie.set('sub_user_token', 'sub');

    expect(safeCookie.get('token')).toBe('main');
    expect(safeCookie.get('sub_user_token')).toBe('sub');

    safeCookie.remove('token');
    expect(safeCookie.get('token')).toBeNull();
    expect(safeCookie.get('sub_user_token')).toBe('sub');
  });

  it('does NOT match a cookie whose name merely CONTAINS the requested one', () => {
    // The read regex is anchored with `(?:^|; )` and `=`, so a longer name
    // cannot be mistaken for a shorter one. Without that anchor, asking for
    // `token` would match `sub_user_token`.
    safeCookie.set('sub_user_token', 'sub');
    expect(safeCookie.get('token')).toBeNull();
  });

  it('sets Path=/ and SameSite=Strict', () => {
    // jsdom does not expose attributes through document.cookie, so this reads
    // the write itself — the attributes are what scope the cookie to the whole
    // app and keep it off cross-site requests.
    const spy = vi.spyOn(document, 'cookie', 'set');
    safeCookie.set('k', 'v');

    const written = String(spy.mock.calls[0]?.[0]);
    expect(written).toContain('Path=/');
    expect(written).toContain('SameSite=Strict');
    spy.mockRestore();
  });

  it('omits Secure on http, so local development works', () => {
    // A Secure cookie is silently dropped on http://localhost — adding it
    // unconditionally would log every developer out on every navigation.
    const spy = vi.spyOn(document, 'cookie', 'set');
    safeCookie.set('k', 'v');

    expect(String(spy.mock.calls[0]?.[0])).not.toContain('Secure');
    spy.mockRestore();
  });

  it('defaults to a 7-day expiry, matching the JWT lifetime', () => {
    const spy = vi.spyOn(document, 'cookie', 'set');
    safeCookie.set('k', 'v');

    const written = String(spy.mock.calls[0]?.[0]);
    const expires = written.match(/expires=([^;]+)/)?.[1];
    const days = (new Date(expires!).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
    spy.mockRestore();
  });

  it('honours a custom expiry', () => {
    const spy = vi.spyOn(document, 'cookie', 'set');
    safeCookie.set('k', 'v', 1);

    const expires = String(spy.mock.calls[0]?.[0]).match(/expires=([^;]+)/)?.[1];
    const days = (new Date(expires!).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(0.9);
    expect(days).toBeLessThan(1.1);
    spy.mockRestore();
  });

  it('remove sets an expiry in the past', () => {
    const spy = vi.spyOn(document, 'cookie', 'set');
    safeCookie.remove('k');

    expect(String(spy.mock.calls[0]?.[0])).toContain('expires=Thu, 01 Jan 1970 00:00:00 GMT');
    spy.mockRestore();
  });

  it('returns null instead of throwing when document.cookie throws', () => {
    const spy = vi.spyOn(document, 'cookie', 'get').mockImplementation(() => {
      throw new Error('blocked');
    });
    try {
      expect(() => safeCookie.get('k')).not.toThrow();
      expect(safeCookie.get('k')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('set and remove are silent no-ops when document.cookie throws', () => {
    const spy = vi.spyOn(document, 'cookie', 'set').mockImplementation(() => {
      throw new Error('blocked');
    });
    try {
      expect(() => safeCookie.set('k', 'v')).not.toThrow();
      expect(() => safeCookie.remove('k')).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  it('GAP: a cookie NAME containing regex metacharacters breaks the read', () => {
    // The read builds `new RegExp('(?:^|; )' + encodeURIComponent(name) + '=...')`.
    // encodeURIComponent does NOT escape ( ) ! ' * - . _ ~, so a name with
    // parentheses produces a regex with an unintended capture group and the
    // lookup fails — the value is written but never readable.
    //
    // Not reachable today: every name comes from the fixed STORAGE_KEYS list.
    // Pinned so a future dynamic cookie name is not assumed safe.
    safeCookie.set('we(ird)', 'value');
    expect(safeCookie.get('we(ird)')).toBeNull();
    // The cookie really was written — only the read is broken.
    expect(document.cookie).toContain('value');
  });

  it('GAP: a value that is not valid percent-encoding reads as null', () => {
    // `decodeURIComponent` throws on a bare '%', and the catch returns null. A
    // cookie set by another script (or an older app version) could trip this.
    document.cookie = 'legacy=100%; Path=/';
    expect(safeCookie.get('legacy')).toBeNull();
  });
});
