/**
 * dayparting-profile.util.ts — turns a campaign's hourly Marketing Stream history into a
 * 7×24 grid of bid multipliers. Pure: no I/O, no clock reads except through arguments.
 *
 * Grid convention: grid[dow][hour], dow 0 = Sunday … 6 = Saturday, hour in the marketplace's
 * local time — the same convention utils/dayparting.util.ts executes against.
 *
 * The method, and why each step exists:
 *   1. Bucket every hour into its LOCAL weekday × hour. UTC buckets would put a US campaign's
 *      evening peak on the wrong day.
 *   2. Efficiency per cell = cell ROAS ÷ campaign ROAS (≡ campaign ACoS ÷ cell ACoS, but defined
 *      when a cell has spend and no sales: that cell's efficiency is 0, which is the truth).
 *   3. Shrink toward 1.0 by clicks / (clicks + K). A cell with 3 clicks and one lucky order is
 *      noise, not a pattern; it must stay near neutral until it has earned a stronger opinion.
 *   4. Sparse campaigns pool weekdays and weekends per hour (2×24), because 168 cells of a
 *      100-click month are almost all noise.
 */
import { DAYPARTING_PRESETS, type DaypartingPresetKey } from '../config/dayparting-presets.js';
import { round2 as r2 } from './number.util.js';

export interface HourlyPoint {
  /** UTC 'YYYY-MM-DD HH:MM:SS' (MySQL DATETIME) or ISO-8601. */
  timeWindowStart: string;
  clicks: number;
  cost: number;
  sales: number;
  orders: number;
}

export interface CellStats { clicks: number; cost: number; sales: number; orders: number }

export interface CampaignProfile {
  totals: CellStats & { acos: number | null };
  cells: CellStats[][];          // [dow][hour]
  /** The stats each multiplier was actually computed from: `cells`, or the pooled bucket. */
  usedCells: CellStats[][];
  pooled: boolean;
  /** Pre-preset, pre-clamp multipliers. All 1.0 when the campaign has no sales to measure against. */
  rawGrid: number[][];
  measurable: boolean;
}

export const SHRINK_K = 20;
/** No Autopilot day-parting boost goes above this multiplier, whatever the seller's own max (ad expert, Nov 2026). */
export const DAYPARTING_MAX_BOOST = 1.3;
export const POOL_BELOW_CLICKS = 300;
export const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

const emptyCell = (): CellStats => ({ clicks: 0, cost: 0, sales: 0, orders: 0 });
const grid7x24 = <T>(f: () => T): T[][] => Array.from({ length: 7 }, () => Array.from({ length: 24 }, f));

function addInto(a: CellStats, b: CellStats): void {
  a.clicks += b.clicks; a.cost += b.cost; a.sales += b.sales; a.orders += b.orders;
}

