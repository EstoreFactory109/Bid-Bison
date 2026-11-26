/**
 * The queue loop's list of users with report work: each has the time it is due next, and is
 * held by at most one worker slot at a time. Pure (no I/O), for the tests.
 */
export interface QueueUser {
  id: number;
  db_name: string;
  hostname?: string | null;
  username?: string | null;
  password?: string | null;
}

interface Entry {
  user: QueueUser;
  /** Epoch ms the user is due next. */
  dueAt: number;
  busy: boolean;
  /** Still in the latest list from the master DB (a busy user is dropped on release). */
  listed: boolean;
}

export class UserQueue {
  private readonly entries = new Map<number, Entry>();

  /**
   * Brings the queue in line with the master DB's list of users with pending work: new users
   * are due now, known ones keep their due time, users no longer listed are dropped (a busy
   * one when its slot releases it).
   */
  refresh(users: readonly QueueUser[], now: number): void {
    const ids = new Set(users.map((u) => u.id));
    for (const u of users) {
      const e = this.entries.get(u.id);
      if (e) { e.user = u; e.listed = true; }
      else this.entries.set(u.id, { user: u, dueAt: now, busy: false, listed: true });
    }
    for (const [id, e] of this.entries) {
      if (ids.has(id)) continue;
      if (e.busy) e.listed = false;
      else this.entries.delete(id);
    }
  }

  /** The due user waiting longest, now held by the caller; null when none is due. */
  take(now: number): QueueUser | null {
    let best: Entry | null = null;
    for (const e of this.entries.values()) {
      if (e.busy || e.dueAt > now) continue;
      if (!best || e.dueAt < best.dueAt) best = e;
    }
    if (!best) return null;
    best.busy = true;
    return best.user;
  }

  /** Hands a user back, due again at `dueAt`; `done` (nothing pending) drops it. */
  release(userId: number, dueAt: number, done = false): void {
    const e = this.entries.get(userId);
    if (!e) return;
    if (done || !e.listed) { this.entries.delete(userId); return; }
    e.busy = false;
    e.dueAt = dueAt;
  }

  /** Ms until the next user is due (0 = one is due now); null when nobody waits. */
  msUntilNextDue(now: number): number | null {
    let min: number | null = null;
    for (const e of this.entries.values()) {
      if (e.busy) continue;
      const wait = Math.max(0, e.dueAt - now);
      if (min === null || wait < min) min = wait;
    }
    return min;
  }

  get size(): number { return this.entries.size; }
  get busyCount(): number { let n = 0; for (const e of this.entries.values()) if (e.busy) n++; return n; }
}

/**
 * Per Ads profile backoff after Amazon's 429: first 1 minute, doubling to 15 minutes,
 * cleared by the next accepted request. Pure, for the tests.
 */
export const PROFILE_BACKOFF_MIN_MS = 60_000;
export const PROFILE_BACKOFF_MAX_MS = 15 * 60_000;

export class ProfileBackoff {
  private readonly state = new Map<string, { until: number; ms: number }>();

  throttled(profileId: string, now: number): void {
    const prev = this.state.get(profileId);
    const ms = prev ? Math.min(PROFILE_BACKOFF_MAX_MS, prev.ms * 2) : PROFILE_BACKOFF_MIN_MS;
    this.state.set(profileId, { until: now + ms, ms });
  }

  ok(profileId: string): void {
    this.state.delete(profileId);
  }

  /** True while the profile must wait. */
  waiting(profileId: string, now: number): boolean {
    const s = this.state.get(profileId);
    return !!s && s.until > now;
  }
}
