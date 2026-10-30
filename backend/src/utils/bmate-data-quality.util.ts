/**
 * What B Mate says about the data behind an answer: which days it covers, how fresh it is,
 * which attribution window its sales use, and whether a list is the whole set or one page.
 *
 * Pure (no DB, no clock unless passed), for the tests. Everything here describes evidence
 * the caller read from the report tables; nothing is inferred beyond it. When something is
 * not known (no rows, no timestamp) the result says unknown, never a guess and never zero.
 *
 * Dates: report rows carry the ad profile's LOCAL day (`report_date`), and B Mate's periods
 * (periodOf) end at UTC yesterday. Both are plain YYYY-MM-DD strings compared as such, the
 * same way the report tables are queried everywhere else.
 */
import { DEFAULT_ATTRIBUTION_WINDOW, parseAttributionWindow, type AttributionWindow } from './attribution-window.util.js';

const DAY = 86_400_000;
const ymd = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (date: string, n: number): string => ymd(new Date(Date.parse(date) + n * DAY));
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;

/**
 * Reports normally land a day or two after the day they describe (Amazon's settle time plus
 * the hourly seeder). Newer than this many days behind yesterday is "fresh"; older is a
 * warning that syncing may have stopped.
 */
export const STALE_AFTER_DAYS = 3;

export interface Coverage {
  source: string;
  requested: { from: string; to: string; days: number };
  /** First and newest report day stored for this account (any period), or null when none. */
  available: { from: string; through: string } | null;
  /** Distinct report days inside the requested period; null when it could not be counted. */
  days_with_data: number | null;
  missing_days: number | null;
  /**
   * Days with no rows INSIDE the stored range (not the head before the first report day, not
   * the tail not yet arrived): the real holes. null when it could not be counted.
   */
  gap_days: number | null;
  /** Every requested day has report rows. */
  complete: boolean;
  data_through: string | null;
  /** Newest report day is more than STALE_AFTER_DAYS behind yesterday; null = unknown. */
  stale: boolean | null;
  note: string | null;
}

/** Coverage of one report source for a requested period. */
export function coverageOf(
  source: string,
  per: { from: string; to: string },
  first: string | null,
  last: string | null,
  daysWithData: number | null,
  today: Date = new Date(),
  /** false for sources where a day without rows is normal (orders): judged on first/newest day only. */
  countsDays = true,
): Coverage {
  const requested = { from: per.from, to: per.to, days: daysBetween(per.from, per.to) };
  if (!first || !last) {
    return {
      source, requested, available: null, days_with_data: daysWithData ?? null, missing_days: null, gap_days: null, complete: false,
      data_through: null, stale: null,
      note: `No ${source} data is stored for this account, so how fresh it is cannot be told. That is not the same as no sales.`,
    };
  }
  const yesterday = ymd(new Date(today.getTime() - DAY));
  const lag = Math.max(0, daysBetween(last, yesterday) - 1);
  const stale = lag > STALE_AFTER_DAYS;
  const missing = daysWithData == null ? null : Math.max(0, requested.days - daysWithData);
  const complete = (countsDays ? missing === 0 : true) && first <= per.from && last >= per.to;
  const notes: string[] = [];
  let gap: number | null = null;
  if (first > per.to || last < per.from) {
    notes.push(`No ${source} data exists for ${per.from} to ${per.to} (stored data runs ${first} to ${last}); that is missing data, not zero sales.`);
  } else {
    if (first > per.from) notes.push(`${source} data starts on ${first}; nothing exists before that, which is not the same as no sales.`);
    if (last < per.to) notes.push(`The newest ${source} report day is ${last}; ${addDays(last, 1)} to ${per.to} has not arrived yet.`);
    const inside = daysWithData == null ? null : requested.days - Math.max(0, daysBetween(per.from, first) - 1) - Math.max(0, daysBetween(last, per.to) - 1);
    gap = inside == null || daysWithData == null ? null : Math.max(0, inside - daysWithData);
    if (gap) {
      notes.push(`${gap} day(s) inside the stored range have no ${source} rows: a report that did not arrive, or a day with no ad activity. The data cannot tell which, so those days are not proof of zero.`);
    }
  }
  if (stale) notes.push(`The newest ${source} report is ${lag} days behind yesterday, more than the usual delay: syncing may have stopped.`);
  return {
    source, requested, available: { from: first, through: last }, days_with_data: daysWithData, missing_days: missing, gap_days: gap,
    complete, data_through: last, stale, note: notes.length ? notes.join(' ') : null,
  };
}

