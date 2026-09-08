/**
 * Tests for the Rule Book schedule predicate.
 *
 * The contract is "the screen and the behaviour agree", so the cases are written
 * from the form's own options: Daily, every N days, every N weeks on chosen
 * weekdays.
 *
 * The other half of the contract is that NOTHING silently stops a rule. A missing,
 * half-saved or nonsensical schedule has to keep running daily — a customer whose
 * automation goes quiet because of a schedule bug loses money, while one whose
 * rule runs on a day it need not have loses nothing.
 */

import { describe, expect, it } from 'vitest';
import {
  WEEKDAY_NAMES,
  isRuleDueToday,
  nextDueDate,
  parseWeekDays,
  weekdayNameOf,
} from '../../utils/rule-schedule.util.js';

/** 2026-09-07 is a Monday; the week that follows it is used throughout. */
const MON = '2026-09-07';
const TUE = '2026-09-08';
const WED = '2026-09-09';
const THU = '2026-09-10';
const SUN = '2026-09-13';
const NEXT_MON = '2026-09-14';

/** Unix seconds for a YYYY-MM-DD date. */
const at = (ymd: string) => Date.UTC(
  Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)),
) / 1000;

describe('weekdayNameOf', () => {
  it('names the weekday in UTC', () => {
    expect(weekdayNameOf(MON)).toBe('monday');
    expect(weekdayNameOf(TUE)).toBe('tuesday');
    expect(weekdayNameOf(SUN)).toBe('sunday');
  });

  it('returns undefined for an unparseable date rather than guessing', () => {
    expect(weekdayNameOf('not-a-date')).toBeUndefined();
    expect(weekdayNameOf('')).toBeUndefined();
  });

  it('lists the weekdays in the order the form shows them, Sunday first', () => {
    expect(WEEKDAY_NAMES[0]).toBe('sunday');
    expect(WEEKDAY_NAMES).toHaveLength(7);
  });
});

describe('parseWeekDays', () => {
  it('reads the JSON string the column actually stores', () => {
    expect([...parseWeekDays('["monday","thursday"]')]).toEqual(['monday', 'thursday']);
  });

  it('reads an already-parsed array', () => {
    expect([...parseWeekDays(['friday'])]).toEqual(['friday']);
  });

  it('accepts mixed case and short forms, because the column is free text', () => {
    expect([...parseWeekDays('["Monday","TUE","wed"]')]).toEqual(['monday', 'tuesday', 'wednesday']);
  });

  it('falls back to a comma-separated list when the value is not JSON', () => {
    expect([...parseWeekDays('monday,friday')]).toEqual(['monday', 'friday']);
  });

  it('drops values that are not weekdays instead of inventing one', () => {
    expect([...parseWeekDays('["monday","someday",""]')]).toEqual(['monday']);
  });

  it('returns empty for every "nothing chosen" shape', () => {
    for (const empty of ['', '[]', null, undefined, 0, {}]) {
      expect(parseWeekDays(empty).size).toBe(0);
    }
  });
});

describe('isRuleDueToday — Daily', () => {
  it('is due every day', () => {
    for (const day of [MON, TUE, WED, SUN]) {
      expect(isRuleDueToday({ schedule_type: 'daily' }, day).due).toBe(true);
    }
  });

  it('ignores the leftover day fields a daily rule may still carry', () => {
    // Switching the form back to Daily clears these, but rows saved by older
    // builds can still hold them.
    const v = isRuleDueToday(
      { schedule_type: 'daily', schedule_day_name: 'weeks', schedule_week_days: '["friday"]' },
      MON,
    );
    expect(v.due).toBe(true);
  });
});

