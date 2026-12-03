import { describe, it, expect } from 'vitest';
import { CATCH_UP_GRACE_MS, catchUpDue, dailyPatternOf, lastDailySlot, ruleEvalSlotDay } from '../../utils/schedule-catchup.util.js';

const at = (iso: string) => new Date(iso);

describe('lastDailySlot', () => {
  it('is today when the slot has passed', () => {
    expect(lastDailySlot(at('2026-12-03T13:25:00Z'), 21, 12).toISOString()).toBe('2026-12-03T12:21:00.000Z');
  });

  it('is yesterday when today\'s slot is still ahead', () => {
    expect(lastDailySlot(at('2026-12-03T07:00:00Z'), 21, 12).toISOString()).toBe('2026-12-02T12:21:00.000Z');
  });

  it('crosses a month end', () => {
    expect(lastDailySlot(at('2026-12-01T01:00:00Z'), 5, 12).toISOString()).toBe('2026-11-30T12:05:00.000Z');
  });
});

describe('catchUpDue', () => {
  const base = { minute: 21, hour: 12 };

  it('runs a job whose slot passed more than the grace ago with no run since', () => {
    // 3 Dec 16:00 UTC: today's slot (12:21) is 3h39m old, the last run was 1 Dec.
    expect(catchUpDue({ now: at('2026-12-03T16:00:00Z'), lastRunMs: at('2026-12-01T12:22:00Z').getTime(), ...base })).toBe(true);
  });

  it('waits while the job is inside the grace period', () => {
    expect(catchUpDue({ now: at('2026-12-03T13:25:00Z'), lastRunMs: at('2026-12-01T12:22:00Z').getTime(), ...base })).toBe(false);
  });

  it('does nothing when the job ran after its slot', () => {
    expect(catchUpDue({ now: at('2026-12-03T16:00:00Z'), lastRunMs: at('2026-12-03T12:22:00Z').getTime(), ...base })).toBe(false);
  });

  it('never queues a job with no record of a run', () => {
    expect(catchUpDue({ now: at('2026-12-03T16:00:00Z'), lastRunMs: null, ...base })).toBe(false);
  });

  it('uses yesterday\'s slot before today\'s has come', () => {
    // 07:00 UTC on 3 Dec: the last slot is 2 Dec 12:21, 18h39m ago; the last run was 1 Dec.
    expect(catchUpDue({ now: at('2026-12-03T07:00:00Z'), lastRunMs: at('2026-12-01T12:22:00Z').getTime(), ...base })).toBe(true);
    expect(catchUpDue({ now: at('2026-12-03T07:00:00Z'), lastRunMs: at('2026-12-02T12:22:00Z').getTime(), ...base })).toBe(false);
  });

  it('honours a custom grace', () => {
    const now = at('2026-12-03T12:30:00Z');
    const lastRunMs = at('2026-12-02T12:22:00Z').getTime();
    expect(catchUpDue({ now, lastRunMs, ...base })).toBe(false);
    expect(catchUpDue({ now, lastRunMs, ...base, graceMs: 60_000 })).toBe(true);
    expect(CATCH_UP_GRACE_MS).toBeGreaterThan(60_000);
  });
});

describe('dailyPatternOf', () => {
  it('reads a plain daily pattern', () => {
    expect(dailyPatternOf('21 12 * * *')).toEqual({ minute: 21, hour: 12 });
  });

  it('refuses anything else', () => {
    expect(dailyPatternOf('*/15 * * * *')).toBeNull();
    expect(dailyPatternOf('5 */4 * * *')).toBeNull();
    expect(dailyPatternOf('61 12 * * *')).toBeNull();
    expect(dailyPatternOf(undefined)).toBeNull();
  });
});

describe('ruleEvalSlotDay', () => {
  it('gives the scheduled run and a same-day catch-up the same day', () => {
    expect(ruleEvalSlotDay(at('2026-12-03T12:21:00Z'))).toBe('2026-12-03');
    expect(ruleEvalSlotDay(at('2026-12-03T18:00:00Z'))).toBe('2026-12-03');
  });

  it('lets a catch-up after midnight share the missed run' + "'" + 's day, not the next one' + "'" + 's', () => {
    expect(ruleEvalSlotDay(at('2026-12-04T00:30:00Z'))).toBe('2026-12-03');
    expect(ruleEvalSlotDay(at('2026-12-04T12:21:00Z'))).toBe('2026-12-04');
  });
});
