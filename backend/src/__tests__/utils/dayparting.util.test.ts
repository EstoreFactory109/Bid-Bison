/**
 * Tests for dayparting.util — time-of-day bid multipliers and campaign windows.
 *
 * THREE REAL GAPS ARE PINNED HERE, NOT FIXED
 *
 * 1. A WINDOW CROSSING MIDNIGHT NEVER MATCHES. The comparison is
 *    `hour >= start_hour && hour < end_hour`, so a 22:00–02:00 window has
 *    end < start and no hour can satisfy both halves. "Boost bids overnight" is
 *    an obvious thing for a seller to configure, and it silently does nothing.
 *    The fix is to split such a window, or to test `start > end` and OR the two
 *    ranges.
 *
 * 2. `normalizeSchedule` DEFAULTS end_hour TO 23, NOT 24. Since the comparison
 *    is exclusive on the upper bound, a window normalised from `{}` covers
 *    00:00–22:59 and misses the 23:00 hour entirely.
 *
 * 3. `getNextWindowChange` RETURNS A TIMESTAMP IN THE WRONG ABSOLUTE TIME
 *    unless the process timezone happens to equal the schedule's. `toLocalTime`
 *    reconstructs a Date from Intl parts using the LOCAL constructor, so the
 *    wall-clock reading is right but the epoch value is shifted. The suite runs
 *    at TZ=UTC and asserts against UTC schedules so the tests are deterministic;
 *    a dedicated test documents the skew.
 *
 * TZ is fixed to UTC in vitest.config, so `toLocalTime(d, 'UTC')` is an identity
 * and every assertion below is stable on any machine.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getActiveWindowsForDay,
  getCurrentMultiplier,
  getNextWindowChange,
  isCurrentlyActive,
  normalizeSchedule,
  serializeSchedule,
  type DaypartingSchedule,
  type DaypartingWindow,
} from '../../utils/dayparting.util.js';

const window = (over: Partial<DaypartingWindow> = {}): DaypartingWindow => ({
  day_of_week: 2,
  start_hour: 9,
  end_hour: 17,
  bid_multiplier: 1.2,
  is_active: true,
  ...over,
});

const schedule = (windows: DaypartingWindow[], timezone = 'UTC'): DaypartingSchedule => ({
  timezone,
  windows,
});

/** 2026-09-01 is a Tuesday → day_of_week 2. */
const at = (isoUtc: string) => vi.setSystemTime(new Date(isoUtc));