/** Local weekday (0=Sun) and hour of a UTC timestamp in `tz`. */
export function localDowHour(utc: string, tz: string): { dow: number; hour: number } | null {
  const iso = utc.includes('T') ? utc : `${utc.replace(' ', 'T')}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', hour12: false }).formatToParts(d);
  } catch {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', hour: '2-digit', hour12: false }).formatToParts(d);
  }
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? '';
  const hr = Number(parts.find((p) => p.type === 'hour')?.value ?? NaN) % 24;
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd);
  if (dow < 0 || Number.isNaN(hr)) return null;
  return { dow, hour: hr };
}

/** An hour with fewer clicks than this keeps a flat bid (x1.0): too little data (ad expert, Nov 2026). */
export const FLAT_BELOW_CLICKS = 5;

function efficiencyMultiplier(cell: CellStats, campaignRoas: number): number {
  if (cell.cost <= 0 || cell.clicks < FLAT_BELOW_CLICKS) return 1;
  const eff = (cell.sales / cell.cost) / campaignRoas;
  const w = cell.clicks / (cell.clicks + SHRINK_K);
  return 1 + w * (eff - 1);
}

export function buildCampaignProfile(points: HourlyPoint[], tz: string): CampaignProfile {
  const cells = grid7x24(emptyCell);
  const totals = emptyCell();
  for (const p of points) {
    const at = localDowHour(p.timeWindowStart, tz);
    if (!at) continue;
    const s = { clicks: p.clicks || 0, cost: p.cost || 0, sales: p.sales || 0, orders: p.orders || 0 };
    addInto(cells[at.dow]![at.hour]!, s);
    addInto(totals, s);
  }

  const acos = totals.sales > 0 ? (totals.cost / totals.sales) * 100 : null;
  const measurable = totals.cost > 0 && totals.sales > 0;
  const pooled = totals.clicks < POOL_BELOW_CLICKS;

  if (!measurable) {
    return { totals: { ...totals, acos }, cells, usedCells: cells, pooled, rawGrid: grid7x24(() => 1), measurable };
  }

  const campaignRoas = totals.sales / totals.cost;
  let usedCells = cells;
  if (pooled) {
    const weekday = Array.from({ length: 24 }, emptyCell);
    const weekend = Array.from({ length: 24 }, emptyCell);
    for (let dow = 0; dow < 7; dow++) {
      for (let h = 0; h < 24; h++) addInto((dow === 0 || dow === 6 ? weekend : weekday)[h]!, cells[dow]![h]!);
    }
    usedCells = Array.from({ length: 7 }, (_, dow) => (dow === 0 || dow === 6 ? weekend : weekday));
  }
  const rawGrid = usedCells.map((row) => row.map((c) => efficiencyMultiplier(c, campaignRoas)));
  return { totals: { ...totals, acos }, cells, usedCells, pooled, rawGrid, measurable };
}

/** Per-hour evidence stored on a plan: what each multiplier was computed from. */
export interface PlanEvidence {
  campaignRoas: number | null;
  pooled: boolean;
  /** [dow][hour] = [clicks, spend, sales] of the bucket the multiplier came from. */
  cells: Array<Array<[number, number, number]>>;
  /** [dow][hour] multiplier before strategy, limits, rounding and churn guard. */
  raw: number[][];
}

export function profileEvidence(profile: CampaignProfile): PlanEvidence {
  return {
    campaignRoas: profile.measurable ? r2(profile.totals.sales / profile.totals.cost) : null,
    pooled: profile.pooled,
    cells: profile.usedCells.map((row) => row.map((c) => [c.clicks, r2(c.cost), r2(c.sales)] as [number, number, number])),
    raw: profile.rawGrid.map((row) => row.map(r2)),
  };
}

export function applyPreset(grid: number[][], preset: DaypartingPresetKey): number[][] {
  const p = DAYPARTING_PRESETS[preset];
  return grid.map((row) => row.map((m) => {
    if (m < 1) return p.allowDown ? m : 1;
    if (m > 1) return p.allowUp ? m : 1;
    return 1;
  }));
}

export function clampAndRound(grid: number[][], min: number, max: number): number[][] {
  return grid.map((row) => row.map((m) => Math.round(Math.min(Math.max(m, min), max) * 20) / 20));
}

/** Moves each cell at most `maxStep` from the previously applied grid. */
export function limitChurn(grid: number[][], previous: number[][] | null, maxStep = 0.2): number[][] {
  if (!previous) return grid;
  return grid.map((row, d) => row.map((m, h) => {
    const prev = previous[d]?.[h] ?? 1;
    return Math.round(Math.min(Math.max(m, prev - maxStep), prev + maxStep) * 20) / 20;
  }));
}

export function isNeutral(grid: number[][]): boolean {
  return grid.every((row) => row.every((m) => m === 1));
}

/** The day_parting_configuration rows the Day-Parting screen and repository use. */
export function gridToConfiguration(grid: number[][]): Array<{ day_name: string; time_value: string; cell_value: number }> {
  const out: Array<{ day_name: string; time_value: string; cell_value: number }> = [];
  for (let dow = 0; dow < 7; dow++) {
    for (let h = 0; h < 24; h++) {
      out.push({ day_name: DAY_NAMES[dow]!, time_value: `${String(h).padStart(2, '0')}:00`, cell_value: grid[dow]?.[h] ?? 1 });
    }
  }
  return out;
}

/**
 * Deterministic preset choice — used when AI is off, fails, or proposes something invalid.
 * ACoS in PERCENT.
 */
export function fallbackDaypartingPreset(profile: CampaignProfile, targetAcos: number | null): DaypartingPresetKey {
  if (!profile.measurable || profile.totals.clicks < 50) return 'none';
  const acos = profile.totals.acos;
  if (acos == null || !targetAcos || targetAcos <= 0) return 'trim_off_hours';
  if (acos > targetAcos * 1.2) return 'trim_off_hours';
  if (acos < targetAcos * 0.8) return 'boost_peaks';
  return 'balanced';
}

/** Hour-of-day efficiency (pooled over all days), for the AI prompt and the UI. */
export function hourOfDayEfficiency(profile: CampaignProfile): number[] {
  if (!profile.measurable) return Array(24).fill(1);
  const roas = profile.totals.sales / profile.totals.cost;
  return Array.from({ length: 24 }, (_, h) => {
    const c = emptyCell();
    for (let dow = 0; dow < 7; dow++) addInto(c, profile.cells[dow]![h]!);
    return Math.round(efficiencyMultiplier(c, roas) * 100) / 100;
  });
}
