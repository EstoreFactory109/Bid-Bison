/**
 * Scheduled reports (Aakaar list #93): which saved schedules are due, and what period each
 * report covers. Pure (the sweep in services/scheduled-report.service.ts only reads and sends),
 * so the timing rules are testable. A schedule is "every Monday 08:00 in <zone>" or "the 1st of
 * every month"; the slot is the most recent such moment that has already passed.
 */
import { addDays } from './time.util.js';
import { ymdInZone, zoneMidnightMs } from './zone-time.util.js';

export const REPORT_KINDS = ['pdf', 'deck'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export const CADENCES = ['weekly', 'monthly'] as const;
export type Cadence = (typeof CADENCES)[number];

export const MAX_RECIPIENTS = 10;
export const MAX_PERIOD_DAYS = 90;
/** A slot missed by more than this (the server was down) is skipped: a Monday report on Thursday misleads. */
export const MAX_LATE_MS = 36 * 3_600_000;
/** Tries per slot before giving up until the next one. */
export const MAX_ATTEMPTS = 3;
/** A claim younger than this may still be running, so it is not claimed again. */
export const CLAIM_STALE_MS = 20 * 60_000;

export interface ScheduleSpec {
  cadence: Cadence;
  /** ISO weekday, 1 = Monday .. 7 = Sunday (weekly). */
  weekday: number | null;
  /** 1..28 (monthly). */
  day_of_month: number | null;
  /** 0..23 in `timezone`. */
  send_hour: number;
  timezone: string;
}

export interface ScheduleInput extends ScheduleSpec {
  name: string;
  marketplace_id: string;
  kind: ReportKind;
  period_days: number;
  recipients: string[];
  enabled: boolean;
}

const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

export function validTimezone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

/** ISO weekday (1 Monday .. 7 Sunday) of a YYYY-MM-DD calendar date. */
export function isoWeekday(ymd: string): number {
  const d = new Date(`${ymd}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** Cleans a create / update body. `partial` keeps only the fields that were sent (update). */
export function normalizeScheduleInput(body: unknown, current?: ScheduleInput): { value: ScheduleInput } | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const pick = <T>(k: string, fallback: T | undefined): unknown => (b[k] !== undefined ? b[k] : fallback);

  const marketplace_id = String(pick('marketplace_id', current?.marketplace_id) ?? '').trim();
  if (!/^[A-Z0-9]{8,20}$/.test(marketplace_id)) return { error: 'Choose a marketplace.' };

  const kind = String(pick('kind', current?.kind) ?? 'pdf') as ReportKind;
  if (!REPORT_KINDS.includes(kind)) return { error: 'The report must be a PDF or a slide deck.' };

  const cadence = String(pick('cadence', current?.cadence) ?? 'weekly') as Cadence;
  if (!CADENCES.includes(cadence)) return { error: 'Choose weekly or monthly.' };

  const send_hour = Number(pick('send_hour', current?.send_hour ?? 8));
  if (!Number.isInteger(send_hour) || send_hour < 0 || send_hour > 23) return { error: 'The hour must be 0 to 23.' };

  const timezone = String(pick('timezone', current?.timezone) ?? 'UTC').trim() || 'UTC';
  if (!validTimezone(timezone)) return { error: 'That time zone is not known.' };

  let weekday: number | null = null;
  let day_of_month: number | null = null;
  if (cadence === 'weekly') {
    weekday = Number(pick('weekday', current?.weekday ?? 1));
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) return { error: 'The weekday must be 1 (Monday) to 7 (Sunday).' };
  } else {
    day_of_month = Number(pick('day_of_month', current?.day_of_month ?? 1));
    if (!Number.isInteger(day_of_month) || day_of_month < 1 || day_of_month > 28) return { error: 'The day of the month must be 1 to 28.' };
  }

  const period_days = Number(pick('period_days', current?.period_days ?? 7));
  if (!Number.isInteger(period_days) || period_days < 1 || period_days > MAX_PERIOD_DAYS) {
    return { error: `The period must be 1 to ${MAX_PERIOD_DAYS} days.` };
  }

  const rawRecipients = pick('recipients', current?.recipients);
  const list = Array.isArray(rawRecipients) ? rawRecipients : String(rawRecipients ?? '').split(/[\s,;]+/);
  const recipients = [...new Set(list.map((r) => String(r).trim().toLowerCase()).filter(Boolean))];
  if (!recipients.length) return { error: 'Add at least one email address.' };
  if (recipients.length > MAX_RECIPIENTS) return { error: `At most ${MAX_RECIPIENTS} email addresses.` };
  const bad = recipients.find((r) => !EMAIL.test(r));
  if (bad) return { error: `"${bad}" is not an email address.` };

  const name = String(pick('name', current?.name) ?? '').trim().slice(0, 80);
  const enabled = b['enabled'] === undefined ? (current?.enabled ?? true) : Boolean(b['enabled']);

  return { value: { name, marketplace_id, kind, cadence, weekday, day_of_month, send_hour, timezone, period_days, recipients, enabled } };
}

/**
 * The most recent moment (UTC ms) this schedule was due that is not after `nowMs`, or null.
 * Looks back far enough for a monthly schedule (31 days).
 */
export function latestSlotMs(nowMs: number, s: ScheduleSpec): number | null {
  const today = ymdInZone(nowMs, s.timezone);
  for (let back = 0; back <= 32; back++) {
    const date = addDays(today, -back);
    const matches = s.cadence === 'weekly'
      ? isoWeekday(date) === s.weekday
      : Number(date.slice(8, 10)) === s.day_of_month;
    if (!matches) continue;
    const slot = zoneMidnightMs(date, s.timezone) + s.send_hour * 3_600_000;
    if (slot <= nowMs) return slot;
  }
  return null;
}

/**
 * Is a report due now? Yes when the latest slot is later than the last send, was not before the
 * schedule existed (a report saved on Monday 11:00 for 08:00 waits for next Monday), and is not
 * older than MAX_LATE_MS.
 */
export function dueSlot(
  nowMs: number,
  s: ScheduleSpec & { last_sent_at: number | null; created_at: number },
): number | null {
  const slot = latestSlotMs(nowMs, s);
  if (slot == null) return null;
  if (nowMs - slot > MAX_LATE_MS) return null;
  if (slot < s.created_at * 1000) return null;
  if (s.last_sent_at != null && s.last_sent_at * 1000 >= slot) return null;
  return slot;
}

/** The `days` full days ending yesterday in the schedule's zone. */
export function periodFor(nowMs: number, timezone: string, days: number): { from: string; to: string } {
  const to = addDays(ymdInZone(nowMs, timezone), -1);
  return { from: addDays(to, -(days - 1)), to };
}

/** "Monday 08:00 (Asia/Kolkata)" / "the 1st of each month, 08:00 (UTC)". */
export function describeSchedule(s: ScheduleSpec): string {
  const hh = `${String(s.send_hour).padStart(2, '0')}:00`;
  if (s.cadence === 'weekly') {
    const day = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][(s.weekday ?? 1) - 1];
    return `every ${day} at ${hh} (${s.timezone})`;
  }
  const n = s.day_of_month ?? 1;
  const suffix = n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th';
  return `on the ${n}${suffix} of each month at ${hh} (${s.timezone})`;
}
