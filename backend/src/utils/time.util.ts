/**
 * time.util.ts — small date/time helpers shared across services, repositories and
 * workers. Leaf module: imports nothing, so anything can use it without a cycle.
 */

/** Current Unix time in whole seconds. */
export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** The UTC calendar date of `d`, YYYY-MM-DD. Throws RangeError on an invalid Date. */
export function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Today's UTC calendar date, YYYY-MM-DD. */
export function todayYmd(): string {
  return new Date().toISOString().slice(0, 10);
}

/** `date` (YYYY-MM-DD) shifted by `days`, YYYY-MM-DD. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * `date` (YYYY-MM-DD) shifted by `days` calendar days through setUTCDate, YYYY-MM-DD.
 * Unlike `addDays`, a fractional `days` is truncated (setUTCDate takes an integer).
 */
export function shiftYmdUtc(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Days from one YYYY-MM-DD date to another (positive when `to` is later). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * A DATE column value as YYYY-MM-DD. mysql2 returns DATE columns as Date objects (the
 * tenant pool has no dateStrings); an ISO string or a YYYY-MM-DD string also works.
 * Undefined for empty or invalid input.
 */
export function dateValueToYmd(v: unknown): string | undefined {
  if (v == null || v === '') return undefined;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : v.toISOString().slice(0, 10);
  const s = String(v);
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : undefined;
}
