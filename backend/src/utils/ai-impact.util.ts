/**
 * What the AI's bid changes really did, measured against keywords it did not touch over the
 * same days (difference in differences). The per-change verdicts compare a keyword with its
 * own past, so a good season reads as "worked" and a bad one as "worse"; subtracting the
 * comparison group's move takes the season out. Pure, for the tests.
 */

/** Both windows are this many complete report days: before the change, and after it. */
export const IMPACT_WINDOW_DAYS = 14;
/** Fewer clicks than this in a window (either side, either group) and the result is not shown as a finding. */
export const IMPACT_MIN_CLICKS = 100;

export interface Totals { clicks: number; spend: number; sales: number; orders: number }
export interface Windows { before: Totals; after: Totals }

export const ZERO: Totals = { clicks: 0, spend: 0, sales: 0, orders: 0 };

export function addTotals(a: Totals, b: Totals): Totals {
  return { clicks: a.clicks + b.clicks, spend: a.spend + b.spend, sales: a.sales + b.sales, orders: a.orders + b.orders };
}

export function addWindows(a: Windows, b: Windows): Windows {
  return { before: addTotals(a.before, b.before), after: addTotals(a.after, b.after) };
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** ACoS in percent, null without sales. */
export function acosOf(t: Totals): number | null {
  return t.sales > 0 ? (t.spend / t.sales) * 100 : null;
}

/** Percent change, null when there was nothing before. */
export function changePct(before: number, after: number): number | null {
  return before > 0 ? ((after - before) / before) * 100 : null;
}

export interface GroupMove {
  acos_before: number | null;
  acos_after: number | null;
  sales_change_pct: number | null;
  spend_change_pct: number | null;
  clicks_before: number;
  clicks_after: number;
}

export function moveOf(w: Windows): GroupMove {
  const ab = acosOf(w.before);
  const aa = acosOf(w.after);
  const s = changePct(w.before.sales, w.after.sales);
  const p = changePct(w.before.spend, w.after.spend);
  return {
    acos_before: ab == null ? null : round1(ab),
    acos_after: aa == null ? null : round1(aa),
    sales_change_pct: s == null ? null : round1(s),
    spend_change_pct: p == null ? null : round1(p),
    clicks_before: w.before.clicks,
    clicks_after: w.after.clicks,
  };
}

export interface Effect {
  /** The AI keywords' ACoS move minus the comparison group's, in percentage points (negative = better). */
  acos_pts: number | null;
  /** Sales change of the AI keywords minus the comparison group's, in points of percent. */
  sales_pts: number | null;
  spend_pts: number | null;
}

/** Difference in differences; each figure is null when either side cannot be computed. */
export function diffInDiff(treated: Windows, control: Windows): Effect {
  const t = moveOf(treated);
  const c = moveOf(control);
  const d = (a: number | null, b: number | null, x: number | null, y: number | null): number | null =>
    a == null || b == null || x == null || y == null ? null : round1((b - a) - (y - x));
  const pts = (a: number | null, b: number | null): number | null => (a == null || b == null ? null : round1(a - b));
  return {
    acos_pts: d(t.acos_before, t.acos_after, c.acos_before, c.acos_after),
    sales_pts: pts(t.sales_change_pct, c.sales_change_pct),
    spend_pts: pts(t.spend_change_pct, c.spend_change_pct),
  };
}

/** Enough clicks on every side for the result to be read as a finding. */
export function enoughData(treated: Windows, control: Windows, min = IMPACT_MIN_CLICKS): boolean {
  return [treated.before, treated.after, control.before, control.after].every((t) => t.clicks >= min);
}

/**
 * The verdict a person can read. Lowering bids should cut ACoS without costing more sales than
 * the comparison group lost; raising them should add sales without ACoS rising more than theirs.
 */
export type ImpactVerdict = 'helped' | 'mixed' | 'hurt' | 'no_clear_effect' | 'not_enough_data';

/**
 * `mixed`: a trade, not a win: lowering bought a better ACoS with clearly fewer sales, or
 * raising bought more sales at a clearly higher ACoS. Whether that is good depends on the goal.
 */
export function effectVerdict(direction: 'lower' | 'raise', e: Effect, enough: boolean): ImpactVerdict {
  if (!enough || e.acos_pts == null) return 'not_enough_data';
  if (direction === 'lower') {
    if (e.acos_pts <= -2 && (e.sales_pts == null || e.sales_pts >= -15)) return 'helped';
    if (e.acos_pts <= -2) return 'mixed';
    if (e.acos_pts >= 2 || (e.sales_pts != null && e.sales_pts <= -25 && e.acos_pts > -2)) return 'hurt';
    return 'no_clear_effect';
  }
  if (e.sales_pts != null && e.sales_pts >= 5 && e.acos_pts <= 3) return 'helped';
  if (e.sales_pts != null && e.sales_pts >= 5) return 'mixed';
  if (e.acos_pts >= 5 && (e.sales_pts == null || e.sales_pts < 5)) return 'hurt';
  return 'no_clear_effect';
}

/** Change dates whose after window is complete: the change day plus IMPACT_WINDOW_DAYS full days of reports. */
export function isMature(changeDate: string, dataThrough: string, days = IMPACT_WINDOW_DAYS): boolean {
  const end = Date.parse(`${changeDate}T00:00:00Z`) + days * 86_400_000;
  return Number.isFinite(end) && end <= Date.parse(`${dataThrough}T00:00:00Z`);
}
