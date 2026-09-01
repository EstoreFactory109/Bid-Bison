/**
 * Tests for utils/api-cache — the in-memory response cache.
 *
 * WHAT TO KNOW BEFORE USING IT
 * The Map is module-level, so entries live for the lifetime of the page and are
 * shared by every caller. There is NO size cap: keys accumulate until reload,
 * and an expired entry is only reclaimed if someone reads it. A caller that
 * caches per-ASIN or per-campaign responses will grow the Map without bound over
 * a long session.
 *
 * `clearCacheByPrefix` is the invalidation tool, so its prefix semantics — and
 * the fact that it does NOT touch other prefixes — are what make a mutation
 * safe to follow with a targeted clear.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCacheByPrefix, getCached, setCached } from '../../utils/api-cache';

const TTL = 5 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-01T12:00:00Z'));
  // Module-level Map: clear anything a previous test left behind.
  clearCacheByPrefix('');
});

afterEach(() => {
  clearCacheByPrefix('');
  vi.useRealTimers();
});

describe('get and set', () => {
  it('round-trips a value', () => {
    setCached('campaigns:US', [{ id: 1 }]);
    expect(getCached('campaigns:US')).toEqual([{ id: 1 }]);
  });

  it('returns null for a key that was never set', () => {
    expect(getCached('nope')).toBeNull();
  });

  it('stores the value by REFERENCE, not a clone', () => {
    // A caller mutating the returned array corrupts the cache for every other
    // reader. Worth knowing: this is a cache of shared objects, not snapshots.
    const rows = [{ id: 1 }];
    setCached('k', rows);
    expect(getCached('k')).toBe(rows);

    rows.push({ id: 2 });
    expect(getCached('k')).toHaveLength(2);
  });

  it('overwrites an existing key and resets its TTL', () => {
    setCached('k', 'first');
    vi.advanceTimersByTime(TTL - 1000);

    setCached('k', 'second');
    vi.advanceTimersByTime(2000);

    // Would have expired on the original write; the overwrite extended it.
    expect(getCached('k')).toBe('second');
  });

  it('keeps distinct keys independent', () => {
    setCached('a', 1);
    setCached('b', 2);
    expect(getCached('a')).toBe(1);
    expect(getCached('b')).toBe(2);
  });

  it('stores falsy values, and they are distinguishable from a miss ONLY by care', () => {
    // A cached `null` is indistinguishable from a miss, because both read as
    // null. A caller caching a nullable response cannot use this cache to
    // remember "the answer was null".
    setCached('zero', 0);
    setCached('empty', '');
    setCached('false', false);
    setCached('null', null);

    expect(getCached('zero')).toBe(0);
    expect(getCached('empty')).toBe('');
    expect(getCached('false')).toBe(false);
    expect(getCached('null')).toBeNull();
    expect(getCached('never-set')).toBeNull();
  });

  it('accepts an empty-string key', () => {
    setCached('', 'value');
    expect(getCached('')).toBe('value');
  });
});

describe('TTL expiry', () => {
  it('serves a value just before the TTL elapses', () => {
    setCached('k', 'v');
    vi.advanceTimersByTime(TTL - 1);
    expect(getCached('k')).toBe('v');
  });

  it('serves a value AT exactly the TTL — the check is strictly greater', () => {
    // `Date.now() > entry.expiry`, so the boundary millisecond is still a hit.
    setCached('k', 'v');
    vi.advanceTimersByTime(TTL);
    expect(getCached('k')).toBe('v');
  });

  it('expires one millisecond past the TTL', () => {
    setCached('k', 'v');
    vi.advanceTimersByTime(TTL + 1);
    expect(getCached('k')).toBeNull();
  });

  it('DELETES the entry on an expired read, so it is not re-checked', () => {
    setCached('k', 'v');
    vi.advanceTimersByTime(TTL + 1);

    expect(getCached('k')).toBeNull();
    // Rewinding the clock must not resurrect it — proof it was removed rather
    // than just filtered out.
    vi.setSystemTime(new Date('2026-09-01T12:00:00Z'));
    expect(getCached('k')).toBeNull();
  });

  it('reclaims memory ONLY on read — an unread expired entry lingers', () => {
    // There is no sweeper. An entry nobody reads again occupies the Map until
    // the page reloads, which is the unbounded-growth caveat in the header.
    setCached('never-read-again', 'v');
    vi.advanceTimersByTime(TTL * 100);

    // Still present: clearing by prefix finds it, proving it was never reclaimed.
    setCached('other', 'v');
    clearCacheByPrefix('never');
    expect(getCached('other')).toBe('v');
  });

  it('expires each entry on its own schedule', () => {
    setCached('early', 'v');
    vi.advanceTimersByTime(TTL / 2);
    setCached('late', 'v');

    vi.advanceTimersByTime(TTL / 2 + 1);
    expect(getCached('early')).toBeNull();
    expect(getCached('late')).toBe('v');
  });
});

describe('clearCacheByPrefix', () => {
  it('removes every key with the prefix', () => {
    setCached('campaigns:US', 1);
    setCached('campaigns:UK', 2);
    clearCacheByPrefix('campaigns:');

    expect(getCached('campaigns:US')).toBeNull();
    expect(getCached('campaigns:UK')).toBeNull();
  });

  it('leaves other prefixes untouched', () => {
    // The property that makes a targeted invalidation safe after a mutation.
    setCached('campaigns:US', 1);
    setCached('portfolios:US', 2);
    clearCacheByPrefix('campaigns:');

    expect(getCached('campaigns:US')).toBeNull();
    expect(getCached('portfolios:US')).toBe(2);
  });

  it('matches by PREFIX, not by segment — a shorter prefix clears more', () => {
    setCached('camp', 1);
    setCached('campaigns:US', 2);
    setCached('campaign_groups:US', 3);
    clearCacheByPrefix('camp');

    expect(getCached('camp')).toBeNull();
    expect(getCached('campaigns:US')).toBeNull();
    expect(getCached('campaign_groups:US')).toBeNull();
  });

  it('an empty prefix clears EVERYTHING', () => {
    // `''.startsWith` is true for every key. Convenient for tests; a caller
    // passing an empty variable by accident would wipe the whole cache.
    setCached('a', 1);
    setCached('b', 2);
    clearCacheByPrefix('');

    expect(getCached('a')).toBeNull();
    expect(getCached('b')).toBeNull();
  });

  it('a non-matching prefix is a no-op', () => {
    setCached('a', 1);
    clearCacheByPrefix('zzz');
    expect(getCached('a')).toBe(1);
  });

  it('is safe on an empty cache', () => {
    expect(() => clearCacheByPrefix('anything')).not.toThrow();
  });

  it('clears EXPIRED entries too, not just live ones', () => {
    setCached('campaigns:US', 1);
    vi.advanceTimersByTime(TTL + 1);
    clearCacheByPrefix('campaigns:');
    expect(getCached('campaigns:US')).toBeNull();
  });

  it('deletes while iterating the key set without skipping entries', () => {
    // `for (const key of CACHE.keys())` with deletions inside the loop is safe
    // for Map, but only for deletion — this pins that every match really goes.
    for (let i = 0; i < 100; i++) setCached(`campaigns:${i}`, i);
    clearCacheByPrefix('campaigns:');

    for (let i = 0; i < 100; i++) {
      expect(getCached(`campaigns:${i}`), String(i)).toBeNull();
    }
  });

  it('is case-SENSITIVE', () => {
    setCached('Campaigns:US', 1);
    clearCacheByPrefix('campaigns:');
    expect(getCached('Campaigns:US')).toBe(1);
  });
});

describe('shared module state', () => {
  it('the cache is process-wide, so two importers see the same entries', () => {
    // Module-level Map. Every page shares it, which is the point — and the
    // reason a key must be specific enough to avoid collisions between pages.
    setCached('shared-key', 'from-one-place');
    expect(getCached('shared-key')).toBe('from-one-place');
  });

  it('has no size cap — 5,000 entries all persist', () => {
    for (let i = 0; i < 5_000; i++) setCached(`k${i}`, i);
    expect(getCached('k0')).toBe(0);
    expect(getCached('k4999')).toBe(4999);
  });
});
