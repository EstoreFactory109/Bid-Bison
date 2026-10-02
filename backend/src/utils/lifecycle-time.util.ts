/**
 * Time-zone arithmetic for lifecycle emails: "09:00 in the user's time zone,
 * N days after the entry event", the 22:00-07:00 quiet window, and the bounds of
 * the user's local day (for the one-email-per-day limit).
 *
 * Pure functions over Unix seconds and IANA zone names, built on Intl only, so
 * DST is handled by the platform's tz database rather than by fixed offsets.
 */

import { MARKETPLACE_LIST, TIMEZONE_BY_MARKETPLACE } from './marketplace.data.js';

const HOUR = 3600;
const DAY = 24 * HOUR;

/** Used when nothing about the user points at a zone: the US marketplace's own. */
export const FALLBACK_TIME_ZONE = 'America/Los_Angeles';

export function isValidTimeZone(tz: string | null | undefined): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;  // 0-23
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Wall-clock fields of a Unix-seconds instant in `tz`. */
export function localParts(unix: number, tz: string): LocalParts {
  const out: Record<string, number> = {};
  for (const p of formatterFor(tz).formatToParts(new Date(unix * 1000))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    year: out['year']!, month: out['month']!, day: out['day']!,
    hour: out['hour']!, minute: out['minute']!, second: out['second']!,
  };
}

/** Seconds `tz` is ahead of UTC at the given instant. */
function offsetSeconds(unix: number, tz: string): number {
  const p = localParts(unix, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 - unix;
}

/**
 * The Unix-seconds instant at which `tz` shows the given wall-clock time.
 * Day overflow is allowed (day 32 rolls into the next month). A time skipped by
 * a spring-forward lands just after the gap, which for 09:00 never happens in
 * practice — no zone changes its clocks at that hour.
 */
export function zonedTimeToUnix(
  year: number, month: number, day: number, hour: number, minute: number, tz: string,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute) / 1000;
  const first = guess - offsetSeconds(guess, tz);
  const second = guess - offsetSeconds(first, tz);
  return second;
}

/** `hour`:00 local time on the local calendar day `days` after `fromUnix`. */
export function localTimeDaysAfter(fromUnix: number, days: number, hour: number, tz: string): number {
  const p = localParts(fromUnix, tz);
  return zonedTimeToUnix(p.year, p.month, p.day + days, hour, 0, tz);
}

/**
 * `fromUnix + hours`, unless that lands in the quiet window [quietStart, quietEnd)
 * local time, in which case the next `sendHour`:00 local instead. With the spec's
 * 22:00-07:00 window and a 09:00 send, 23:30 becomes 09:00 the next morning and
 * 03:00 becomes 09:00 the same morning.
 */
export function hoursAfterOutsideQuiet(
  fromUnix: number,
  hours: number,
  tz: string,
  quiet: { start: number; end: number; sendHour: number } = { start: 22, end: 7, sendHour: 9 },
): number {
  const at = fromUnix + hours * HOUR;
  const { hour } = localParts(at, tz);
  if (hour >= quiet.start) return localTimeDaysAfter(at, 1, quiet.sendHour, tz);
  if (hour < quiet.end) return localTimeDaysAfter(at, 0, quiet.sendHour, tz);
  return at;
}

/** [start, end) of the local calendar day containing `unix`, in Unix seconds. */
export function localDayBounds(unix: number, tz: string): { start: number; end: number } {
  const p = localParts(unix, tz);
  return {
    start: zonedTimeToUnix(p.year, p.month, p.day, 0, 0, tz),
    end:   zonedTimeToUnix(p.year, p.month, p.day + 1, 0, 0, tz),
  };
}

export const SECONDS = { HOUR, DAY } as const;

/** YYYY-MM-DD of the local calendar day `days` after the one containing `unix`. */
export function localDate(unix: number, tz: string, days = 0): string {
  const p = localParts(unix, tz);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return d.toISOString().slice(0, 10);
}

/**
 * The Monday of the local week containing `unix` (weeks run Monday to Sunday),
 * as a YYYY-MM-DD date, and the instant that Monday shows `hour`:00 locally.
 */
export function localMonday(unix: number, tz: string, hour: number): { date: string; at: number } {
  const p = localParts(unix, tz);
  const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay(); // 0 = Sunday
  const back = (weekday + 6) % 7;
  return {
    date: localDate(unix, tz, -back),
    at: zonedTimeToUnix(p.year, p.month, p.day - back, hour, 0, tz),
  };
}

/** Days from one YYYY-MM-DD date to another (positive when `to` is later). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** `date` shifted by `days`, YYYY-MM-DD. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

// ISO country → zone, for users who have not connected a marketplace yet. Built
// from the marketplace list (each marketplace's main zone), plus the ISO code the
// list spells differently and a few seller countries with no marketplace of their own.
const COUNTRY_TIME_ZONES: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const m of MARKETPLACE_LIST) {
    const tz = TIMEZONE_BY_MARKETPLACE[m.id];
    if (m.country_code && tz) map[m.country_code] = tz;
  }
  map['GB'] = map['UK'] ?? 'Europe/London'; // the list uses 'UK'; signup stores ISO 'GB'
  map['US'] = TIMEZONE_BY_MARKETPLACE['ATVPDKIKX0DER'] ?? FALLBACK_TIME_ZONE;
  map['ZA'] = 'Africa/Johannesburg';
  map['EG'] = 'Africa/Cairo';
  Object.assign(map, {
    CN: 'Asia/Shanghai', HK: 'Asia/Hong_Kong', TW: 'Asia/Taipei', KR: 'Asia/Seoul',
    PK: 'Asia/Karachi', BD: 'Asia/Dhaka', LK: 'Asia/Colombo', NP: 'Asia/Kathmandu',
    VN: 'Asia/Ho_Chi_Minh', TH: 'Asia/Bangkok', MY: 'Asia/Kuala_Lumpur', PH: 'Asia/Manila',
    ID: 'Asia/Jakarta', IL: 'Asia/Jerusalem', NZ: 'Pacific/Auckland', IE: 'Europe/Dublin',
    PT: 'Europe/Lisbon', AT: 'Europe/Vienna', CH: 'Europe/Zurich', DK: 'Europe/Copenhagen',
    NO: 'Europe/Oslo', FI: 'Europe/Helsinki', UA: 'Europe/Kyiv', RO: 'Europe/Bucharest',
    NG: 'Africa/Lagos', KE: 'Africa/Nairobi', AR: 'America/Argentina/Buenos_Aires',
    CO: 'America/Bogota', CL: 'America/Santiago', PE: 'America/Lima',
  });
  return map;
})();

/**
 * Best-known zone for a user, in the spec's order: the marketplace they sell on,
 * then the country they signed up from, then the fallback.
 */
export function resolveUserTimeZone(user: {
  default_marketplace?: string | null;
  country_code?: string | null;
}): string {
  const byMarketplace = user.default_marketplace ? TIMEZONE_BY_MARKETPLACE[user.default_marketplace] : undefined;
  if (isValidTimeZone(byMarketplace)) return byMarketplace;

  const country = (user.country_code ?? '').trim().toUpperCase();
  const byCountry = country ? COUNTRY_TIME_ZONES[country] : undefined;
  if (isValidTimeZone(byCountry)) return byCountry;

  const configured = process.env['LIFECYCLE_DEFAULT_TZ'];
  return isValidTimeZone(configured) ? configured : FALLBACK_TIME_ZONE;
}
