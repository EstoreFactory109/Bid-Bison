import { afterEach, describe, expect, it, vi } from 'vitest';
import { TtlCache, noteIncomplete } from '../../utils/memory-cache.util.js';

afterEach(() => { vi.useRealTimers(); });

describe('TtlCache', () => {
  it('serves a stored value until the TTL, then loads again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(0);
    const cache = new TtlCache<number>({ ttlMs: 1000, maxEntries: 10 });
    const load = vi.fn(async () => 1);
    expect(await cache.getOrLoad('k', load)).toBe(1);
    vi.setSystemTime(999);
    expect(await cache.getOrLoad('k', load)).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
    vi.setSystemTime(1000);
    await cache.getOrLoad('k', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('runs concurrent loads of one key once', async () => {
    const cache = new TtlCache<number>({ ttlMs: 1000, maxEntries: 10 });
    let release!: (n: number) => void;
    const load = vi.fn(() => new Promise<number>((r) => { release = r; }));
    const a = cache.getOrLoad('k', load);
    const b = cache.getOrLoad('k', load);
    release(7);
    expect(await Promise.all([a, b])).toEqual([7, 7]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('keeps nothing when the load throws', async () => {
    const cache = new TtlCache<number>({ ttlMs: 1000, maxEntries: 10 });
    await expect(cache.getOrLoad('k', async () => { throw new Error('db down'); })).rejects.toThrow('db down');
    expect(cache.get('k')).toBeUndefined();
    expect(await cache.getOrLoad('k', async () => 2)).toBe(2);
  });

  it('keeps nothing when the load was incomplete, and tells the enclosing load', async () => {
    const outer = new TtlCache<number>({ ttlMs: 1000, maxEntries: 10 });
    const inner = new TtlCache<number>({ ttlMs: 1000, maxEntries: 10 });
    const value = await outer.getOrLoad('o', async () => {
      const part = await inner.getOrLoad('i', async () => { noteIncomplete(); return 0; });
      return part + 1;
    });
    expect(value).toBe(1);
    expect(inner.get('i')).toBeUndefined();
    expect(outer.get('o')).toBeUndefined();
  });

  it('tells a caller that joined an incomplete load', async () => {
    const shared = new TtlCache<number>({ ttlMs: 1000, maxEntries: 10 });
    const outer = new TtlCache<number>({ ttlMs: 1000, maxEntries: 10 });
    let release!: () => void;
    const first = shared.getOrLoad('s', async () => {
      await new Promise<void>((r) => { release = r; });
      noteIncomplete();
      return 0;
    });
    const second = outer.getOrLoad('o', () => shared.getOrLoad('s', async () => 5));
    release();
    expect(await first).toBe(0);
    expect(await second).toBe(0);
    expect(outer.get('o')).toBeUndefined();
  });

  it('evicts the least recently used entry past maxEntries', () => {
    const cache = new TtlCache<number>({ ttlMs: 1000, maxEntries: 2 });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.get('a');
    cache.set('c', 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
  });

  it('noteIncomplete outside a load does nothing', () => {
    expect(() => noteIncomplete()).not.toThrow();
  });
});
