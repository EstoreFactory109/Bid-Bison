/**
 * Comparing one period with another (Aakaar list #2, #3, #59): the earlier period of the same
 * length, or the same dates a year earlier, and the change of each figure. Pure, for the tests.
 * Dates are 'YYYY-MM-DD' calendar days, inclusive.
 */
import { addDays } from './time.util.js';

export interface Period { from: string; to: string }
export type CompareAgainst = 'previous_period' | 'last_year';

/** Days in an inclusive period. */
export function periodDays(p: Period): number {
  return Math.round((Date.parse(`${p.to}T00:00:00Z`) - Date.parse(`${p.from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** The period of the same length that ends the day before `p` starts. */
export function priorPeriod(p: Period): Period {
  const days = periodDays(p);
  return { from: addDays(p.from, -days), to: addDays(p.from, -1) };
}

/** The same calendar day a year earlier; 29 February becomes 28 February. */
export function yearEarlier(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const day = m === 2 && d === 29 ? 28 : d;
  return `${String(y - 1).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The period `p` is compared against. */
export function comparisonPeriod(p: Period, against: CompareAgainst): Period {
  return against === 'last_year' ? { from: yearEarlier(p.from), to: yearEarlier(p.to) } : priorPeriod(p);
}

/** Change in %, rounded to one decimal; null when there is nothing to compare against. */
export function changePct(now: number | null, before: number | null): number | null {
  if (now == null || before == null || !Number.isFinite(now) || !Number.isFinite(before) || before === 0) return null;
  return Math.round(((now - before) / Math.abs(before)) * 1000) / 10;
}

export interface PeriodKpis { spend: number; sales: number; orders: number; store_sales: number | null }

const pct2 = (n: number, d: number): number | null => (d > 0 ? Math.round((n / d) * 10000) / 100 : null);

/** Ad spend, ad sales, orders, ACoS, store sales and TACoS of two periods, side by side. */
export function compareKpis(now: PeriodKpis, before: PeriodKpis): Array<{ metric: string; now: number | null; before: number | null; change_pct: number | null }> {
  const acos = (k: PeriodKpis) => pct2(k.spend, k.sales);
  const tacos = (k: PeriodKpis) => (k.store_sales == null ? null : pct2(k.spend, k.store_sales));
  const row = (metric: string, a: number | null, b: number | null) => ({ metric, now: a, before: b, change_pct: changePct(a, b) });
  return [
    row('ad_spend', now.spend, before.spend),
    row('ad_sales', now.sales, before.sales),
    row('ad_orders', now.orders, before.orders),
    row('acos_pct', acos(now), acos(before)),
    row('store_sales', now.store_sales, before.store_sales),
    row('tacos_pct', tacos(now), tacos(before)),
  ];
}

/**
 * "This month vs last": a period inside one calendar month that starts on the 1st is compared
 * with the same days of the month before (1 to 5 Dec against 1 to 5 Nov; a day past the end of
 * the shorter month is held at its last day; a whole month gets the whole month before). Any
 * other period gets the earlier period of the same length.
 */
export function previousMonthOrPeriod(p: Period): Period {
  const [y, m, d1] = p.from.split('-').map(Number) as [number, number, number];
  const [y2, m2, d2] = p.to.split('-').map(Number) as [number, number, number];
  if (d1 !== 1 || y !== y2 || m !== m2) return priorPeriod(p);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  // A whole month is compared with the whole month before (30 Nov is Nov's last day: 31 Oct).
  const wholeMonth = d2 === new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(pm).padStart(2, '0');
  return { from: `${py}-${mm}-01`, to: `${py}-${mm}-${String(wholeMonth ? last : Math.min(d2, last)).padStart(2, '0')}` };
}
