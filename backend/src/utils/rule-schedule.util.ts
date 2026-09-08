/**
 * rule-schedule.util.ts
 *
 * Whether a Rule Book rule is due to run today, from the schedule its author set
 * in the form. Pure and shared, because two workers pick rules up
 * (rule-evaluation for bid/budget/stock rules, keyword-harvesting for search-term
 * rules) and a schedule honoured by only one of them would be worse than one
 * honoured by neither.
 *
 * WHY THIS EXISTS. The scheduler runs one sweep per user+marketplace per day
 * (scheduler.service.ts, noon, jittered) and the workers ran EVERY active rule on
 * every sweep. `schedule_type`, `schedule_day`, `schedule_day_name` and
 * `schedule_week_days` were written by the form, echoed back on the View Rule
 * screen, and read by nothing — so a rule set to "every 3 weeks on Monday" ran
 * daily, and the screen said otherwise. This is the missing half.
 *
 * The daily sweep is the ceiling: a schedule can only make a rule run on FEWER
 * days, never more often than once a day. That matches every option the form
 * offers ("Daily", or "every N days/weeks"), so there is nothing the UI can
 * promise that this cannot deliver.
 *
 * EVERYTHING UNRECOGNISED RUNS DAILY. A rule with no schedule, a half-saved one,
 * or one whose stored values make no sense keeps running exactly as it does today.
 * A schedule bug must never be able to silently switch a customer's automation
 * off — the failure that costs them money is the rule that stopped, not the rule
 * that ran on a day it need not have.
 *
 * DATES ARE UTC, matching `today()` in the workers and the `date` column on every
 * rule log, so a rule's scheduled day and its logged day can never disagree. The
 * sweep fires at midday, which is the same calendar day in every Amazon
 * marketplace's own timezone, so a seller's "Monday" is our Monday.
 */

/** Index 0-6, matching JS getUTCDay() and the form's Sunday-first list. */
export const WEEKDAY_NAMES = [
  'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday',
] as const;

/** The scheduling columns of one master_rule_data row, as they come back from SQL. */
export interface RuleScheduleConfig {
  /** 'daily' | 'custom_schedule' | anything else (treated as daily). */
  schedule_type?: unknown;
  /** The N in "every N days/weeks". */
  schedule_day?: unknown;
  /** 'days' | 'weeks'. */
  schedule_day_name?: unknown;
  /** JSON array (or array) of weekday names, for the 'weeks' unit. */
  schedule_week_days?: unknown;
  /** Unix seconds. Anchors the "every N weeks" cycle. */
  created_at?: unknown;
  /** Unix seconds. Anchors the "every N days" gap. */
  previous_execution_time?: unknown;
}

export interface ScheduleVerdict {
  due: boolean;
  /** Plain-language explanation, written to the worker log on a skip. */
  reason: string;
}

const MS_PER_DAY = 86_400_000;

/** YYYY-MM-DD for a unix-seconds timestamp, or undefined when unusable. */
function ymdOf(value: unknown): string | undefined {
  const ts = Number(value);
  if (!Number.isFinite(ts) || ts <= 0) return undefined;
  const d = new Date(ts * 1000);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}

function parseYmd(ymd: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd ?? ''));
  if (!m) return undefined;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(t) ? undefined : t;
}

/** Whole days from `from` to `to`. Negative when `to` precedes `from`. */
function daysBetween(from: string, to: string): number | undefined {
  const a = parseYmd(from);
  const b = parseYmd(to);
  if (a === undefined || b === undefined) return undefined;
  return Math.round((b - a) / MS_PER_DAY);
}

/** YYYY-MM-DD of the ISO Monday of that date's week. */
function mondayOf(ymd: string): string | undefined {
  const t = parseYmd(ymd);
  if (t === undefined) return undefined;
  const d = new Date(t);
  // getUTCDay(): 0 = Sunday. ISO weeks start Monday, so Sunday is 6 days in.
  const offset = (d.getUTCDay() + 6) % 7;
  return new Date(t - offset * MS_PER_DAY).toISOString().slice(0, 10);
}

