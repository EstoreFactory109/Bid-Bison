/**
 * sales-heatmap.util.ts : when in the week sales happen, as a 7x24 grid in the marketplace's
 * local time, for highlighting the busy slots on the day-parting page. Pure, for the tests.
 *
 * Grid convention: cells[dow][hour], dow 0 = Sunday ... 6 = Saturday, the same convention as
 * utils/dayparting-profile.util.ts and the hourly executor.
 *
 * A slot is highlighted by how it compares with the average slot of the same grid, not by
 * rank: a store that sells evenly round the clock gets no highlights at all, instead of the
 * "top 15%" being painted as peaks when they are not.
 *
 * Two guards against noise (a 60-day grid holds about 15 orders a slot on a mid-size store):
 *   - the measure is half sales, half order count, so one large order cannot make a peak;
 *   - each slot is shrunk toward the same hour on every day by orders / (orders + SHRINK_K),
 *     so a thin slot follows the time-of-day pattern until it has the orders to differ.
 */

import { localDowHour } from './dayparting-profile.util.js';

export interface HeatPoint {
  /** UTC 'YYYY-MM-DD HH:MM:SS' (MySQL) or ISO-8601 with an offset. */
  at: string;
  sales: number;
  orders: number;
  /** Ad spend and clicks, present only for the advertising source. */
  cost?: number;
  clicks?: number;
}

export interface HeatCell {
  sales: number;
  orders: number;
  cost: number;
  clicks: number;
  /** This slot's sales divided by the average slot's (1 = average). */
  ratio: number;
  /** 0 = average or below, 1 = above average, 2 = well above, 3 = peak. */
  level: 0 | 1 | 2 | 3;
  /** Well under the average slot (under half of it). */
  quiet: boolean;
}

export interface Heatmap {
  cells: HeatCell[][];
  total_sales: number;
  total_orders: number;
  /** False when there are too few orders for the pattern to mean anything. */
  enough: boolean;
  /** The busiest slots, best first (up to PEAK_LIST_SIZE), only those with level >= 2. */
  peaks: Array<{ dow: number; hour: number; ratio: number }>;
}

/** Fewer orders than this in the whole period: the grid is noise, nothing is highlighted. */
export const MIN_ORDERS = 30;
export const LEVEL_THRESHOLDS = { 1: 1.15, 2: 1.4, 3: 1.8 } as const;
export const QUIET_BELOW = 0.5;
export const PEAK_LIST_SIZE = 5;
/** Orders a slot needs to count as much as its hour-of-day pattern. */
export const SHRINK_K = 15;
/**
 * A level also needs rank: only the top 10% of slots can be a peak, the top 30% "well above",
 * the top 50% "above". Without it a store that sells all day paints the whole day as peak.
 */
export const RANK_SHARE = { 1: 0.5, 2: 0.3, 3: 0.1 } as const;

const emptyCell = (): HeatCell => ({ sales: 0, orders: 0, cost: 0, clicks: 0, ratio: 0, level: 0, quiet: false });

export function levelOf(ratio: number): HeatCell['level'] {
  if (ratio >= LEVEL_THRESHOLDS[3]) return 3;
  if (ratio >= LEVEL_THRESHOLDS[2]) return 2;
  if (ratio >= LEVEL_THRESHOLDS[1]) return 1;
  return 0;
}

/**
 * Turn an order report `purchase_date` hour and offset into an ISO timestamp.
 * `hour13` is the first 13 characters ('2026-10-06T18' or '2026-10-06 18'), `offset` the last
 * six ('+00:00'); anything that is not an offset is read as UTC.
 */
export function orderHourIso(hour13: string, offset: string): string | null {
  const h = String(hour13 ?? '').trim().replace(' ', 'T');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}$/.test(h)) return null;
  const off = /^[+-]\d{2}:\d{2}$/.test(String(offset ?? '')) ? offset : 'Z';
  return `${h}:00:00${off}`;
}

