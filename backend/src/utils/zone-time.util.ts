/**
 * Calendar dates and midnights in a time zone (a marketplace's local day). Shared by the event
 * seeder (which day a report covers) and the budget pace (how much of the local day is gone).
 */

/** Calendar date of `ms` in `tz`, 'YYYY-MM-DD'. Falls back to UTC on an unknown zone. */
export function ymdInZone(ms: number, tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date(ms));
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/** `tz`'s offset from UTC at instant `ms`, in milliseconds (local − UTC). */
export function zoneOffsetMs(ms: number, tz: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(ms));
    const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour') % 24, n('minute'), n('second'));
    return asUtc - Math.floor(ms / 1000) * 1000;
  } catch {
    return 0;
  }
}

/** The UTC instant (ms) of local midnight starting `ymd` in `tz`. */
export function zoneMidnightMs(ymd: string, tz: string): number {
  const guess = Date.parse(`${ymd}T00:00:00Z`);
  const first = guess - zoneOffsetMs(guess, tz);
  // Second pass settles a DST change between the guess and the real instant.
  return guess - zoneOffsetMs(first, tz);
}
