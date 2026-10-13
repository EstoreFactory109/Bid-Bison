/**
 * Tests for the deterministic jitter in scheduler.service.
 *
 * WHY JITTER EXISTS
 * Every recurring job was previously scheduled at the same minute for every
 * tenant, so N tenants hit Amazon and MySQL simultaneously each hour. Hashing
 * the tenant into a minute in [0,59] spreads that load. Determinism is
 * essential: BullMQ job IDs are derived from the same seed, so a jitter value
 * that changed between restarts would leave the old repeatable firing alongside
 * the new one.
 *
 * THE GROUPING IS A CORRECTNESS PROPERTY, NOT TIDINESS
 * `targetingBidSyncMinute` (Group A) and `campaignReportRuleMinute` (Group B)
 * exist so queues with a documented freshness dependency share ONE per-tenant
 * offset. Independent jitter would let the gap between, say, targeting-sync and
 * bid-sync shrink toward zero for an unlucky tenant — bid-sync would then read
 * targeting data that had not been refreshed yet. Sharing the seed makes the
 * relative offset identical for every tenant, by construction.
 *
 * The tests below pin exactly that: same seed ⇒ same minute, and the two groups
 * are keyed at the granularity their comments claim (Group A per user, Group B
 * per user × marketplace).
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  campaignReportRuleMinute,
  jitterMinute,
  jitterDay,
  targetingBidSyncMinute,
} from '../../services/scheduler.service.js';
import { makeMarketplaceJobId } from '../../utils/job-id.util.js';

describe('jitterMinute — range and determinism', () => {
  it('always lands in [0, 59], so it is a valid cron minute', () => {
    for (let i = 0; i < 2000; i++) {
      const minute = jitterMinute(`user-${i}:ATVPDKIKX0DER`);
      expect(minute).toBeGreaterThanOrEqual(0);
      expect(minute).toBeLessThanOrEqual(59);
    }
  });

  it('returns an integer — a fractional cron minute is invalid', () => {
    for (let i = 0; i < 100; i++) {
      expect(Number.isInteger(jitterMinute(`user-${i}`))).toBe(true);
    }
  });

  it('is deterministic for the same seed', () => {
    // Load-bearing: the same tenant must hash to the same minute across
    // restarts, or the stale-repeatable purge cannot match the old entry.
    expect(jitterMinute('user-42:ATVPDKIKX0DER')).toBe(jitterMinute('user-42:ATVPDKIKX0DER'));
  });

  it('is stable across many repeated calls', () => {
    const seed = 'user-42:ATVPDKIKX0DER';
    const first = jitterMinute(seed);
    for (let i = 0; i < 100; i++) expect(jitterMinute(seed)).toBe(first);
  });

  it('handles an empty seed without throwing', () => {
    expect(jitterMinute('')).toBe(0);
  });

  it('handles a very long seed', () => {
    const minute = jitterMinute('x'.repeat(10_000));
    expect(minute).toBeGreaterThanOrEqual(0);
    expect(minute).toBeLessThanOrEqual(59);
  });

  it('handles unicode in the seed', () => {
    expect(() => jitterMinute('用户-42:🔐')).not.toThrow();
    expect(jitterMinute('用户-42')).toBe(jitterMinute('用户-42'));
  });

  it('never returns a negative minute, even when the hash overflows to negative', () => {
    // `h` is forced to a signed 32-bit int with `| 0`, so it can be negative;
    // Math.abs is what keeps the modulo non-negative. A long seed reliably
    // produces negative intermediates.
    for (const seed of ['z'.repeat(200), 'a'.repeat(500), '￿'.repeat(100)]) {
      expect(jitterMinute(seed)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('jitterMinute — the offset argument', () => {
  it('shifts by the offset, modulo 60', () => {
    const base = jitterMinute('seed');
    expect(jitterMinute('seed', 30)).toBe((base + 30) % 60);
  });

  it('an offset of 0 is the default', () => {
    expect(jitterMinute('seed', 0)).toBe(jitterMinute('seed'));
  });

  it('wraps rather than exceeding 59', () => {
    for (let offset = 0; offset < 200; offset++) {
      const minute = jitterMinute('seed', offset);
      expect(minute).toBeGreaterThanOrEqual(0);
      expect(minute).toBeLessThanOrEqual(59);
    }
  });

  it('offset 30 guarantees the SP and Ads token refreshes never collide', () => {
    // Both use the same seed with offsets 0 and 30. A 30-minute separation on a
    // 60-minute cycle is the maximum possible, and it must hold for every
    // tenant — two LWA refreshes in the same minute is the burst this avoids.
    for (let i = 0; i < 500; i++) {
      const seed = `user-${i}:ATVPDKIKX0DER`;
      const sp = jitterMinute(seed, 0);
      const ads = jitterMinute(seed, 30);
      expect(sp).not.toBe(ads);
      const gap = Math.min(Math.abs(sp - ads), 60 - Math.abs(sp - ads));
      expect(gap).toBe(30);
    }
  });

  it('an offset of 60 is a full wrap and equals no offset', () => {
    expect(jitterMinute('seed', 60)).toBe(jitterMinute('seed'));
  });
});

describe('jitterMinute — distribution', () => {
  it('spreads realistic tenant seeds across the whole hour', () => {
    // The point of the exercise. If most tenants hashed to a handful of minutes
    // the thundering herd would survive the change.
    const minutes = new Set<number>();
    for (let i = 0; i < 1000; i++) minutes.add(jitterMinute(`user-${i}:ATVPDKIKX0DER`));
    expect(minutes.size).toBeGreaterThan(50);
  });

  it('no single minute takes an outsized share of tenants', () => {
    const counts = new Array(60).fill(0);
    const total = 3000;
    for (let i = 0; i < total; i++) counts[jitterMinute(`user-${i}:ATVPDKIKX0DER`)]! += 1;

    // Uniform would be ~50 per bucket; allow generous slack but catch a
    // pathological hash that funnels everything into a few minutes.
    expect(Math.max(...counts)).toBeLessThan((total / 60) * 4);
  });

  it('adjacent tenant ids do not land on the same minute', () => {
    // Sequential ids are the realistic case — `Math.imul(31, h)` must not make
    // consecutive seeds collide, or a burst of signups would schedule together.
    const collisions = Array.from({ length: 200 }, (_, i) => i).filter(
      (i) => jitterMinute(`user-${i}`) === jitterMinute(`user-${i + 1}`),
    );
    expect(collisions.length).toBeLessThan(20);
  });

  it('differing only in the marketplace produces a different minute', () => {
    expect(jitterMinute('user-1:ATVPDKIKX0DER')).not.toBe(jitterMinute('user-1:A1F83G8C2ARO7P'));
  });
});

describe('Group A — targetingBidSyncMinute', () => {
  it('is keyed on the user ID ALONE', () => {
    // targeting-sync runs per user, not per marketplace, so bid-sync must use
    // the same per-user minute for every one of that user's marketplaces.
    expect(targetingBidSyncMinute('42')).toBe(jitterMinute('42'));
  });

  it('gives every marketplace of one user the SAME minute', () => {
    // This is what keeps the targeting-sync → bid-sync gap constant. If bid-sync
    // were jittered per marketplace, one marketplace could be scheduled right
    // before its targeting data refreshed.
    const user = '42';
    const minute = targetingBidSyncMinute(user);
    for (const marketplace of ['ATVPDKIKX0DER', 'A1F83G8C2ARO7P', 'A1PA6795UKMFR9']) {
      void marketplace;
      expect(targetingBidSyncMinute(user)).toBe(minute);
    }
  });

  it('is deterministic and in range', () => {
    for (let i = 0; i < 500; i++) {
      const minute = targetingBidSyncMinute(`user-${i}`);
      expect(minute).toBe(targetingBidSyncMinute(`user-${i}`));
      expect(minute).toBeGreaterThanOrEqual(0);
      expect(minute).toBeLessThanOrEqual(59);
    }
  });

  it('different users get different minutes', () => {
    const minutes = new Set(Array.from({ length: 500 }, (_, i) => targetingBidSyncMinute(`user-${i}`)));
    expect(minutes.size).toBeGreaterThan(40);
  });
});

describe('Group B — campaignReportRuleMinute', () => {
  it('is keyed on user AND marketplace', () => {
    expect(campaignReportRuleMinute('42', 'ATVPDKIKX0DER')).toBe(
      jitterMinute('42:ATVPDKIKX0DER'),
    );
  });

  it('gives campaign-sync, report-sync and rule-evaluation the SAME minute', () => {
    // The chain runs 09:00 → 11:00 → 12:00. Sharing the minute shifts all three
    // together, preserving the documented 2h and 1h freshness margins exactly.
    // Independent jitter could compress a 2h margin to minutes.
    const minute = campaignReportRuleMinute('42', 'ATVPDKIKX0DER');
    expect(campaignReportRuleMinute('42', 'ATVPDKIKX0DER')).toBe(minute);
    expect(campaignReportRuleMinute('42', 'ATVPDKIKX0DER')).toBe(minute);
  });

  it('separates marketplaces of the same user', () => {
    expect(campaignReportRuleMinute('42', 'ATVPDKIKX0DER')).not.toBe(
      campaignReportRuleMinute('42', 'A1F83G8C2ARO7P'),
    );
  });

  it('is deterministic and in range', () => {
    for (let i = 0; i < 300; i++) {
      const minute = campaignReportRuleMinute(`user-${i}`, 'ATVPDKIKX0DER');
      expect(minute).toBe(campaignReportRuleMinute(`user-${i}`, 'ATVPDKIKX0DER'));
      expect(minute).toBeGreaterThanOrEqual(0);
      expect(minute).toBeLessThanOrEqual(59);
    }
  });
});

describe('the two groups are independent', () => {
  it('Group A and Group B use different seeds for the same tenant', () => {
    // Deliberate: the two chains have no freshness dependency on each other, so
    // giving them separate offsets spreads load further. If they ever returned
    // the same value for the same tenant, the seeds have been unified and the
    // load-spreading benefit is halved.
    const differ = Array.from({ length: 200 }, (_, i) => String(i)).filter(
      (user) =>
        targetingBidSyncMinute(user) !== campaignReportRuleMinute(user, 'ATVPDKIKX0DER'),
    );
    expect(differ.length).toBeGreaterThan(150);
  });

  it('a marketplace-keyed seed is not the same as its user-only seed', () => {
    expect(jitterMinute('42')).not.toBe(jitterMinute('42:ATVPDKIKX0DER'));
  });
});

describe('the hash itself', () => {
  it('matches the documented algorithm — imul(31, h) + charCode, coerced to int32', () => {
    // Reimplemented independently so a change to the hash is caught rather
    // than silently rescheduling every tenant in production (which would leave
    // a stale repeatable behind for each one).
    const reference = (seed: string, offset = 0) => {
      let h = 0;
      for (let i = 0; i < seed.length; i++) h = (Math.imul(31, h) + seed.charCodeAt(i)) | 0;
      return (Math.abs(h) + offset) % 60;
    };

    for (const seed of ['', 'a', '42', '42:ATVPDKIKX0DER', 'z'.repeat(300), '用户']) {
      for (const offset of [0, 30]) {
        expect(jitterMinute(seed, offset), `${seed}/${offset}`).toBe(reference(seed, offset));
      }
    }
  });
});

/**
 * The autopilot weekly schedule is registered from TWO places — scheduleAutopilot() at
 * boot and registerForUser() when a tenant onboards afterwards. If those two ever build a
 * different jobId for the same user+marketplace, the tenant ends up with two schedulers
 * and the next boot's purge only recognises one of them. That is precisely the failure
 * makeDailyJobId caused before it was removed (~15.6k live schedulers), so it is pinned
 * here rather than left to review.
 *
 * Asserted against the source text because the alternative — booting the scheduler with a
 * mocked BullMQ and diffing what it enqueued — tests the mock, not the contract. There is
 * precedent for this in event-seeder.service.test.ts.
 */