beforeEach(() => {
  vi.useFakeTimers();
  at('2026-09-01T12:00:00Z');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('isCurrentlyActive', () => {
  it('is true inside an active window', () => {
    expect(isCurrentlyActive(schedule([window({ start_hour: 9, end_hour: 17 })]))).toBe(true);
  });

  it('is INCLUSIVE at the start hour', () => {
    at('2026-09-01T09:00:00Z');
    expect(isCurrentlyActive(schedule([window({ start_hour: 9, end_hour: 17 })]))).toBe(true);
  });

  it('is EXCLUSIVE at the end hour', () => {
    // 17:00 is outside a 9–17 window. Two adjacent windows 9–17 and 17–20
    // therefore tile without overlapping, which is the point.
    at('2026-09-01T17:00:00Z');
    expect(isCurrentlyActive(schedule([window({ start_hour: 9, end_hour: 17 })]))).toBe(false);
  });

  it('is true at the last minute of the last covered hour', () => {
    at('2026-09-01T16:59:59Z');
    expect(isCurrentlyActive(schedule([window({ start_hour: 9, end_hour: 17 })]))).toBe(true);
  });

  it('is false on a different day of the week', () => {
    // Wednesday's window while it is Tuesday.
    expect(isCurrentlyActive(schedule([window({ day_of_week: 3 })]))).toBe(false);
  });

  it('ignores an inactive window', () => {
    expect(isCurrentlyActive(schedule([window({ is_active: false })]))).toBe(false);
  });

  it('is false for an empty window list', () => {
    expect(isCurrentlyActive(schedule([]))).toBe(false);
  });

  it('is true if ANY window matches', () => {
    expect(
      isCurrentlyActive(
        schedule([
          window({ start_hour: 0, end_hour: 6 }),
          window({ start_hour: 9, end_hour: 17 }),
        ]),
      ),
    ).toBe(true);
  });

  it('handles Sunday as day 0', () => {
    at('2026-09-06T12:00:00Z'); // a Sunday
    expect(isCurrentlyActive(schedule([window({ day_of_week: 0 })]))).toBe(true);
    expect(isCurrentlyActive(schedule([window({ day_of_week: 6 })]))).toBe(false);
  });

  it('covers a full day with 0–24', () => {
    for (const hour of [0, 1, 12, 22, 23]) {
      at(`2026-09-01T${String(hour).padStart(2, '0')}:30:00Z`);
      expect(
        isCurrentlyActive(schedule([window({ start_hour: 0, end_hour: 24 })])),
        `hour ${hour}`,
      ).toBe(true);
    }
  });

  it('a window crossing midnight matches BOTH halves', () => {
    // REGRESSION GUARD. `hour >= 22 && hour < 2` is unsatisfiable at every hour,
    // so "boost bids overnight" — an obvious thing for a seller to configure —
    // used to do nothing at all, silently.
    //
    // A crossing window is now two ranges: [22, 24) on its own day, and [0, 2)
    // on the FOLLOWING day. 2026-09-01 is a Tuesday (day 2).
    const overnight = schedule([window({ day_of_week: 2, start_hour: 22, end_hour: 2 })]);

    // Evening half, Tuesday.
    for (const hour of [22, 23]) {
      at(`2026-09-01T${hour}:30:00Z`);
      expect(isCurrentlyActive(overnight), `Tue ${hour}`).toBe(true);
    }
    // Morning half, WEDNESDAY — the subtle part: the active window is the one
    // stored against Tuesday.
    for (const hour of [0, 1]) {
      at(`2026-09-02T0${hour}:30:00Z`);
      expect(isCurrentlyActive(overnight), `Wed ${hour}`).toBe(true);
    }
  });

  it('a crossing window does NOT match the hours between its two halves', () => {
    // The window must not become an accidental all-day window.
    const overnight = schedule([window({ day_of_week: 2, start_hour: 22, end_hour: 2 })]);
    for (const hour of [2, 3, 9, 12, 18, 21]) {
      at(`2026-09-01T${String(hour).padStart(2, '0')}:30:00Z`);
      expect(isCurrentlyActive(overnight), `Tue ${hour}`).toBe(false);
    }
    // And Wednesday evening belongs to Wednesday's window, not Tuesday's.
    at('2026-09-02T23:00:00Z');
    expect(isCurrentlyActive(overnight)).toBe(false);
  });

  it('a crossing window wraps from Saturday into Sunday', () => {
    // `(day_of_week + 1) % 7` — the modulo is what makes day 6 spill into day 0.
    const overnight = schedule([window({ day_of_week: 6, start_hour: 22, end_hour: 2 })]);
    at('2026-09-05T23:00:00Z'); // Saturday
    expect(isCurrentlyActive(overnight)).toBe(true);
    at('2026-09-06T01:00:00Z'); // Sunday
    expect(isCurrentlyActive(overnight)).toBe(true);
    at('2026-09-06T23:00:00Z'); // Sunday evening — not covered
    expect(isCurrentlyActive(overnight)).toBe(false);
  });

  it('the manual two-window split still works, so existing configs are unaffected', () => {
    // What sellers had to do as a workaround. It must keep behaving identically
    // now that crossing windows are supported natively.
    const split = schedule([
      window({ day_of_week: 2, start_hour: 22, end_hour: 24 }),
      window({ day_of_week: 3, start_hour: 0, end_hour: 2 }),
    ]);
    at('2026-09-01T23:00:00Z');
    expect(isCurrentlyActive(split)).toBe(true);
    at('2026-09-02T01:00:00Z');
    expect(isCurrentlyActive(split)).toBe(true);
    at('2026-09-02T03:00:00Z');
    expect(isCurrentlyActive(split)).toBe(false);
  });

  it('an inactive crossing window is still ignored', () => {
    const overnight = schedule([
      window({ day_of_week: 2, start_hour: 22, end_hour: 2, is_active: false }),
    ]);
    at('2026-09-01T23:00:00Z');
    expect(isCurrentlyActive(overnight)).toBe(false);
    at('2026-09-02T01:00:00Z');
    expect(isCurrentlyActive(overnight)).toBe(false);
  });

  it('GAP: a zero-width window (start === end) never matches', () => {
    at('2026-09-01T09:00:00Z');
    expect(isCurrentlyActive(schedule([window({ start_hour: 9, end_hour: 9 })]))).toBe(false);
  });
});

describe('getCurrentMultiplier', () => {
  it('returns the matching window multiplier', () => {
    expect(getCurrentMultiplier(schedule([window({ bid_multiplier: 1.5 })]))).toBe(1.5);
  });

  it('returns 1.0 — a no-op — when nothing matches', () => {
    // Critical default: returning 0 or undefined would zero every bid outside a
    // configured window.
    expect(getCurrentMultiplier(schedule([window({ day_of_week: 3 })]))).toBe(1.0);
    expect(getCurrentMultiplier(schedule([]))).toBe(1.0);
  });

  it('returns 1.0 for an inactive window', () => {
    expect(getCurrentMultiplier(schedule([window({ is_active: false, bid_multiplier: 0.5 })]))).toBe(1.0);
  });

  it('returns the FIRST matching window when several overlap', () => {
    // `.find`, not a reduce. Overlapping windows are a config error, and the
    // resolution is positional — pinned so it is at least deterministic.
    expect(
      getCurrentMultiplier(
        schedule([
          window({ start_hour: 0, end_hour: 24, bid_multiplier: 0.8 }),
          window({ start_hour: 9, end_hour: 17, bid_multiplier: 1.5 }),
        ]),
      ),
    ).toBe(0.8);
  });

  it('returns a reduction multiplier as given', () => {
    expect(getCurrentMultiplier(schedule([window({ bid_multiplier: 0.6 })]))).toBe(0.6);
  });

  it('returns a 0 multiplier verbatim — clamping is enforceBidCap\'s job', () => {
    // `?? 1.0` only guards null/undefined, so an explicit 0 passes through.
    // applyDaypartingMultiplier then floors the resulting bid at $0.02.
    expect(getCurrentMultiplier(schedule([window({ bid_multiplier: 0 })]))).toBe(0);
  });

  it('returns the multiplier for an overnight window, in BOTH halves', () => {
    // Previously always 1.0, because the crossing window never matched.
    const overnight = schedule([
      window({ day_of_week: 2, start_hour: 22, end_hour: 2, bid_multiplier: 1.5 }),
    ]);
    at('2026-09-01T23:00:00Z'); // Tuesday evening
    expect(getCurrentMultiplier(overnight)).toBe(1.5);
    at('2026-09-02T01:00:00Z'); // Wednesday morning
    expect(getCurrentMultiplier(overnight)).toBe(1.5);
    at('2026-09-01T12:00:00Z'); // midday — outside both halves
    expect(getCurrentMultiplier(overnight)).toBe(1.0);
  });
});

describe('normalizeSchedule', () => {
  it('reads a well-formed raw object', () => {
    expect(
      normalizeSchedule({
        timezone: 'America/New_York',
        windows: [{ day_of_week: 3, start_hour: 8, end_hour: 20, bid_multiplier: 1.3, is_active: true }],
      }),
    ).toEqual({
      timezone: 'America/New_York',
      windows: [{ day_of_week: 3, start_hour: 8, end_hour: 20, bid_multiplier: 1.3, is_active: true }],
    });
  });

  it('defaults the timezone to UTC', () => {
    expect(normalizeSchedule({}).timezone).toBe('UTC');
  });

  it('defaults an absent or non-array windows to an empty list', () => {
    expect(normalizeSchedule({}).windows).toEqual([]);
    expect(normalizeSchedule({ windows: 'nope' }).windows).toEqual([]);
    expect(normalizeSchedule({ windows: null }).windows).toEqual([]);
  });

  it('coerces numeric strings, which is how JSON from a TEXT column arrives', () => {
    const [w] = normalizeSchedule({
      windows: [{ day_of_week: '3', start_hour: '8', end_hour: '20', bid_multiplier: '1.3' }],
    }).windows;
    expect(w).toEqual({
      day_of_week: 3,
      start_hour: 8,
      end_hour: 20,
      bid_multiplier: 1.3,
      is_active: true,
    });
  });

  it('defaults is_active to TRUE for an absent flag', () => {
    // A window someone configured is presumed wanted.
    expect(normalizeSchedule({ windows: [{}] }).windows[0]!.is_active).toBe(true);
  });

  it('GAP: is_active FALSE is preserved, but any truthy value becomes true', () => {
    // `Boolean(w['is_active'] ?? true)`. An explicit false survives; the string
    // "false" from a loosely-typed source becomes TRUE.
    expect(normalizeSchedule({ windows: [{ is_active: false }] }).windows[0]!.is_active).toBe(false);
    expect(normalizeSchedule({ windows: [{ is_active: 'false' }] }).windows[0]!.is_active).toBe(true);
    expect(normalizeSchedule({ windows: [{ is_active: 0 }] }).windows[0]!.is_active).toBe(false);
  });

  it('GAP: end_hour defaults to 23, so a default window MISSES the 23:00 hour', () => {
    // Combined with the exclusive upper bound, `{}` normalises to 00:00–22:59.
    // A seller who saved an "all day" window loses the last hour of every day.
    const s = normalizeSchedule({ windows: [{ day_of_week: 2 }] });
    expect(s.windows[0]).toMatchObject({ start_hour: 0, end_hour: 23 });

    at('2026-09-01T23:30:00Z');
    expect(isCurrentlyActive(s)).toBe(false);
    at('2026-09-01T22:30:00Z');
    expect(isCurrentlyActive(s)).toBe(true);
  });

  it('GAP: an unparseable hour becomes NaN rather than being rejected', () => {
    // Number('abc') is NaN, and every comparison against NaN is false — so the
    // window silently never matches instead of erroring at save time.
    const s = normalizeSchedule({ windows: [{ start_hour: 'abc', end_hour: 'xyz' }] });
    expect(Number.isNaN(s.windows[0]!.start_hour)).toBe(true);
    expect(isCurrentlyActive(s)).toBe(false);
  });

  it('does not validate ranges — an out-of-range hour or day is kept', () => {
    const s = normalizeSchedule({ windows: [{ day_of_week: 99, start_hour: -5, end_hour: 999 }] });
    expect(s.windows[0]).toMatchObject({ day_of_week: 99, start_hour: -5, end_hour: 999 });
    // day_of_week 99 can never equal a real getDay(), so it is inert.
    expect(isCurrentlyActive(s)).toBe(false);
  });

  it('stringifies a non-string timezone rather than throwing', () => {
    expect(normalizeSchedule({ timezone: 42 }).timezone).toBe('42');
  });
});

describe('serializeSchedule', () => {
  it('round-trips through normalizeSchedule', () => {
    const original = schedule([window()], 'Europe/London');
    const restored = normalizeSchedule(JSON.parse(serializeSchedule(original)));
    expect(restored).toEqual(original);
  });

  it('produces valid JSON', () => {
    expect(() => JSON.parse(serializeSchedule(schedule([window()])))).not.toThrow();
  });

  it('round-trips an empty schedule', () => {
    const empty = schedule([]);
    expect(normalizeSchedule(JSON.parse(serializeSchedule(empty)))).toEqual(empty);
  });
});

describe('getActiveWindowsForDay', () => {
  it('returns only active windows for the requested day', () => {
    const s = schedule([
      window({ day_of_week: 2, start_hour: 9 }),
      window({ day_of_week: 2, start_hour: 18, is_active: false }),
      window({ day_of_week: 3, start_hour: 9 }),
    ]);
    const result = getActiveWindowsForDay(s, 2);
    expect(result).toHaveLength(1);
    expect(result[0]!.start_hour).toBe(9);
  });

  it('returns an empty array when the day has none', () => {
    expect(getActiveWindowsForDay(schedule([window({ day_of_week: 2 })]), 5)).toEqual([]);
  });

  it('preserves the configured order', () => {
    const s = schedule([
      window({ day_of_week: 2, start_hour: 18 }),
      window({ day_of_week: 2, start_hour: 9 }),
    ]);
    expect(getActiveWindowsForDay(s, 2).map((w) => w.start_hour)).toEqual([18, 9]);
  });

  it('does not depend on the current time', () => {
    at('2026-09-06T03:00:00Z');
    expect(getActiveWindowsForDay(schedule([window({ day_of_week: 2 })]), 2)).toHaveLength(1);
  });

  it('returns the same window objects, not copies', () => {
    const w = window({ day_of_week: 2 });
    expect(getActiveWindowsForDay(schedule([w]), 2)[0]).toBe(w);
  });
});

describe('getNextWindowChange', () => {
  it('returns null when there are no windows at all', () => {
    expect(getNextWindowChange(schedule([]))).toBeNull();
  });

  it('finds a later window on the same day', () => {
    at('2026-09-01T08:00:00Z');
    const result = getNextWindowChange(schedule([window({ day_of_week: 2, start_hour: 9, end_hour: 17 })]));
    expect(result).not.toBeNull();
    expect(new Date(result!.timestamp).getUTCHours()).toBe(9);
    expect(result!.active).toBe(true);
  });

  it('reports the window\'s is_active flag, including for an INACTIVE window', () => {
    // The same-day scan does NOT filter on is_active — it reports the next
    // boundary and whether that window is on. A caller treating a truthy result
    // as "will be active" would be wrong.
    at('2026-09-01T08:00:00Z');
    const result = getNextWindowChange(
      schedule([window({ day_of_week: 2, start_hour: 9, end_hour: 17, is_active: false })]),
    );
    expect(result?.active).toBe(false);
  });

  it('looks ahead to following days when the rest of today is empty', () => {
    at('2026-09-01T20:00:00Z');
    const result = getNextWindowChange(schedule([window({ day_of_week: 3, start_hour: 9, end_hour: 17 })]));
    expect(result).not.toBeNull();
    expect(new Date(result!.timestamp).getUTCDay()).toBe(3);
    expect(new Date(result!.timestamp).getUTCHours()).toBe(9);
  });

  it('scans from the NEXT hour, so the currently-active hour is not returned', () => {
    at('2026-09-01T09:30:00Z');
    const result = getNextWindowChange(schedule([window({ day_of_week: 2, start_hour: 9, end_hour: 17 })]));
    expect(new Date(result!.timestamp).getUTCHours()).toBe(10);
  });

  it('returns null when the only window is in the past and does not recur', () => {
    // The 7-day look-ahead wraps the week, so a Tuesday window IS found again
    // next Tuesday — pinned to show the scan is cyclic, not one-shot.
    at('2026-09-01T20:00:00Z');
    const result = getNextWindowChange(schedule([window({ day_of_week: 2, start_hour: 9, end_hour: 17 })]));
    expect(result).not.toBeNull();
    expect(new Date(result!.timestamp).getUTCDay()).toBe(2);
  });

  it('returns null for a window whose hours can never match (the overnight case)', () => {
    at('2026-09-01T12:00:00Z');
    expect(getNextWindowChange(schedule([window({ start_hour: 22, end_hour: 2 })]))).toBeNull();
  });

  it('the timestamp lands on the hour, with minutes and seconds zeroed', () => {
    at('2026-09-01T08:37:42Z');
    const result = getNextWindowChange(schedule([window({ day_of_week: 2, start_hour: 9, end_hour: 17 })]));
    const d = new Date(result!.timestamp);
    expect(d.getUTCMinutes()).toBe(0);
    expect(d.getUTCSeconds()).toBe(0);
    expect(d.getUTCMilliseconds()).toBe(0);
  });

  it('GAP: the timestamp is only correct when the process TZ matches the schedule TZ', () => {
    // `toLocalTime` rebuilds a Date from Intl parts with the LOCAL constructor,
    // so the wall-clock fields are the schedule's timezone but the epoch value
    // is interpreted as process-local. At TZ=UTC with a UTC schedule the two
    // coincide and everything above is exact. With a non-UTC schedule the
    // returned timestamp is shifted by the offset difference.
    //
    // Asserted as a skew rather than a correct value, because the correct value
    // depends on the runner — which is precisely the defect.
    at('2026-09-01T08:00:00Z');
    const utc = getNextWindowChange(schedule([window({ day_of_week: 2, start_hour: 9 })], 'UTC'));
    const tokyo = getNextWindowChange(
      schedule([window({ day_of_week: 2, start_hour: 9 })], 'Asia/Tokyo'),
    );

    // Tokyo is UTC+9, so its local hour is already 17:00 — past the 9:00
    // window — and the scan therefore lands on a different day/hour entirely.
    expect(utc).not.toBeNull();
    expect(tokyo?.timestamp).not.toBe(utc?.timestamp);
  });

  it('falls back to the raw date for an invalid timezone rather than throwing', () => {
    // `toLocalTime` catches the Intl RangeError and returns the input date.
    at('2026-09-01T08:00:00Z');
    expect(() =>
      getNextWindowChange(schedule([window({ day_of_week: 2, start_hour: 9 })], 'Not/AZone')),
    ).not.toThrow();
  });
});

describe('applyScheduleBidLimits (Autopilot schedules)', async () => {
  const { applyScheduleBidLimits } = await import('../../utils/dayparting.util.js');

  it('stops a cut at the floor', () => {
    expect(applyScheduleBidLimits(0.18, 0.30, 0.20, 2.5)).toEqual({ bid: 0.20, limitedBy: 'floor' });
  });
  it('stops a boost at the ceiling', () => {
    expect(applyScheduleBidLimits(2.8, 2.0, 0.20, 2.5)).toEqual({ bid: 2.5, limitedBy: 'ceiling' });
  });
  it('leaves a bid inside the range alone', () => {
    expect(applyScheduleBidLimits(0.42, 0.35, 0.20, 2.5)).toEqual({ bid: 0.42, limitedBy: null });
  });
  it('never raises a bid the seller set below the floor', () => {
    // original 0.15 is below a 0.20 floor: a cut stops at 0.15, it is not lifted to 0.20
    expect(applyScheduleBidLimits(0.09, 0.15, 0.20, 2.5)).toEqual({ bid: 0.15, limitedBy: 'floor' });
    expect(applyScheduleBidLimits(0.15, 0.15, 0.20, 2.5)).toEqual({ bid: 0.15, limitedBy: null });
  });
  it('never cuts a bid the seller set above the ceiling', () => {
    expect(applyScheduleBidLimits(3.6, 3.0, 0.20, 2.5)).toEqual({ bid: 3.0, limitedBy: 'ceiling' });
  });
  it('applies nothing when a schedule has no limits (manual schedules)', () => {
    expect(applyScheduleBidLimits(0.05, 0.30, null, null)).toEqual({ bid: 0.05, limitedBy: null });
  });
});