export function buildHeatmap(points: HeatPoint[], tz: string): Heatmap {
  const cells = Array.from({ length: 7 }, () => Array.from({ length: 24 }, emptyCell));
  let totalSales = 0;
  let totalOrders = 0;
  for (const p of points) {
    const at = localDowHour(p.at, tz);
    if (!at) continue;
    const c = cells[at.dow]![at.hour]!;
    const sales = Number(p.sales) || 0;
    const orders = Number(p.orders) || 0;
    c.sales += sales;
    c.orders += orders;
    c.cost += Number(p.cost) || 0;
    c.clicks += Number(p.clicks) || 0;
    totalSales += sales;
    totalOrders += orders;
  }

  const enough = totalOrders >= MIN_ORDERS;
  // Half sales, half orders. Where no order carried a price yet (pending orders read 0),
  // order counts alone, so the grid still says something true.
  const meanSales = totalSales / 168;
  const meanOrders = totalOrders / 168;
  const raw = (sales: number, orders: number): number => {
    const o = meanOrders > 0 ? orders / meanOrders : 0;
    return meanSales > 0 ? (sales / meanSales + o) / 2 : o;
  };
  const byHour = Array.from({ length: 24 }, (_, h) => {
    let sales = 0; let orders = 0;
    for (let d = 0; d < 7; d++) { sales += cells[d]![h]!.sales; orders += cells[d]![h]!.orders; }
    return raw(sales / 7, orders / 7);
  });
  const peaks: Heatmap['peaks'] = [];

  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      const c = cells[d]![h]!;
      if (enough && meanOrders > 0) {
        const w = c.orders / (c.orders + SHRINK_K);
        const ratio = w * raw(c.sales, c.orders) + (1 - w) * byHour[h]!;
        c.ratio = Math.round(ratio * 100) / 100;
        c.quiet = ratio < QUIET_BELOW;
      }
      c.sales = Math.round(c.sales * 100) / 100;
      c.cost = Math.round(c.cost * 100) / 100;
    }
  }
  if (enough && meanOrders > 0) {
    const sorted = cells.flat().map((c) => c.ratio).sort((a, b) => b - a);
    const floorFor = (share: number): number => sorted[Math.max(0, Math.ceil(168 * share) - 1)]!;
    const rankFloor = { 1: floorFor(RANK_SHARE[1]), 2: floorFor(RANK_SHARE[2]), 3: floorFor(RANK_SHARE[3]) };
    for (let d = 0; d < 7; d++) {
      for (let h = 0; h < 24; h++) {
        const c = cells[d]![h]!;
        let level = levelOf(c.ratio);
        while (level > 0 && c.ratio < rankFloor[level as 1 | 2 | 3]) level = (level - 1) as HeatCell['level'];
        c.level = level;
        if (level >= 2) peaks.push({ dow: d, hour: h, ratio: c.ratio });
      }
    }
  }
  peaks.sort((a, b) => b.ratio - a.ratio || a.dow - b.dow || a.hour - b.hour);

  return {
    cells,
    total_sales: Math.round(totalSales * 100) / 100,
    total_orders: totalOrders,
    enough,
    peaks: peaks.slice(0, PEAK_LIST_SIZE),
  };
}

export interface SlotTotals { sales: number; orders: number; cost: number; clicks: number; acos: number | null }

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/**
 * The grid summed by hour of day (24 rows, every weekday together) and by weekday (7 rows,
 * every hour together), for "performance by hour and day of week" (Aakaar list #39). Cost and
 * ACoS are there only when the grid came from ad data; order-based grids carry no cost.
 */
export function rollupHeatmap(cells: HeatCell[][]): { by_hour: Array<SlotTotals & { hour: number }>; by_weekday: Array<SlotTotals & { day: string }> } {
  const add = (rows: HeatCell[]): SlotTotals => {
    const t = rows.reduce((s, c) => ({ sales: s.sales + c.sales, orders: s.orders + c.orders, cost: s.cost + c.cost, clicks: s.clicks + c.clicks }), { sales: 0, orders: 0, cost: 0, clicks: 0 });
    return {
      sales: Math.round(t.sales * 100) / 100, orders: t.orders, cost: Math.round(t.cost * 100) / 100, clicks: t.clicks,
      acos: t.cost > 0 && t.sales > 0 ? Math.round((t.cost / t.sales) * 10000) / 100 : null,
    };
  };
  return {
    by_hour: Array.from({ length: 24 }, (_, h) => ({ hour: h, ...add(cells.map((day) => day[h]!).filter(Boolean)) })),
    by_weekday: cells.map((day, d) => ({ day: DAY_NAMES[d] ?? String(d), ...add(day) })),
  };
}
