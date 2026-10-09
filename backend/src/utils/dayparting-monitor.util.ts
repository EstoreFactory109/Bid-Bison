/**
 * dayparting-monitor.util.ts — pure maths behind the day-parting Monitor view.
 *
 * Two questions, both answered from data the system already has:
 *   1. Is the hourly feed complete?  AMS totals per local day vs Amazon's daily SP report.
 *   2. Did the applied plan help?    Spend / sales in boosted, cut and unchanged hours,
 *                                    before vs after the plan went live.
 */
import { localDowHour, type HourlyPoint } from './dayparting-profile.util.js';

export interface DayTotals { clicks: number; cost: number; sales: number }

export interface HealthRow {
  date: string;              // marketplace-local YYYY-MM-DD
  ams: DayTotals;
  report: DayTotals | null;  // null when the daily report has no row for that date yet
  /** AMS spend vs report spend, percent difference. Null when either side has no spend. */
  costDiffPct: number | null;
  /** Conversions attribute for days after the click — the last few days are still moving. */
  settling: boolean;
}

const zero = (): DayTotals => ({ clicks: 0, cost: 0, sales: 0 });
const r2 = (n: number) => Math.round(n * 100) / 100;

function parseUtc(t: string): number {
  return Date.parse(t.includes('T') ? t : `${t.replace(' ', 'T')}Z`);
}

/** The marketplace-local calendar date of a UTC timestamp. */
export function localDate(utcMs: number, tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(utcMs));
  } catch {
    return new Date(utcMs).toISOString().slice(0, 10);
  }
}

export function dailyHealth(
  points: HourlyPoint[],
  reportRows: Array<{ date: string } & DayTotals>,
  tz: string,
  days: number,
  nowMs: number,
  settlingDays = 3,
): HealthRow[] {
  const ams = new Map<string, DayTotals>();
  for (const p of points) {
    const t = parseUtc(p.timeWindowStart);
    if (Number.isNaN(t)) continue;
    const d = localDate(t, tz);
    const a = ams.get(d) ?? zero();
    a.clicks += p.clicks; a.cost += p.cost; a.sales += p.sales;
    ams.set(d, a);
  }
  const report = new Map(reportRows.map((r) => [r.date, { clicks: r.clicks, cost: r.cost, sales: r.sales }]));

  const out: HealthRow[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = localDate(nowMs - i * 86_400_000, tz);
    const a = ams.get(date) ?? zero();
    const rep = report.get(date) ?? null;
    const costDiffPct = rep && rep.cost > 0 && a.cost > 0 ? r2(((a.cost - rep.cost) / rep.cost) * 100) : null;
    out.push({
      date,
      ams: { clicks: a.clicks, cost: r2(a.cost), sales: r2(a.sales) },
      report: rep ? { clicks: rep.clicks, cost: r2(rep.cost), sales: r2(rep.sales) } : null,
      costDiffPct,
      settling: i < settlingDays,
    });
  }
  return out;
}

export interface ClassTotals { clicks: number; cost: number; sales: number; acos: number | null; costPerDay: number; salesPerDay: number }
export interface Outcome {
  before: { boosted: ClassTotals; cut: ClassTotals; unchanged: ClassTotals; all: ClassTotals };
  after:  { boosted: ClassTotals; cut: ClassTotals; unchanged: ClassTotals; all: ClassTotals };
  beforeDays: number;
  afterDays: number;
}

/**
 * Splits each hour into the class the plan's grid gave its weekday × hour (boosted > 1,
 * cut < 1, unchanged = 1), and totals the window before the plan went live against the window
 * after. Per-day figures make two windows of different lengths comparable.
 */
export function outcomeByClass(
  points: HourlyPoint[],
  grid: number[][],
  tz: string,
  appliedAtMs: number,
  nowMs: number,
  windowDays = 14,
): Outcome {
  const dayMs = 86_400_000;
  const beforeStart = appliedAtMs - windowDays * dayMs;
  const afterEnd = Math.min(nowMs, appliedAtMs + windowDays * dayMs);
  type Acc = { clicks: number; cost: number; sales: number };
  const blank = () => ({ boosted: { clicks: 0, cost: 0, sales: 0 }, cut: { clicks: 0, cost: 0, sales: 0 }, unchanged: { clicks: 0, cost: 0, sales: 0 } } as Record<'boosted' | 'cut' | 'unchanged', Acc>);
  const before = blank();
  const after = blank();

  for (const p of points) {
    const t = parseUtc(p.timeWindowStart);
    if (Number.isNaN(t)) continue;
    const side = t >= beforeStart && t < appliedAtMs ? before : t >= appliedAtMs && t < afterEnd ? after : null;
    if (!side) continue;
    const at = localDowHour(p.timeWindowStart, tz);
    if (!at) continue;
    const m = grid[at.dow]?.[at.hour] ?? 1;
    const cls = m > 1 ? 'boosted' : m < 1 ? 'cut' : 'unchanged';
    side[cls].clicks += p.clicks; side[cls].cost += p.cost; side[cls].sales += p.sales;
  }

  const beforeDays = windowDays;
  const afterDays = Math.max(0, Math.round(((afterEnd - appliedAtMs) / dayMs) * 10) / 10);
  const fin = (a: Acc, d: number): ClassTotals => ({
    clicks: a.clicks, cost: r2(a.cost), sales: r2(a.sales),
    acos: a.sales > 0 ? r2((a.cost / a.sales) * 100) : null,
    costPerDay: d > 0 ? r2(a.cost / d) : 0,
    salesPerDay: d > 0 ? r2(a.sales / d) : 0,
  });
  const sum = (x: Record<string, Acc>): Acc => Object.values(x).reduce(
    (s, a) => ({ clicks: s.clicks + a.clicks, cost: s.cost + a.cost, sales: s.sales + a.sales }), { clicks: 0, cost: 0, sales: 0 });

  return {
    before: { boosted: fin(before.boosted, beforeDays), cut: fin(before.cut, beforeDays), unchanged: fin(before.unchanged, beforeDays), all: fin(sum(before), beforeDays) },
    after:  { boosted: fin(after.boosted, afterDays),  cut: fin(after.cut, afterDays),  unchanged: fin(after.unchanged, afterDays),  all: fin(sum(after), afterDays) },
    beforeDays,
    afterDays,
  };
}