describe('isRuleDueToday — every N days', () => {
  const cfg = (n: number, lastRun?: string) => ({
    schedule_type: 'custom_schedule',
    schedule_day_name: 'days',
    schedule_day: n,
    ...(lastRun && { previous_execution_time: at(lastRun) }),
  });

  it('is due when the gap has been reached', () => {
    const v = isRuleDueToday(cfg(3, MON), THU); // Mon → Thu is 3 days
    expect(v.due).toBe(true);
    expect(v.reason).toContain('3 days since the last run');
  });

  it('is due when the gap has been exceeded, so a missed sweep self-heals', () => {
    expect(isRuleDueToday(cfg(3, MON), NEXT_MON).due).toBe(true);
  });

  it('is NOT due before the gap is reached, and says how far off it is', () => {
    const v = isRuleDueToday(cfg(3, MON), WED); // 2 of 3 days
    expect(v.due).toBe(false);
    expect(v.reason).toContain('only 2 of 3 days');
    expect(v.reason).toContain(MON);
  });

  it('is not due on the same day it already ran', () => {
    expect(isRuleDueToday(cfg(3, MON), MON).due).toBe(false);
  });

  it('runs immediately when it has never run, rather than waiting out the gap', () => {
    const v = isRuleDueToday(cfg(7), MON);
    expect(v.due).toBe(true);
    expect(v.reason).toContain('has not run yet');
  });

  it('treats every 1 day as daily', () => {
    // Including the same-day case: a retried sweep must not be skipped for a rule
    // the seller asked to run every day.
    expect(isRuleDueToday(cfg(1, MON), MON).due).toBe(true);
    expect(isRuleDueToday(cfg(1, MON), TUE).due).toBe(true);
  });

  it('runs rather than freezing when the stored last run is in the future', () => {
    const v = isRuleDueToday(cfg(3, NEXT_MON), MON);
    expect(v.due).toBe(true);
    expect(v.reason).toContain('future');
  });

  it('runs daily when N is missing or nonsensical', () => {
    for (const n of [undefined, null, 0, -4, Number.NaN, 'abc']) {
      const v = isRuleDueToday(
        { schedule_type: 'custom_schedule', schedule_day_name: 'days', schedule_day: n, previous_execution_time: at(MON) },
        TUE,
      );
      expect(v.due).toBe(true);
    }
  });
});

describe('isRuleDueToday — every N weeks on chosen weekdays', () => {
  const cfg = (n: number, days: string[], created?: string) => ({
    schedule_type: 'custom_schedule',
    schedule_day_name: 'weeks',
    schedule_day: n,
    schedule_week_days: JSON.stringify(days),
    ...(created && { created_at: at(created) }),
  });

  it('runs on a chosen weekday', () => {
    const v = isRuleDueToday(cfg(1, ['monday', 'thursday']), MON);
    expect(v.due).toBe(true);
    expect(v.reason).toContain('monday');
  });

  it('does NOT run on a weekday that was not chosen, and names the ones that were', () => {
    const v = isRuleDueToday(cfg(1, ['monday', 'thursday']), TUE);
    expect(v.due).toBe(false);
    expect(v.reason).toContain('today is tuesday');
    expect(v.reason).toContain('monday, thursday');
  });

  it('runs on every chosen weekday of the week, not just the first', () => {
    const c = cfg(1, ['monday', 'wednesday', 'sunday']);
    expect(isRuleDueToday(c, MON).due).toBe(true);
    expect(isRuleDueToday(c, WED).due).toBe(true);
    expect(isRuleDueToday(c, SUN).due).toBe(true);
    expect(isRuleDueToday(c, TUE).due).toBe(false);
    expect(isRuleDueToday(c, THU).due).toBe(false);
  });

  describe('the N-week cycle, counted from the week the rule was created', () => {
    // Created in the week of MON, so that week is cycle 0 and the next is cycle 1.
    const fortnightly = cfg(2, ['monday'], MON);

    it('runs in the creation week', () => {
      expect(isRuleDueToday(fortnightly, MON).due).toBe(true);
    });

    it('skips the week in between, and says which week it is', () => {
      const v = isRuleDueToday(fortnightly, NEXT_MON);
      expect(v.due).toBe(false);
      expect(v.reason).toContain('week 2 of an every-2-weeks cycle');
    });

    it('runs again two weeks on', () => {
      expect(isRuleDueToday(fortnightly, '2026-09-21').due).toBe(true);
      expect(isRuleDueToday(fortnightly, '2026-10-05').due).toBe(true);
    });

    it('is anchored to creation, not to the last run, so a missed week cannot flip the cycle', () => {
      const missedAWeek = { ...fortnightly, previous_execution_time: at('2026-08-01') };
      expect(isRuleDueToday(missedAWeek, '2026-09-21').due).toBe(true);
      expect(isRuleDueToday(missedAWeek, NEXT_MON).due).toBe(false);
    });

    it('still honours the weekday inside a skipped week', () => {
      // Wrong week AND wrong weekday — the weekday is reported, being the plainer reason.
      const v = isRuleDueToday(cfg(2, ['monday'], MON), '2026-09-15');
      expect(v.due).toBe(false);
      expect(v.reason).toContain('today is tuesday');
    });

    it('runs on every chosen weekday of an active week', () => {
      const c = cfg(2, ['monday', 'thursday'], MON);
      expect(isRuleDueToday(c, MON).due).toBe(true);
      expect(isRuleDueToday(c, THU).due).toBe(true);
    });

    it('counts a rule created mid-week from that week, not from the day', () => {
      // Created on Wednesday, scheduled for Monday, every 2 weeks: the Monday of
      // the creation week has already passed, so the first run is the Monday two
      // weeks later — never the Monday in between.
      const c = cfg(2, ['monday'], WED);
      expect(isRuleDueToday(c, NEXT_MON).due).toBe(false);
      expect(isRuleDueToday(c, '2026-09-21').due).toBe(true);
    });
  });

  it('runs on the chosen weekdays when there is no creation date to count from', () => {
    const v = isRuleDueToday(cfg(2, ['monday']), MON);
    expect(v.due).toBe(true);
    expect(v.reason).toContain('no creation date');
  });

  it('runs daily when no weekday was chosen', () => {
    const v = isRuleDueToday(
      { schedule_type: 'custom_schedule', schedule_day_name: 'weeks', schedule_day: 1, schedule_week_days: '[]' },
      TUE,
    );
    expect(v.due).toBe(true);
    expect(v.reason).toContain('no weekdays chosen');
  });
});

