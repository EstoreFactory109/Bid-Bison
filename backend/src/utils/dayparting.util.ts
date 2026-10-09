export interface DaypartingWindow {
  day_of_week: number;   // 0 = Sunday … 6 = Saturday
  start_hour:  number;   // 0-23 (local timezone)
  end_hour:    number;   // 0-23 (exclusive, local timezone)
  bid_multiplier: number; // 1.0 = no change, 1.2 = +20%, 0.8 = -20%
  is_active: boolean;
}

export interface DaypartingSchedule {
  timezone: string;
  windows:  DaypartingWindow[];
}

/**
 * Whether `hour` on `dow` falls inside a window's [start_hour, end_hour) range.
 *
 * Handles a window that CROSSES MIDNIGHT (end_hour <= start_hour), e.g. 22:00–02:00
 * for an overnight bid boost. The naive `hour >= start && hour < end` is
 * unsatisfiable for such a window at every hour of the day, so "boost bids
 * overnight" — an obvious thing for a seller to configure — silently did nothing.
 *
 * A crossing window is treated as two ranges: [start, 24) on `day_of_week`, and
 * [0, end) on the FOLLOWING day. That second half is the subtle part: at 01:00 on
 * Wednesday the active window is the one stored against Tuesday.
 */
function windowCovers(w: DaypartingWindow, dow: number, hour: number): boolean {
  const crossesMidnight = w.end_hour <= w.start_hour;

  if (!crossesMidnight) {
    return w.day_of_week === dow && hour >= w.start_hour && hour < w.end_hour;
  }

  // A zero-width window (start === end) is a config error, not a 24-hour window —
  // treat it as covering nothing rather than everything.
  if (w.end_hour === w.start_hour) return false;

  // Evening half, on the window's own day.
  if (w.day_of_week === dow && hour >= w.start_hour) return true;
  // Morning half, spilling into the next day.
  const nextDay = (w.day_of_week + 1) % 7;
  return nextDay === dow && hour < w.end_hour;
}

export function isCurrentlyActive(schedule: DaypartingSchedule): boolean {
  const local = toLocalTime(new Date(), schedule.timezone);
  const dow    = local.getDay();
  const hour   = local.getHours();
  return schedule.windows.some(w => w.is_active && windowCovers(w, dow, hour));
}

export function getCurrentMultiplier(schedule: DaypartingSchedule): number {
  const local = toLocalTime(new Date(), schedule.timezone);
  const dow    = local.getDay();
  const hour   = local.getHours();
  const match  = schedule.windows.find(w => w.is_active && windowCovers(w, dow, hour));
  return match?.bid_multiplier ?? 1.0;
}

export function getNextWindowChange(
  schedule: DaypartingSchedule,
): { timestamp: number; active: boolean } | null {
  const local = toLocalTime(new Date(), schedule.timezone);
  const dow    = local.getDay();
  const hour   = local.getHours();

  // Check remaining hours of the current day
  for (let h = hour + 1; h < 24; h++) {
    const w = schedule.windows.find(
      win => win.day_of_week === dow && h >= win.start_hour && h < win.end_hour,
    );
    if (w) {
      const next = new Date(local);
      next.setHours(h, 0, 0, 0);
      return { timestamp: next.getTime(), active: w.is_active };
    }
  }

  // Check next 7 days
  for (let d = 1; d <= 7; d++) {
    const nextDow = (dow + d) % 7;
    for (let h = 0; h < 24; h++) {
      const w = schedule.windows.find(
        win => win.day_of_week === nextDow && h >= win.start_hour && h < win.end_hour,
      );
      if (w) {
        const next = new Date(local);
        next.setDate(next.getDate() + d);
        next.setHours(h, 0, 0, 0);
        return { timestamp: next.getTime(), active: w.is_active };
      }
    }
  }

  return null;
}

export function normalizeSchedule(raw: Record<string, unknown>): DaypartingSchedule {
  return {
    timezone: String(raw['timezone'] ?? 'UTC'),
    windows: (Array.isArray(raw['windows']) ? raw['windows'] : []).map(
      (w: Record<string, unknown>) => ({
        day_of_week:    Number(w['day_of_week'] ?? 0),
        start_hour:     Number(w['start_hour']  ?? 0),
        end_hour:       Number(w['end_hour']    ?? 23),
        bid_multiplier: Number(w['bid_multiplier'] ?? 1.0),
        is_active:      Boolean(w['is_active'] ?? true),
      }),
    ),
  };
}

export function serializeSchedule(schedule: DaypartingSchedule): string {
  return JSON.stringify(schedule);
}

export function getActiveWindowsForDay(schedule: DaypartingSchedule, dow: number): DaypartingWindow[] {
  return schedule.windows.filter(w => w.is_active && w.day_of_week === dow);
}

function toLocalTime(date: Date, tz: string): Date {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
      hour12: false,
    }).formatToParts(date);
    const get = (type: string) => Number(parts.find(p => p.type === type)?.value ?? 0);
    return new Date(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  } catch {
    return date;
  }
}

/**
 * The seller's Autopilot bid limits, applied to a day-parting target. Autopilot schedules only.
 *
 * Each limit only ever stops day parting moving a bid PAST it — never moves the bid the other
 * way. A keyword the seller bids above the ceiling is not boosted, but is not cut down to it
 * either; one bid below the floor is not cut further, but is not raised to it.
 */
export function applyScheduleBidLimits(
  target: number,
  originalBid: number,
  floor: number | null,
  ceiling: number | null,
): { bid: number; limitedBy: 'ceiling' | 'floor' | null } {
  let bid = target;
  let limitedBy: 'ceiling' | 'floor' | null = null;
  if (ceiling != null && ceiling > 0) {
    const capped = Math.min(bid, Math.max(ceiling, originalBid));
    if (capped < bid) limitedBy = 'ceiling';
    bid = capped;
  }
  if (floor != null && floor > 0) {
    const held = Math.max(bid, Math.min(floor, originalBid));
    if (held > bid) limitedBy = 'floor';
    bid = held;
  }
  return { bid, limitedBy };
}
