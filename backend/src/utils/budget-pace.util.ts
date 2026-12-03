/**
 * Today's budget pace of one campaign (Aakaar list #33-34): how much of the daily budget is gone
 * against how much of the marketplace's day is gone, and when it runs out at that pace. Amazon's
 * budget usage answer gives the % spent so far today; the day is the marketplace's local day.
 * Pure, for the tests.
 */

export type PaceLevel = 'out' | 'will_run_out' | 'near' | 'ok' | 'idle';

export interface Pace {
  /** % of today's budget spent (Amazon's figure). */
  used_pct: number;
  /** Spent so far today, budget x used %. */
  spent: number;
  /** % of today's budget it ends the day at, at today's pace so far (null early in the day). */
  projected_pct: number | null;
  /** When it reaches 100% at today's pace (ISO), when that is before the day ends. */
  runs_out_at: string | null;
  /** Share of the local day gone, %. */
  day_gone_pct: number;
  level: PaceLevel;
}

/** Below this share of the day gone, a projection is noise (a few early clicks). */
const MIN_DAY_FOR_PROJECTION = 0.05;
/** From this % used the campaign is "near" its budget. */
export const NEAR_BUDGET_PCT = 80;

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The pace for a budget used `usedPct` % at `nowMs`, in a local day from `dayStartMs` to
 * `dayEndMs`. 100% or more = out; on pace to reach 100% before the day ends = will_run_out
 * (with the time); 80%+ = near; nothing spent = idle.
 */
export function budgetPace(budget: number, usedPct: number, nowMs: number, dayStartMs: number, dayEndMs: number): Pace {
  const used = Math.max(0, usedPct);
  const dayLen = Math.max(1, dayEndMs - dayStartMs);
  const gone = Math.min(1, Math.max(0, (nowMs - dayStartMs) / dayLen));
  const projected = gone >= MIN_DAY_FOR_PROJECTION && used > 0 ? r2(used / gone) : null;
  let runsOut: string | null = null;
  if (used > 0 && used < 100 && projected != null && projected >= 100) {
    const at = dayStartMs + (100 / used) * (nowMs - dayStartMs);
    if (at < dayEndMs) runsOut = new Date(at).toISOString();
  }
  const level: PaceLevel = used >= 100 ? 'out'
    : runsOut ? 'will_run_out'
      : used >= NEAR_BUDGET_PCT ? 'near'
        : used === 0 ? 'idle' : 'ok';
  return {
    used_pct: r2(used), spent: r2((budget * used) / 100), projected_pct: projected,
    runs_out_at: runsOut, day_gone_pct: r2(gone * 100), level,
  };
}
