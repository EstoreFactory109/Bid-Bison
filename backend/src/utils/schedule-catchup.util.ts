/**
 * Pure rules for catching up a daily job that was missed (rule evaluation: the stock rules and
 * the 48-hour AI check run inside it).
 *
 * Why it exists (That Mouse, 2 Dec 2026): every backend start purges and re-adds the recurring
 * jobs, and a job removed while it was due, or re-added by a process in another timezone, ran a
 * day late or not at all. 77 of the 132 daily rule-evaluation jobs did not run on 2 Dec. The
 * catch-up looks at the last time each one finished and runs it once when its slot has passed
 * with no run since.
 */

/** The most recent time at or before `now` that a daily "minute hour * * *" pattern fires (UTC). */
export function lastDailySlot(now: Date, minute: number, hour: number): Date {
  const slot = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute, 0, 0));
  if (slot.getTime() > now.getTime()) slot.setUTCDate(slot.getUTCDate() - 1);
  return slot;
}

/** How long after its slot a job is still given to run by itself (the queue can be busy for a while). */
export const CATCH_UP_GRACE_MS = 3 * 60 * 60 * 1000;

/** A run older than this is not trusted as a heartbeat: the key is gone or the job never ran. */
export const HEARTBEAT_TTL_SECONDS = 4 * 24 * 60 * 60;

/**
 * Whether a daily job must be run now to catch up: its latest slot passed more than the grace
 * ago and nothing finished since that slot. An unknown last run (no heartbeat yet, for example
 * right after this was deployed) never counts: it would queue every job at once.
 */
export function catchUpDue(opts: { now: Date; lastRunMs: number | null; minute: number; hour: number; graceMs?: number }): boolean {
  if (opts.lastRunMs === null || !Number.isFinite(opts.lastRunMs)) return false;
  const slot = lastDailySlot(opts.now, opts.minute, opts.hour).getTime();
  const grace = opts.graceMs ?? CATCH_UP_GRACE_MS;
  return opts.now.getTime() - slot > grace && opts.lastRunMs < slot;
}

/** The daily pattern's minute and hour, or null when it is not a plain "M H * * *". */
export function dailyPatternOf(pattern: string | undefined): { minute: number; hour: number } | null {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec((pattern ?? '').trim());
  if (!m) return null;
  const minute = Number(m[1]);
  const hour = Number(m[2]);
  return minute < 60 && hour < 24 ? { minute, hour } : null;
}

/** The hour (UTC) the daily rule evaluation fires; the scheduler's pattern and the same-day claim share it. */
export const RULE_EVAL_HOUR_UTC = 12;

/**
 * The day a daily run serves: the UTC date of the slot it belongs to. A run between 12:00 on day D
 * and 11:59 on D+1 serves day D, so a catch-up at 00:30 shares the claim of the missed 12:21 run
 * and does not use up the next day's.
 */
export function ruleEvalSlotDay(now: Date, hour = RULE_EVAL_HOUR_UTC): string {
  return new Date(now.getTime() - hour * 60 * 60 * 1000).toISOString().slice(0, 10);
}