describe('isRuleDueToday — nothing silently stops a rule', () => {
  it('runs daily with no schedule at all', () => {
    for (const empty of [{}, { schedule_type: null }, { schedule_type: '' }]) {
      const v = isRuleDueToday(empty, TUE);
      expect(v.due).toBe(true);
      expect(v.reason).toContain('runs daily');
    }
  });

  it('runs daily for an unrecognised schedule type', () => {
    expect(isRuleDueToday({ schedule_type: 'hourly' }, TUE).due).toBe(true);
  });

  it('runs daily for a custom schedule whose unit was never saved', () => {
    const v = isRuleDueToday({ schedule_type: 'custom_schedule', schedule_day: 3 }, TUE);
    expect(v.due).toBe(true);
    expect(v.reason).toContain('unrecognised schedule unit');
  });

  it('runs daily for an unrecognised unit', () => {
    expect(isRuleDueToday(
      { schedule_type: 'custom_schedule', schedule_day_name: 'months', schedule_day: 2 },
      TUE,
    ).due).toBe(true);
  });

  it('is case- and whitespace-insensitive about the stored strings', () => {
    const v = isRuleDueToday(
      { schedule_type: ' Custom_Schedule ', schedule_day_name: ' WEEKS ', schedule_day: 1, schedule_week_days: '["Tuesday"]' },
      TUE,
    );
    expect(v.due).toBe(true);
  });

  it('runs rather than skipping when today is unreadable', () => {
    expect(isRuleDueToday(
      { schedule_type: 'custom_schedule', schedule_day_name: 'weeks', schedule_day: 1, schedule_week_days: '["monday"]' },
      'garbage',
    ).due).toBe(true);
  });
});

describe('nextDueDate', () => {
  it('is tomorrow for a daily rule', () => {
    expect(nextDueDate({ schedule_type: 'daily' }, MON)).toBe(TUE);
  });

  it('is N days on for an every-N-days rule', () => {
    expect(nextDueDate(
      { schedule_type: 'custom_schedule', schedule_day_name: 'days', schedule_day: 3 },
      MON,
    )).toBe(THU);
  });

  it('is the next chosen weekday for a weekly rule', () => {
    expect(nextDueDate(
      { schedule_type: 'custom_schedule', schedule_day_name: 'weeks', schedule_day: 1, schedule_week_days: '["thursday"]' },
      MON,
    )).toBe(THU);
  });

  it('skips the off week for a fortnightly rule', () => {
    expect(nextDueDate(
      {
        schedule_type: 'custom_schedule', schedule_day_name: 'weeks', schedule_day: 2,
        schedule_week_days: '["monday"]', created_at: at(MON),
      },
      MON,
    )).toBe('2026-09-21');
  });

  it('agrees with the predicate the worker uses — the point of walking days', () => {
    const cfg = {
      schedule_type: 'custom_schedule', schedule_day_name: 'weeks', schedule_day: 3,
      schedule_week_days: '["tuesday","friday"]', created_at: at(MON),
    };
    const next = nextDueDate(cfg, MON);
    expect(next).not.toBeNull();
    expect(isRuleDueToday({ ...cfg, previous_execution_time: at(MON) }, next!).due).toBe(true);
  });

  it('returns null rather than a guess when the last-run date is unusable', () => {
    expect(nextDueDate({ schedule_type: 'daily' }, 'garbage')).toBeNull();
  });
});
