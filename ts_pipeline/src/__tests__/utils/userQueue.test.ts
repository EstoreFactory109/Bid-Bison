import { describe, expect, it } from 'vitest';
import { ProfileBackoff, PROFILE_BACKOFF_MAX_MS, UserQueue } from '../../utils/userQueue';
import { Semaphore, mapLimited } from '../../utils/semaphore';

const u = (id: number) => ({ id, db_name: `db_${id}` });

describe('UserQueue', () => {
  it('gives each due user to one slot at a time, longest waiting first', () => {
    const q = new UserQueue();
    q.refresh([u(1), u(2)], 1000);
    expect(q.take(1000)?.id).toBe(1);
    expect(q.take(1000)?.id).toBe(2);
    expect(q.take(1000)).toBeNull();
    q.release(1, 5000);
    expect(q.take(4999)).toBeNull();
    expect(q.take(5000)?.id).toBe(1);
  });

  it('drops a user with nothing pending, and one no longer listed once released', () => {
    const q = new UserQueue();
    q.refresh([u(1), u(2)], 0);
    q.take(0);
    q.refresh([u(2)], 10);
    expect(q.size).toBe(2);
    q.release(1, 100);
    expect(q.size).toBe(1);
    q.release(2, 100, true);
    expect(q.size).toBe(0);
  });

  it('keeps a known user\'s due time on refresh and adds new users as due now', () => {
    const q = new UserQueue();
    q.refresh([u(1)], 0);
    q.release(1, 9000);
    q.refresh([u(1), u(3)], 100);
    expect(q.take(100)?.id).toBe(3);
    expect(q.msUntilNextDue(100)).toBe(8900);
  });
});

describe('ProfileBackoff', () => {
  it('waits a minute after a 429, doubling up to 15 minutes, cleared by success', () => {
    const b = new ProfileBackoff();
    b.throttled('p', 0);
    expect(b.waiting('p', 59_999)).toBe(true);
    expect(b.waiting('p', 60_000)).toBe(false);
    b.throttled('p', 60_000);
    expect(b.waiting('p', 179_999)).toBe(true);
    for (let i = 0; i < 10; i++) b.throttled('p', 0);
    expect(b.waiting('p', PROFILE_BACKOFF_MAX_MS - 1)).toBe(true);
    expect(b.waiting('p', PROFILE_BACKOFF_MAX_MS)).toBe(false);
    b.ok('p');
    expect(b.waiting('p', 0)).toBe(false);
  });
});

describe('Semaphore and mapLimited', () => {
  it('never runs more than the limit at once', async () => {
    const s = new Semaphore(3);
    let now = 0, peak = 0;
    await Promise.all(Array.from({ length: 10 }, () => s.run(async () => {
      now++; peak = Math.max(peak, now);
      await new Promise((r) => setTimeout(r, 5));
      now--;
    })));
    expect(peak).toBe(3);
  });

  it('runs every item, keeps order, and returns a failure in place', async () => {
    const out = await mapLimited([1, 2, 3, 4], 2, async (n) => {
      if (n === 3) throw new Error('boom');
      return n * 10;
    });
    expect(out[0]).toBe(10);
    expect(out[2]).toBeInstanceOf(Error);
    expect(out[3]).toBe(40);
  });
});