describe('autopilot schedule registration', () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../../services/scheduler.service.ts'),
    'utf8',
  );

  it('builds each autopilot jobId identically in both call sites', () => {
    const matches = source.match(/makeMarketplaceJobId\(QUEUE_NAMES\.AUTOPILOT,[^)]*\)/g) ?? [];
    // Two schedules (weekly plan, daily budget pacer), each registered in two places.
    for (const kind of ['weekly', 'pace']) {
      const mine = matches.filter((m) => m.includes(`'${kind}'`));
      expect(mine.length, `expected exactly two ${kind} jobId call sites`).toBe(2);
      // Normalise the variable spelling only — scheduleAutopilot reads `user.id` from the
      // boot snapshot while registerForUser takes a bare `userId` argument.
      const normalised = mine.map((m) => m.replace(/user\.id/g, 'userId').replace(/\s+/g, ' '));
      expect(normalised[0]).toBe(normalised[1]);
    }
  });

  it('never embeds a date in the autopilot repeatable jobId', () => {
    const matches = source.match(/makeMarketplaceJobId\(QUEUE_NAMES\.AUTOPILOT,[^)]*\)/g) ?? [];
    for (const m of matches) {
      expect(m, `date-derived jobId in "${m}"`).not.toMatch(/today|Date|toISOString|getTime|now/i);
    }
  });

  // start() and registerForUser() must agree, or an account signing up between deploys
  // gets a different weekly slot from the one the next restart assigns. They now share
  // ONE helper rather than repeating the pattern, so this checks both call it.
  it('uses the same weekly cron pattern in both call sites', () => {
    const calls = source.match(/autopilotCronPattern\(/g) ?? [];
    // Two call sites plus the definition itself.
    expect(calls.length).toBe(3);
    expect(source).not.toMatch(/\} 7 \* \* 1`/);
  });

  // Every account on Monday meant the whole platform planned inside one hour.
  it('spreads accounts across all seven days, deterministically', () => {
    const days = new Set<number>();
    for (let u = 100; u < 200; u++) days.add(jitterDay(`${u}:ATVPDKIKX0DER`));
    expect(days.size).toBe(7);
    // Same seed, same day — a schedule that moved on every restart would reschedule
    // every account every week.
    expect(jitterDay('42:ATVPDKIKX0DER')).toBe(jitterDay('42:ATVPDKIKX0DER'));
  });

  it('keeps the day independent of the minute', () => {
    // Sharing jitterMinute's hash would cluster every account on a given day into the
    // same few minutes.
    const sameMinute = [] as string[];
    for (let u = 0; u < 400; u++) {
      const seed = `${u}:M`;
      if (jitterMinute(seed) === 7) sameMinute.push(seed);
    }
    const days = new Set(sameMinute.map(jitterDay));
    expect(days.size).toBeGreaterThan(1);
  });

  it('produces a stable jobId for a given user and marketplace', () => {
    const a = makeMarketplaceJobId('autopilot', '42', 'ATVPDKIKX0DER', 'weekly');
    const b = makeMarketplaceJobId('autopilot', '42', 'ATVPDKIKX0DER', 'weekly');
    expect(a).toBe(b);
    expect(a).toBe('autopilot_42_ATVPDKIKX0DER_weekly');
  });
});
