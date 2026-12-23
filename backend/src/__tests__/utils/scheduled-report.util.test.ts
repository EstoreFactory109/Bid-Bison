import { describe, it, expect } from 'vitest';
import {
  normalizeScheduleInput, latestSlotMs, dueSlot, periodFor, describeSchedule, isoWeekday, MAX_LATE_MS, type ScheduleSpec,
} from '../../utils/scheduled-report.util.js';

const base = { marketplace_id: 'ATVPDKIKX0DER', recipients: ['a@b.com'] };
const monday8: ScheduleSpec = { cadence: 'weekly', weekday: 1, day_of_month: null, send_hour: 8, timezone: 'UTC' };
const utc = (s: string) => Date.parse(s);

describe('normalizeScheduleInput', () => {
  it('fills defaults: weekly Monday 08:00 UTC, last 7 days, PDF', () => {
    const r = normalizeScheduleInput(base);
    expect(r).toMatchObject({ value: { kind: 'pdf', cadence: 'weekly', weekday: 1, send_hour: 8, timezone: 'UTC', period_days: 7, enabled: true } });
  });
  it('accepts a comma / space separated recipient string, lowercases and de-duplicates', () => {
    const r = normalizeScheduleInput({ ...base, recipients: 'A@B.com, c@d.org  a@b.com' });
    expect('value' in r && r.value.recipients).toEqual(['a@b.com', 'c@d.org']);
  });
  it.each([
    [{ ...base, recipients: [] }, 'at least one'],
    [{ ...base, recipients: ['nope'] }, 'not an email'],
    [{ ...base, recipients: Array.from({ length: 11 }, (_, i) => `u${i}@x.com`) }, 'At most'],
    [{ ...base, marketplace_id: '' }, 'marketplace'],
    [{ ...base, kind: 'doc' }, 'PDF or a slide deck'],
    [{ ...base, send_hour: 24 }, '0 to 23'],
    [{ ...base, timezone: 'Mars/Base' }, 'time zone'],
    [{ ...base, weekday: 8 }, 'weekday'],
    [{ ...base, cadence: 'monthly', day_of_month: 31 }, '1 to 28'],
    [{ ...base, period_days: 91 }, '1 to 90'],
  ])('refuses %j', (body, text) => {
    const r = normalizeScheduleInput(body);
    expect('error' in r && r.error).toContain(text);
  });
  it('keeps unsent fields on an update', () => {
    const cur = (normalizeScheduleInput({ ...base, send_hour: 6, name: 'Weekly' }) as { value: never }).value;
    const r = normalizeScheduleInput({ kind: 'deck' }, cur);
    expect(r).toMatchObject({ value: { kind: 'deck', send_hour: 6, name: 'Weekly', recipients: ['a@b.com'] } });
  });
  it('monthly keeps the day and drops the weekday', () => {
    const r = normalizeScheduleInput({ ...base, cadence: 'monthly', day_of_month: 5 });
    expect(r).toMatchObject({ value: { weekday: null, day_of_month: 5 } });
  });
});

describe('latestSlotMs', () => {
  it('finds this Monday 08:00 once it has passed', () => {
    // 2026-12-14 is a Monday.
    expect(latestSlotMs(utc('2026-12-14T09:30:00Z'), monday8)).toBe(utc('2026-12-14T08:00:00Z'));
  });
  it('before Monday 08:00 the latest slot is last Monday', () => {
    expect(latestSlotMs(utc('2026-12-14T07:59:00Z'), monday8)).toBe(utc('2026-12-07T08:00:00Z'));
  });
  it('works in another zone (Kolkata is UTC+5:30)', () => {
    const s = { ...monday8, timezone: 'Asia/Kolkata' };
    expect(latestSlotMs(utc('2026-12-14T03:00:00Z'), s)).toBe(utc('2026-12-14T02:30:00Z'));
  });
  it('monthly: the 1st at 08:00', () => {
    const s: ScheduleSpec = { cadence: 'monthly', weekday: null, day_of_month: 1, send_hour: 8, timezone: 'UTC' };
    expect(latestSlotMs(utc('2026-12-16T10:00:00Z'), s)).toBe(utc('2026-12-01T08:00:00Z'));
  });
});

describe('dueSlot', () => {
  const spec = { ...monday8, last_sent_at: null as number | null, created_at: utc('2026-12-01T00:00:00Z') / 1000 };
  it('is due in the hour after the slot and returns that slot', () => {
    expect(dueSlot(utc('2026-12-14T08:10:00Z'), spec)).toBe(utc('2026-12-14T08:00:00Z'));
  });
  it('is not due once sent for that slot', () => {
    expect(dueSlot(utc('2026-12-14T09:10:00Z'), { ...spec, last_sent_at: utc('2026-12-14T08:12:00Z') / 1000 })).toBeNull();
  });
  it('is due again for the next slot', () => {
    expect(dueSlot(utc('2026-12-21T08:10:00Z'), { ...spec, last_sent_at: utc('2026-12-14T08:12:00Z') / 1000 })).toBe(utc('2026-12-21T08:00:00Z'));
  });
  it('skips a slot missed by more than the late limit', () => {
    expect(dueSlot(utc('2026-12-14T08:00:00Z') + MAX_LATE_MS + 60_000, spec)).toBeNull();
  });
  it('does not send a slot from before the schedule was saved', () => {
    expect(dueSlot(utc('2026-12-14T09:00:00Z'), { ...spec, created_at: utc('2026-12-14T08:30:00Z') / 1000 })).toBeNull();
  });
});

describe('periodFor and describeSchedule', () => {
  it('is the N full days ending yesterday in the zone', () => {
    expect(periodFor(utc('2026-12-14T09:00:00Z'), 'UTC', 7)).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    // 20:00 UTC on the 14th is already the 15th in Kolkata.
    expect(periodFor(utc('2026-12-14T20:00:00Z'), 'Asia/Kolkata', 1)).toEqual({ from: '2026-12-14', to: '2026-12-14' });
  });
  it('describes a schedule in words', () => {
    expect(describeSchedule(monday8)).toBe('every Monday at 08:00 (UTC)');
    expect(describeSchedule({ cadence: 'monthly', weekday: null, day_of_month: 2, send_hour: 6, timezone: 'UTC' })).toBe('on the 2nd of each month at 06:00 (UTC)');
  });
  it('isoWeekday', () => { expect(isoWeekday('2026-12-14')).toBe(1); expect(isoWeekday('2026-12-20')).toBe(7); });
});