/** Several sources read for one answer: complete only if each is; freshness is the oldest. */
export function combineCoverage(list: Coverage[]): Coverage | null {
  const used = list.filter((c) => c.available);
  if (!list.length) return null;
  if (!used.length) return list[0]!;
  const through = used.map((c) => c.data_through!).sort()[0]!;
  const notes = list.map((c) => c.note).filter((x): x is string => !!x);
  return {
    source: list.map((c) => c.source).join(' + '),
    requested: list[0]!.requested,
    available: { from: used.map((c) => c.available!.from).sort()[0]!, through },
    days_with_data: used.every((c) => c.days_with_data != null) ? Math.min(...used.map((c) => c.days_with_data!)) : null,
    missing_days: used.every((c) => c.missing_days != null) ? Math.max(...used.map((c) => c.missing_days!)) : null,
    // A hole in any one source is a hole in the combined numbers; kept apart from a late tail.
    gap_days: used.every((c) => c.gap_days != null) ? Math.max(...used.map((c) => c.gap_days!)) : null,
    complete: used.every((c) => c.complete),
    data_through: through,
    stale: used.some((c) => c.stale === true) ? true : used.every((c) => c.stale === false) ? false : null,
    note: notes.length ? notes.join(' ') : null,
  };
}

export type ReportAdType = 'SP' | 'SB' | 'SD' | 'MIXED';

export interface Attribution {
  /** The window the sales figures use: '7d' / '14d', 'mixed', or null when not recorded. */
  window: string | null;
  /** What was asked for, when it was asked for. */
  requested: AttributionWindow | null;
  /** False when the request could not be honoured for this data (the note says why). */
  applies: boolean;
  /** Sales for days from here on may still rise as late orders are credited (null = none, or unknown). */
  still_settling_from: string | null;
  note: string;
}

/** The SP sales/orders window for a read: the requested one, or the default (7d). */
export const spWindowOf = (requested: unknown): AttributionWindow =>
  requested == null || requested === '' ? DEFAULT_ATTRIBUTION_WINDOW : parseAttributionWindow(requested);

/**
 * The attribution behind a read's sales, kept apart from the period. Only Sponsored Products
 * stores more than one window (7d and 14d); Sponsored Brands has one 14-day figure, and
 * Sponsored Display one figure whose window this data does not record.
 */
export function attributionOf(adType: ReportAdType, requested: unknown, per: { from: string; to: string }, today: Date = new Date()): Attribution {
  const asked = requested == null || requested === '' ? null : parseAttributionWindow(requested);
  const yesterday = ymd(new Date(today.getTime() - DAY));
  const settling = (days: number): string | null => {
    const start = addDays(yesterday, -(days - 1));
    const from = start > per.from ? start : per.from;
    return from <= per.to ? from : null;
  };
  const settleLine = (s: string | null, days: number) =>
    s ? ` Amazon credits an order up to ${days} days after the click, so sales for ${s} to ${per.to} may still rise; a recent zero is not final.` : '';
  if (adType === 'SP') {
    const w = asked ?? DEFAULT_ATTRIBUTION_WINDOW;
    const days = w === '14d' ? 14 : 7;
    const s = settling(days);
    return { window: w, requested: asked, applies: true, still_settling_from: s, note: `Sponsored Products sales and orders use the ${days}-day attribution window${asked ? '' : ' (the default, as in the Ads console for sellers)'}.${settleLine(s, days)}` };
  }
  if (adType === 'SB') {
    const s = settling(14);
    return {
      window: '14d', requested: asked, applies: asked == null || asked === '14d', still_settling_from: s,
      note: `Sponsored Brands reports carry only a 14-day attribution figure${asked && asked !== '14d' ? `; the ${asked} window asked for does not apply` : ''}.${settleLine(s, 14)}`,
    };
  }
  if (adType === 'SD') {
    return {
      window: null, requested: asked, applies: asked == null, still_settling_from: null,
      note: 'Sponsored Display reports carry one sales figure and this data does not record its attribution window, so it is not compared window-for-window with Sponsored Products, and how far recent days may still change is unknown.',
    };
  }
  const s = settling(14);
  return {
    window: 'mixed', requested: asked, applies: asked == null || asked === '7d', still_settling_from: s,
    note: `Campaign totals mix windows: Sponsored Products 7-day, Sponsored Brands 14-day, Sponsored Display as Amazon reports it${asked && asked !== '7d' ? `; the ${asked} window asked for is not available for campaign totals` : ''}.${settleLine(s, 14)}`,
  };
}

export interface PageInfo {
  offset: number;
  returned: number;
  total_matching: number;
  /** The rows returned are every row that matches (not a page or a top-N). */
  complete: boolean;
  next_offset: number | null;
  note: string | null;
}

/** Whether a ranked list is the whole matching set or a page of it. */
export function pageInfo(offset: number, returned: number, total: number): PageInfo {
  const end = offset + returned;
  const complete = offset === 0 && returned >= total;
  return {
    offset, returned, total_matching: total, complete,
    next_offset: end < total ? end : null,
    note: complete ? null
      : returned === 0 ? `No rows at offset ${offset}; ${total} match in all.`
        : `Rows ${offset + 1} to ${end} of ${total} that match${end < total ? `; ask with offset ${end} for more` : ''}. The totals cover all ${total}.`,
  };
}
