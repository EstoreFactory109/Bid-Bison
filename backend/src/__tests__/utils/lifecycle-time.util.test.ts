/**
 * Tests for the time-zone arithmetic behind lifecycle email send times.
 *
 * The spec sends day-based emails at 09:00 in the user's own zone and moves a
 * +4h email that lands in 22:00-07:00 to the next 09:00. Getting the zone wrong
 * by an hour (DST) or a day (date rollover) sends a "good morning" email at
 * midnight, so the cases below pin the instants exactly, as UTC ISO strings.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  addDays,
  daysBetween,
  localDate,
  localMonday,
  FALLBACK_TIME_ZONE,
  hoursAfterOutsideQuiet,
  isValidTimeZone,
  localDayBounds,
  localTimeDaysAfter,
  resolveUserTimeZone,
  zonedTimeToUnix,
} from '../../utils/lifecycle-time.util.js';

const unix = (iso: string) => Date.parse(iso) / 1000;
const iso = (u: number) => new Date(u * 1000).toISOString();

const LA = 'America/Los_Angeles';

describe('zonedTimeToUnix', () => {
  it('maps a wall-clock time to the right instant on both sides of DST', () => {
    expect(iso(zonedTimeToUnix(2026, 10, 5, 9, 0, LA))).toBe('2026-10-05T16:00:00.000Z'); // PDT, UTC-7
    expect(iso(zonedTimeToUnix(2026, 11, 2, 9, 0, LA))).toBe('2026-11-02T17:00:00.000Z'); // PST, UTC-8
  });

  it('handles zones with half-hour offsets and day overflow', () => {
    expect(iso(zonedTimeToUnix(2026, 10, 6, 0, 0, 'Asia/Kolkata'))).toBe('2026-10-05T18:30:00.000Z');
    expect(iso(zonedTimeToUnix(2026, 10, 32, 9, 0, 'UTC'))).toBe('2026-11-01T09:00:00.000Z');
  });
});

describe('localTimeDaysAfter — "+N days at 09:00 local"', () => {
  it('uses the local calendar day of the entry event, not UTC', () => {
    // 2026-10-05 22:30 in LA is already 10-06 in UTC; +1 day must still mean 10-06 local.
    const signup = unix('2026-10-06T05:30:00Z');
    expect(iso(localTimeDaysAfter(signup, 1, 9, LA))).toBe('2026-10-06T16:00:00.000Z');
  });

  it('keeps 09:00 local across the DST change', () => {
    const signup = unix('2026-10-30T17:00:00Z'); // 10:00 PDT
    expect(iso(localTimeDaysAfter(signup, 3, 9, LA))).toBe('2026-11-02T17:00:00.000Z'); // 09:00 PST
  });
});

describe('hoursAfterOutsideQuiet — flow 1 email 02', () => {
  it('sends exactly +4h when that is daytime', () => {
    const signup = unix('2026-10-05T17:00:00Z'); // 10:00 PDT
    expect(iso(hoursAfterOutsideQuiet(signup, 4, LA))).toBe('2026-10-05T21:00:00.000Z'); // 14:00
  });

  it('moves a landing after 22:00 to 09:00 the next morning', () => {
    const signup = unix('2026-10-06T02:00:00Z'); // 19:00 PDT → +4h = 23:00
    expect(iso(hoursAfterOutsideQuiet(signup, 4, LA))).toBe('2026-10-06T16:00:00.000Z');
  });

  it('moves a landing before 07:00 to 09:00 the same morning', () => {
    const signup = unix('2026-10-06T06:00:00Z'); // 23:00 PDT → +4h = 03:00 on 10-06
    expect(iso(hoursAfterOutsideQuiet(signup, 4, LA))).toBe('2026-10-06T16:00:00.000Z');
  });

  it('treats exactly 07:00 as outside the quiet window', () => {
    const signup = unix('2026-10-06T10:00:00Z'); // 03:00 PDT → +4h = 07:00
    expect(iso(hoursAfterOutsideQuiet(signup, 4, LA))).toBe('2026-10-06T14:00:00.000Z');
  });
});

describe('localDayBounds — the one-email-per-day window', () => {
  it('returns the local midnight-to-midnight span', () => {
    const b = localDayBounds(unix('2026-10-05T20:00:00Z'), 'Asia/Kolkata'); // 01:30 IST on 10-06
    expect(iso(b.start)).toBe('2026-10-05T18:30:00.000Z');
    expect(iso(b.end)).toBe('2026-10-06T18:30:00.000Z');
  });

  it('spans 25 hours on the day clocks fall back', () => {
    const b = localDayBounds(unix('2026-11-01T18:00:00Z'), LA);
    expect((b.end - b.start) / 3600).toBe(25);
  });
});

describe('resolveUserTimeZone', () => {
  it('prefers the marketplace the user sells on', () => {
    expect(resolveUserTimeZone({ default_marketplace: 'A1F83G8C2ARO7P', country_code: 'IN' })).toBe('Europe/London');
  });

  it('falls back to the signup country, including ISO codes the marketplace list spells differently', () => {
    expect(resolveUserTimeZone({ country_code: 'IN' })).toBe('Asia/Kolkata');
    expect(resolveUserTimeZone({ country_code: 'gb' })).toBe('Europe/London');
    expect(resolveUserTimeZone({ country_code: 'BD' })).toBe('Asia/Dhaka');
  });

  it('ends at LIFECYCLE_DEFAULT_TZ, then the US marketplace zone', () => {
    expect(resolveUserTimeZone({ country_code: 'XX' })).toBe(FALLBACK_TIME_ZONE);
    vi.stubEnv('LIFECYCLE_DEFAULT_TZ', 'Europe/Berlin');
    expect(resolveUserTimeZone({})).toBe('Europe/Berlin');
    vi.stubEnv('LIFECYCLE_DEFAULT_TZ', 'Not/AZone');
    expect(resolveUserTimeZone({})).toBe(FALLBACK_TIME_ZONE);
  });

  it('only ever returns zones the platform accepts', () => {
    expect(isValidTimeZone('Asia/Dhaka')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone(null)).toBe(false);
  });
});

describe('weekly report dates', () => {
  it('finds the local Monday and its 08:00, from any day of the week', () => {
    // Sun 2026-10-11 23:30 in LA is already Monday in UTC — the week is still the LA week.
    expect(localMonday(unix('2026-10-12T06:30:00Z'), LA, 8)).toEqual({ date: '2026-10-05', at: unix('2026-10-05T15:00:00Z') });
    // Monday itself, before and after 08:00.
    expect(localMonday(unix('2026-10-12T14:00:00Z'), LA, 8)).toEqual({ date: '2026-10-12', at: unix('2026-10-12T15:00:00Z') });
    expect(localMonday(unix('2026-10-12T16:00:00Z'), LA, 8).date).toBe('2026-10-12');
  });

  it('keeps 08:00 local across the DST change', () => {
    expect(iso(localMonday(unix('2026-11-04T12:00:00Z'), LA, 8).at)).toBe('2026-11-02T16:00:00.000Z'); // PST
  });

  it('does local-date arithmetic', () => {
    expect(localDate(unix('2026-10-12T06:30:00Z'), LA)).toBe('2026-10-11');
    expect(localDate(unix('2026-10-12T06:30:00Z'), LA, 1)).toBe('2026-10-12');
    expect(addDays('2026-10-12', -7)).toBe('2026-10-05');
    expect(addDays('2026-10-01', -1)).toBe('2026-09-30');
    expect(daysBetween('2026-10-05', '2026-10-12')).toBe(7);
  });
});

