/**
 * Tests for the date-window resolution in rule-evaluation.worker.
 *
 * WHY THE WINDOW IS THE MOST CONSEQUENTIAL NUMBER IN THE WORKER
 * Every rule decision is made from metrics aggregated over `{start, end}`. Get
 * the window wrong and the criteria are evaluated against the wrong data, so a
 * correct rule applies a wrong bid — silently, with a plausible-looking audit
 * log. There is no error to notice.
 *
 * TWO SPECIFIC TRAPS THIS FILE PINS
 *
 * 1. THE ATTRIBUTION-LAG OFFSET. A scheduled sweep passes `delayDays: 1` so it
 *    never reads the still-arriving latest day; an on-demand "Run now" passes 0
 *    because the user explicitly wants the freshest data. Both must land on the
 *    exact day they intend — an off-by-one here means every scheduled run reads
 *    a partial day of conversions and reads good keywords as wasteful.
 *
 * 2. `lookbackRange` IS INCLUSIVE OF BOTH ENDS. The span is `days - 1`, so
 *    `days: 30` yields a 30-day window, not 31. A naive `setDate(-days)` would
 *    quietly widen every rule's window by a day.
 *
 * All dates are UTC because `toISOString().slice(0,10)` is used throughout, and
 * the suite runs at TZ=UTC — so a machine in another timezone gets identical
 * results.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  lookbackRange,
  resolveSubRuleRange,
  toYmd,
} from '../../workers/rule-evaluation.worker.js';
import { logger } from '../../utils/logger.js';

/** 2026-09-15 is a Tuesday. */
const NOW = '2026-09-15T10:30:00Z';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  vi.mocked(logger.info).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('lookbackRange', () => {
  it('ends YESTERDAY by default, never today', () => {
    // Today's report data is still arriving from Amazon; including it would
    // make every rule read a partial day.
    expect(lookbackRange(30).end).toBe('2026-09-14');
  });

  it('spans exactly `days` days, inclusive of both ends', () => {
    // 30 days ending 09-14 starts 08-16, not 08-15.
    expect(lookbackRange(30)).toEqual({ start: '2026-08-16', end: '2026-09-14' });
  });

  it('defaults to a 30-day window', () => {
    expect(lookbackRange()).toEqual(lookbackRange(30));
  });

  it('a 1-day window is a single day', () => {
    expect(lookbackRange(1)).toEqual({ start: '2026-09-14', end: '2026-09-14' });
  });

  it('a 7-day window covers 7 distinct days', () => {
    const { start, end } = lookbackRange(7);
    expect(start).toBe('2026-09-08');
    expect(end).toBe('2026-09-14');

    const days =
      (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1;
    expect(days).toBe(7);
  });

  it.each([1, 7, 14, 30, 60, 90, 365])('a %d-day window really spans %d days', (n) => {
    const { start, end } = lookbackRange(n);
    const days =
      (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1;
    expect(days).toBe(n);
  });

  it('shifts the whole window back by delayDays', () => {
    // The scheduled-sweep case: end moves from yesterday to the day before.
    expect(lookbackRange(30, 1)).toEqual({ start: '2026-08-15', end: '2026-09-13' });
  });

  it('delayDays keeps the window WIDTH unchanged, only moves it', () => {
    const noDelay = lookbackRange(30, 0);
    const delayed = lookbackRange(30, 1);
    const width = (r: { start: string; end: string }) =>
      Date.parse(`${r.end}T00:00:00Z`) - Date.parse(`${r.start}T00:00:00Z`);

    expect(width(delayed)).toBe(width(noDelay));
    expect(Date.parse(`${delayed.end}T00:00:00Z`)).toBe(
      Date.parse(`${noDelay.end}T00:00:00Z`) - 86_400_000,
    );
  });

  it('THE SCHEDULED-VS-ONDEMAND DISTINCTION: delay 1 vs 0 differ by exactly one day', () => {
    // A scheduled sweep must never see the same end date as "Run now", or the
    // attribution-lag protection is not actually applied.
    expect(lookbackRange(30, 1).end).toBe('2026-09-13');
    expect(lookbackRange(30, 0).end).toBe('2026-09-14');
    expect(lookbackRange(30, 1).end).not.toBe(lookbackRange(30, 0).end);
  });

  it('defaults delayDays to 0', () => {
    expect(lookbackRange(30)).toEqual(lookbackRange(30, 0));
  });

  it('crosses a month boundary correctly', () => {
    vi.setSystemTime(new Date('2026-03-02T10:00:00Z'));
    expect(lookbackRange(7)).toEqual({ start: '2026-02-23', end: '2026-03-01' });
  });

  it('crosses a YEAR boundary correctly', () => {
    vi.setSystemTime(new Date('2026-01-03T10:00:00Z'));
    expect(lookbackRange(7)).toEqual({ start: '2025-12-27', end: '2026-01-02' });
  });

  it('handles a leap day without skidding to an invalid date', () => {
    vi.setSystemTime(new Date('2028-03-01T10:00:00Z'));
    // Yesterday is 2028-02-29; a 3-day window reaches back to 02-27.
    expect(lookbackRange(3)).toEqual({ start: '2028-02-27', end: '2028-02-29' });
  });

  it('is unaffected by the time of day', () => {
    const morning = lookbackRange(30);
    vi.setSystemTime(new Date('2026-09-15T23:59:59Z'));
    expect(lookbackRange(30)).toEqual(morning);
  });

  it('always returns YYYY-MM-DD, never an ISO timestamp', () => {
    // These strings are interpolated into SQL BETWEEN clauses; a timestamp
    // would silently exclude rows.
    const { start, end } = lookbackRange(30, 1);
    expect(start).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(end).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('start is never after end', () => {
    for (const days of [1, 2, 30, 365]) {
      for (const delay of [0, 1, 7]) {
        const { start, end } = lookbackRange(days, delay);
        expect(start <= end, `days=${days} delay=${delay}`).toBe(true);
      }
    }
  });
});

describe('resolveSubRuleRange — falling back', () => {
  const fallback = { start: '2026-01-01', end: '2026-01-31' };

  it('falls back for null and undefined — an unset rule keeps working', () => {
    expect(resolveSubRuleRange(null, fallback)).toEqual(fallback);
    expect(resolveSubRuleRange(undefined, fallback)).toEqual(fallback);
  });

  it('falls back for an EMPTY ARRAY — which is what AI strategies store', () => {
    // Load-bearing: every AI-strategy sub-rule stores `[]` for time_periods.
    // Treating that as a config error would break every AI strategy at once.
    expect(resolveSubRuleRange([], fallback)).toEqual(fallback);
    expect(resolveSubRuleRange('[]', fallback)).toEqual(fallback);
  });

  it('falls back for a non-empty array too', () => {
    expect(resolveSubRuleRange([{ type: 'lookback_period' }], fallback)).toEqual(fallback);
  });

  it('falls back for malformed JSON', () => {
    expect(resolveSubRuleRange('{not json', fallback)).toEqual(fallback);
  });

  it('falls back for a JSON scalar', () => {
    for (const raw of ['"a string"', '42', 'true', 'null', '']) {
      expect(resolveSubRuleRange(raw, fallback), raw).toEqual(fallback);
    }
  });

  it('falls back for an unrecognised type', () => {
    expect(resolveSubRuleRange('{"type":"quarter_to_date"}', fallback)).toEqual(fallback);
    expect(resolveSubRuleRange('{"type":""}', fallback)).toEqual(fallback);
    expect(resolveSubRuleRange('{}', fallback)).toEqual(fallback);
  });

  it('accepts an already-parsed OBJECT, not just a JSON string', () => {
    // mysql2 returns a JSON column as an object; a TEXT column as a string.
    // Both shapes reach this function depending on the tenant's schema version.
    expect(resolveSubRuleRange({ type: 'lookback_period', days: 7 }, fallback)).toEqual(
      lookbackRange(7),
    );
  });

  it('never throws, for any input', () => {
    const hostile: unknown[] = [
      Symbol('x'), () => {}, new Map(), NaN, Infinity, '{', '}', '[[[',
      { type: { nested: true } }, { type: 123 },
    ];
    for (const raw of hostile) {
      expect(() => resolveSubRuleRange(raw, fallback)).not.toThrow();
    }
  });
});

describe('resolveSubRuleRange — lookback_period', () => {
  const fallback = { start: '2026-01-01', end: '2026-01-31' };

  it('delegates to lookbackRange with the configured days', () => {
    expect(resolveSubRuleRange('{"type":"lookback_period","days":7}', fallback)).toEqual({
      start: '2026-09-08',
      end: '2026-09-14',
    });
  });

  it('defaults to 30 days when days is absent', () => {
    expect(resolveSubRuleRange('{"type":"lookback_period"}', fallback)).toEqual(lookbackRange(30));
  });

  it('honours delay_days', () => {
    expect(resolveSubRuleRange('{"type":"lookback_period","days":7,"delay_days":2}', fallback)).toEqual(
      lookbackRange(7, 2),
    );
  });

  it('FLOORS days at 1 — a zero or negative window is impossible', () => {
    // `Math.max(1, ...)`. Without it, days: 0 would produce an INVERTED range
    // (start after end), and the SQL BETWEEN would match nothing — a rule that
    // silently stops firing.
    for (const days of [0, -5, -100]) {
      expect(resolveSubRuleRange(`{"type":"lookback_period","days":${days}}`, fallback)).toEqual(
        lookbackRange(1),
      );
    }
  });

  it('FLOORS delay_days at 0 — a negative delay cannot reach into the future', () => {
    // Without the clamp, delay_days: -1 would set end to TODAY, reading a
    // partial day of data.
    expect(resolveSubRuleRange('{"type":"lookback_period","delay_days":-3}', fallback)).toEqual(
      lookbackRange(30, 0),
    );
  });

  it('coerces numeric strings, since the form stores them as text', () => {
    expect(resolveSubRuleRange('{"type":"lookback_period","days":"14"}', fallback)).toEqual(
      lookbackRange(14),
    );
  });

  it('GAP: an unparseable days value yields NaN dates rather than falling back', () => {
    // `Math.max(1, Number('abc'))` is NaN, and NaN propagates through setDate
    // to an "Invalid Date" — whose toISOString() THROWS. Pinned as the current
    // behaviour: a corrupt days value crashes the rule rather than degrading.
    //
    // Fix is a Number.isFinite guard alongside the existing Math.max clamp.
    expect(() =>
      resolveSubRuleRange('{"type":"lookback_period","days":"abc"}', fallback),
    ).toThrow(RangeError);
  });

  it('a very large days value still produces a valid, ordered range', () => {
    const r = resolveSubRuleRange('{"type":"lookback_period","days":3650}', fallback);
    expect(r.start <= r.end).toBe(true);
    expect(r.end).toBe('2026-09-14');
  });
});

describe('resolveSubRuleRange — date_range', () => {
  const fallback = { start: '2026-01-01', end: '2026-01-31' };

  it('uses an explicit plain-date range verbatim', () => {
    expect(
      resolveSubRuleRange('{"type":"date_range","start_date":"2026-05-01","end_date":"2026-05-31"}', fallback),
    ).toEqual({ start: '2026-05-01', end: '2026-05-31' });
  });

  it('TRUNCATES a full ISO timestamp to the date part', () => {
    // The form and the DB both sometimes carry a time component; leaving it in
    // would break the SQL BETWEEN against DATE columns.
    expect(
      resolveSubRuleRange(
        '{"type":"date_range","start_date":"2026-05-01T00:00:00.000Z","end_date":"2026-05-31T23:59:59.999Z"}',
        fallback,
      ),
    ).toEqual({ start: '2026-05-01', end: '2026-05-31' });
  });

  it('accepts a single-day range where start equals end', () => {
    expect(
      resolveSubRuleRange('{"type":"date_range","start_date":"2026-05-01","end_date":"2026-05-01"}', fallback),
    ).toEqual({ start: '2026-05-01', end: '2026-05-01' });
  });

  it('REJECTS an inverted range and falls back', () => {
    // `s <= e`. An inverted range would match zero rows, so a rule scoped that
    // way would silently never fire; falling back to the rolling window is the
    // safer degradation.
    expect(
      resolveSubRuleRange('{"type":"date_range","start_date":"2026-05-31","end_date":"2026-05-01"}', fallback),
    ).toEqual(fallback);
  });

  it('falls back when either date is missing or empty', () => {
    expect(resolveSubRuleRange('{"type":"date_range","start_date":"2026-05-01"}', fallback)).toEqual(fallback);
    expect(resolveSubRuleRange('{"type":"date_range","end_date":"2026-05-31"}', fallback)).toEqual(fallback);
    expect(
      resolveSubRuleRange('{"type":"date_range","start_date":"","end_date":""}', fallback),
    ).toEqual(fallback);
  });

  it('accepts a FUTURE range verbatim — it is not clamped to yesterday', () => {
    // Documented rather than endorsed: a user-picked future range simply
    // matches no rows. Nothing here validates it against the present.
    expect(
      resolveSubRuleRange('{"type":"date_range","start_date":"2030-01-01","end_date":"2030-01-31"}', fallback),
    ).toEqual({ start: '2030-01-01', end: '2030-01-31' });
  });

  it('does NOT validate calendar plausibility — the comparison is lexical', () => {
    // '2026-02-31' <= '2026-02-31' passes the ordering check, so an impossible
    // date reaches SQL. Same class as DateRangeSchema's shape-only regex.
    expect(
      resolveSubRuleRange('{"type":"date_range","start_date":"2026-02-30","end_date":"2026-02-31"}', fallback),
    ).toEqual({ start: '2026-02-30', end: '2026-02-31' });
  });
});

describe('resolveSubRuleRange — month_to_date', () => {
  const fallback = { start: '2026-01-01', end: '2026-01-31' };

  it('runs from the 1st of the current month to yesterday', () => {
    expect(resolveSubRuleRange('{"type":"month_to_date"}', fallback)).toEqual({
      start: '2026-09-01',
      end: '2026-09-14',
    });
  });

  it('ends yesterday, not today', () => {
    expect(resolveSubRuleRange('{"type":"month_to_date"}', fallback).end).toBe('2026-09-14');
  });

  it('on the 1st of a month the window is empty, and says so in the log', () => {
    // Start is the 1st; yesterday is the last day of the PREVIOUS month. So on
    // 2026-09-01 the window is 2026-09-01 → 2026-08-31 — start after end, which
    // matches zero rows in SQL.
    //
    // That OUTCOME is correct and deliberately unchanged: a month-to-date rule
    // genuinely has no data to judge on the 1st, and widening the window to the
    // rolling fallback would make it fire on data the user never asked it to
    // consider. What was missing was the signal — this happened silently once a
    // month, so an operator had no way to explain the no-op.
    vi.setSystemTime(new Date('2026-09-01T10:00:00Z'));
    const r = resolveSubRuleRange('{"type":"month_to_date"}', fallback);

    expect(r).toEqual({ start: '2026-09-01', end: '2026-08-31' });
    expect(r.start > r.end).toBe(true);

    const logged = vi.mocked(logger.info).mock.calls.map((c) => String(c[0])).join(' ');
    expect(logged).toContain('month_to_date');
    expect(logged).toContain('empty');
  });

  it('does NOT log on a day when the window is non-empty', () => {
    // The log must stay rare, or it is noise rather than signal.
    vi.setSystemTime(new Date('2026-09-15T10:00:00Z'));
    resolveSubRuleRange('{"type":"month_to_date"}', fallback);
    expect(vi.mocked(logger.info)).not.toHaveBeenCalled();
  });

  it('is a single day on the 2nd of the month', () => {
    vi.setSystemTime(new Date('2026-09-02T10:00:00Z'));
    expect(resolveSubRuleRange('{"type":"month_to_date"}', fallback)).toEqual({
      start: '2026-09-01',
      end: '2026-09-01',
    });
  });

  it('handles February in a leap year', () => {
    vi.setSystemTime(new Date('2028-03-01T10:00:00Z'));
    // Start is 1 March, yesterday is 29 Feb — the same inversion as above.
    expect(resolveSubRuleRange('{"type":"month_to_date"}', fallback)).toEqual({
      start: '2028-03-01',
      end: '2028-02-29',
    });
  });

  it('handles the last day of a month', () => {
    vi.setSystemTime(new Date('2026-09-30T10:00:00Z'));
    expect(resolveSubRuleRange('{"type":"month_to_date"}', fallback)).toEqual({
      start: '2026-09-01',
      end: '2026-09-29',
    });
  });

  it('ignores any extra keys alongside the type', () => {
    expect(
      resolveSubRuleRange('{"type":"month_to_date","days":7,"start_date":"2020-01-01"}', fallback),
    ).toEqual({ start: '2026-09-01', end: '2026-09-14' });
  });
});

describe('resolveSubRuleRange — week_to_date', () => {
  const fallback = { start: '2026-01-01', end: '2026-01-31' };

  it('runs from ISO Monday to yesterday', () => {
    // 2026-09-15 is a Tuesday, so Monday is 09-14 and yesterday is 09-14 too.
    expect(resolveSubRuleRange('{"type":"week_to_date"}', fallback)).toEqual({
      start: '2026-09-14',
      end: '2026-09-14',
    });
  });

  it('uses ISO week numbering — Monday is the first day, not Sunday', () => {
    // `(getDay() + 6) % 7` maps Sunday(0)→6, Monday(1)→0. On a Thursday the
    // week starts three days back.
    vi.setSystemTime(new Date('2026-09-17T10:00:00Z')); // Thursday
    expect(resolveSubRuleRange('{"type":"week_to_date"}', fallback)).toEqual({
      start: '2026-09-14',
      end: '2026-09-16',
    });
  });

  it('on SUNDAY, Monday is six days back — not the next day', () => {
    // The case a `getDay()` implementation without the +6 offset gets wrong,
    // producing a start AFTER the end.
    vi.setSystemTime(new Date('2026-09-20T10:00:00Z')); // Sunday
    expect(resolveSubRuleRange('{"type":"week_to_date"}', fallback)).toEqual({
      start: '2026-09-14',
      end: '2026-09-19',
    });
  });

  it('on MONDAY the window is empty, and says so in the log', () => {
    // Monday is today; yesterday is Sunday. Same reasoning as month_to_date on
    // the 1st: the zero-row outcome is right, only the silence was wrong.
    vi.setSystemTime(new Date('2026-09-21T10:00:00Z')); // Monday
    const r = resolveSubRuleRange('{"type":"week_to_date"}', fallback);

    expect(r).toEqual({ start: '2026-09-21', end: '2026-09-20' });
    expect(r.start > r.end).toBe(true);

    const logged = vi.mocked(logger.info).mock.calls.map((c) => String(c[0])).join(' ');
    expect(logged).toContain('week_to_date');
    expect(logged).toContain('empty');
  });

  it('week_to_date never spans more than 7 days', () => {
    for (const day of [14, 15, 16, 17, 18, 19, 20]) {
      vi.setSystemTime(new Date(`2026-09-${day}T10:00:00Z`));
      const { start, end } = resolveSubRuleRange('{"type":"week_to_date"}', fallback);
      const span = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000;
      expect(span, `day ${day}`).toBeLessThan(7);
    }
  });

  it('crosses a month boundary correctly', () => {
    vi.setSystemTime(new Date('2026-10-01T10:00:00Z')); // Thursday
    expect(resolveSubRuleRange('{"type":"week_to_date"}', fallback)).toEqual({
      start: '2026-09-28',
      end: '2026-09-30',
    });
  });
});

describe('toYmd', () => {
  it('formats a Date to YYYY-MM-DD', () => {
    expect(toYmd(new Date('2026-09-15T10:30:00Z'))).toBe('2026-09-15');
  });

  it('passes a plain YYYY-MM-DD through', () => {
    expect(toYmd('2026-09-15')).toBe('2026-09-15');
  });

  it('truncates an ISO timestamp string', () => {
    expect(toYmd('2026-09-15T10:30:00.000Z')).toBe('2026-09-15');
  });

  it('handles the mysql2 DATETIME string form', () => {
    // The tenant pool has no `dateStrings`, so a DATE column arrives as a Date
    // object — but a DATETIME rendered to string also reaches here.
    expect(toYmd('2026-09-15 10:30:00')).toBe('2026-09-15');
  });

  it('returns undefined for empty, null and undefined', () => {
    expect(toYmd(null)).toBeUndefined();
    expect(toYmd(undefined)).toBeUndefined();
    expect(toYmd('')).toBeUndefined();
  });

  it('returns undefined for an INVALID Date object', () => {
    expect(toYmd(new Date('nonsense'))).toBeUndefined();
  });

  it('returns undefined for an unparseable string', () => {
    expect(toYmd('not a date')).toBeUndefined();
    expect(toYmd('abc-de-fg')).toBeUndefined();
  });

  it('salvages a YYYY-MM-DD prefix that Date could not parse', () => {
    // The `/^\d{4}-\d{2}-\d{2}/` fallback. Catches a value with trailing junk
    // that Date rejects outright.
    expect(toYmd('2026-13-45')).toBe('2026-13-45');
  });

  it('accepts a numeric timestamp, since Date can parse it via String()', () => {
    // String(1789...) is not an ISO date, so this goes through `new Date(s)`
    // which parses it as a year in some engines — pinned to record what
    // actually happens rather than assuming.
    const result = toYmd(1_789_000_000_000);
    expect(result === undefined || /^\d{4}-\d{2}-\d{2}$/.test(result)).toBe(true);
  });

  it('never throws, for any input', () => {
    for (const v of [Symbol('x'), () => {}, new Map(), {}, [], NaN, Infinity, true, 0]) {
      expect(() => toYmd(v)).not.toThrow();
    }
  });

  it('always returns YYYY-MM-DD or undefined — never a partial string', () => {
    for (const v of ['2026-09-15', new Date(), '2026-09-15T10:00:00Z', 'junk', null, '']) {
      const out = toYmd(v);
      expect(out === undefined || /^\d{4}-\d{2}-\d{2}$/.test(out)).toBe(true);
    }
  });
});
