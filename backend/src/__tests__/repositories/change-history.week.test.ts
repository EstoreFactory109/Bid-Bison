/**
 * Tests for the week boundaries the whole change-history screen is built on.
 *
 * Every summary row, every rollup and every undo is scoped by `week_start`, so an off-by-one
 * here does not produce a slightly wrong chart — it silently moves a day's changes into the
 * wrong week, and an undo of "last week" then touches entities from this one.
 *
 * Monday-start, UTC, matching the logs' own `date` column.
 */
import { describe, it, expect } from 'vitest';
import { weekStartOf, weekEndOf, ymdOfDbDate } from '../../repositories/change-history.repository.js';

describe('weekStartOf', () => {
  it('returns the day itself for a Monday', () => {
    expect(weekStartOf('2026-10-05')).toBe('2026-10-05'); // a Monday
  });

  it('walks back to Monday from mid-week', () => {
    expect(weekStartOf('2026-10-07')).toBe('2026-10-05'); // Wednesday
    expect(weekStartOf('2026-10-10')).toBe('2026-10-05'); // Saturday
  });

  it('keeps Sunday in the week that is ending, not the one about to start', () => {
    // The off-by-one that matters: a naive `getUTCDay()` shift puts Sunday at the START of
    // the following week, so Sunday's changes vanish from the week a seller just reviewed
    // and reappear in one that has not happened yet.
    expect(weekStartOf('2026-10-11')).toBe('2026-10-05');
    expect(weekStartOf('2026-10-12')).toBe('2026-10-12'); // the next Monday
  });

  it('crosses a month boundary', () => {
    expect(weekStartOf('2026-11-01')).toBe('2026-10-26'); // Sunday 1 Nov
  });

  it('crosses a year boundary', () => {
    expect(weekStartOf('2027-01-01')).toBe('2026-12-28'); // Friday 1 Jan
  });
});

describe('weekEndOf', () => {
  it('is the Sunday six days on', () => {
    expect(weekEndOf('2026-10-05')).toBe('2026-10-11');
  });

  it('round-trips with weekStartOf for every day of a week', () => {
    const days = [
      '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08',
      '2026-10-09', '2026-10-10', '2026-10-11',
    ];
    for (const d of days) {
      const start = weekStartOf(d);
      expect(start <= d).toBe(true);
      expect(weekEndOf(start) >= d).toBe(true);
    }
  });

  it('produces seven-day windows that neither overlap nor leave a gap', () => {
    // Walked across a month so a DST-style one-hour slip would show up as a duplicated or
    // skipped day rather than passing unnoticed.
    let cursor = weekStartOf('2026-03-01');
    for (let i = 0; i < 8; i++) {
      const end = weekEndOf(cursor);
      const next = new Date(`${end}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      const nextStart = next.toISOString().slice(0, 10);
      expect(weekStartOf(nextStart)).toBe(nextStart);
      cursor = nextStart;
    }
  });
});

describe('ymdOfDbDate', () => {
  // mysql2 returns a DATE column as a JS Date at local midnight. Reading it with
  // String(d).slice(0, 10) gave "Mon Oct 13", which crashed the Autopilot before/after block.
  it('reads a DATE that mysql2 returned as a Date', () => {
    expect(ymdOfDbDate(new Date(2026, 9, 12))).toBe('2026-10-12');
  });
  it('keeps a string date as it is', () => {
    expect(ymdOfDbDate('2026-10-12')).toBe('2026-10-12');
    expect(ymdOfDbDate('2026-10-12T00:00:00.000Z')).toBe('2026-10-12');
  });
  it('gives an empty string for nothing or an invalid date', () => {
    expect(ymdOfDbDate(null)).toBe('');
    expect(ymdOfDbDate(new Date('nope'))).toBe('');
  });
});