function addDays(ymd: string, days: number): string | undefined {
  const t = parseYmd(ymd);
  if (t === undefined) return undefined;
  return new Date(t + days * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Weekday name for a YYYY-MM-DD date, or undefined when unparseable. */
export function weekdayNameOf(ymd: string): string | undefined {
  const t = parseYmd(ymd);
  if (t === undefined) return undefined;
  return WEEKDAY_NAMES[new Date(t).getUTCDay()];
}

/**
 * The chosen weekdays, from a JSON string or an already-parsed array.
 *
 * Accepts full names and three-letter forms, either case, because the column is
 * free text and has been written by more than one version of the form.
 */
export function parseWeekDays(raw: unknown): Set<string> {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return new Set();
    try { list = JSON.parse(text); } catch { list = text.split(','); }
  }
  const out = new Set<string>();
  for (const v of Array.isArray(list) ? list : []) {
    const name = String(v ?? '').trim().toLowerCase();
    if (!name) continue;
    const full = WEEKDAY_NAMES.find(w => w === name || w.startsWith(name.slice(0, 3)));
    if (full) out.add(full);
  }
  return out;
}

/** Human list for the log line: "monday, thursday". */
function listWeekDays(days: Set<string>): string {
  return WEEKDAY_NAMES.filter(w => days.has(w)).join(', ');
}

/**
 * Is this rule due to run on `todayYmd`?
 *
 * `daily`, unset and unrecognised schedules are all due every day. A
 * `custom_schedule` is read exactly as the form presents it:
 *
 *   every N **days**  — at least N days since the rule last ran. A rule that has
 *                       never run is due now rather than after a wait, and N of 1
 *                       or less is simply every day.
 *
 *   every N **weeks** — only on the chosen weekdays, and for N above 1 only every
 *                       Nth week, counted from the week the rule was created. The
 *                       cycle is anchored to the creation date rather than to the
 *                       last run so that a missed sweep cannot shift a
 *                       fortnightly rule onto the opposite week.
 */
export function isRuleDueToday(cfg: RuleScheduleConfig, todayYmd: string): ScheduleVerdict {
  const type = String(cfg.schedule_type ?? '').trim().toLowerCase();

  if (type !== 'custom_schedule') {
    return { due: true, reason: type === 'daily' ? 'runs daily' : 'no custom schedule set — runs daily' };
  }

  const unit = String(cfg.schedule_day_name ?? '').trim().toLowerCase();
  const n = Math.floor(Number(cfg.schedule_day));
  const nIsUsable = Number.isFinite(n) && n > 1;

  if (unit === 'days') {
    if (!nIsUsable) return { due: true, reason: 'scheduled every day' };

    const lastRun = ymdOf(cfg.previous_execution_time);
    if (!lastRun) return { due: true, reason: `scheduled every ${n} days and has not run yet` };

    const gap = daysBetween(lastRun, todayYmd);
    if (gap === undefined) return { due: true, reason: 'last run date is unreadable — running rather than skipping' };
    // A negative gap means the stored last-run date is in the future (a clock
    // change, or a restored backup). Running is the safe reading: the alternative
    // is a rule frozen until that date passes.
    if (gap < 0) return { due: true, reason: `last run is recorded in the future (${lastRun}) — running rather than skipping` };

    return gap >= n
      ? { due: true, reason: `${gap} day${gap === 1 ? '' : 's'} since the last run (scheduled every ${n})` }
      : { due: false, reason: `only ${gap} of ${n} days since the last run on ${lastRun}` };
  }

  if (unit === 'weeks') {
    const days = parseWeekDays(cfg.schedule_week_days);
    if (!days.size) return { due: true, reason: 'no weekdays chosen — runs daily' };

    const todayName = weekdayNameOf(todayYmd);
    if (!todayName) return { due: true, reason: 'date is unreadable — running rather than skipping' };
    if (!days.has(todayName)) {
      return { due: false, reason: `today is ${todayName}; scheduled for ${listWeekDays(days)}` };
    }

    if (!nIsUsable) return { due: true, reason: `${todayName} is a scheduled day` };

    const anchor = ymdOf(cfg.created_at);
    const anchorMonday = anchor ? mondayOf(anchor) : undefined;
    const thisMonday = mondayOf(todayYmd);
    if (!anchorMonday || !thisMonday) {
      return { due: true, reason: `${todayName} is a scheduled day (no creation date to count weeks from)` };
    }

    const dayGap = daysBetween(anchorMonday, thisMonday);
    if (dayGap === undefined) return { due: true, reason: `${todayName} is a scheduled day` };
    const weeks = Math.floor(dayGap / 7);
    // A rule dated in the future counts as week 0 rather than a negative cycle.
    const cycle = weeks < 0 ? 0 : weeks % n;

    return cycle === 0
      ? { due: true, reason: `${todayName} of an every-${n}-weeks cycle` }
      : { due: false, reason: `${todayName} is scheduled, but this is week ${cycle + 1} of an every-${n}-weeks cycle` };
  }

  return { due: true, reason: `unrecognised schedule unit "${unit}" — runs daily` };
}

/**
 * The next date on or after the day following `lastRunYmd` on which this rule is
 * due, for storing in next_execution_time.
 *
 * Found by walking forward a day at a time rather than by arithmetic: the two
 * units answer to different rules (a gap since the last run vs. a weekday inside
 * an N-week cycle), and asking the same predicate the worker uses is what keeps
 * the stored date and the actual behaviour from drifting apart.
 *
 * The scan is bounded at two years, which is far beyond anything the form can
 * express (at most every 10 weeks); null means no due date was found, and the
 * caller should store nothing rather than a guess.
 */
export function nextDueDate(cfg: RuleScheduleConfig, lastRunYmd: string): string | null {
  const anchored: RuleScheduleConfig = {
    ...cfg,
    previous_execution_time: (parseYmd(lastRunYmd) ?? 0) / 1000,
  };

  for (let i = 1; i <= 732; i++) {
    const candidate = addDays(lastRunYmd, i);
    if (!candidate) return null;
    if (isRuleDueToday(anchored, candidate).due) return candidate;
  }
  return null;
}
