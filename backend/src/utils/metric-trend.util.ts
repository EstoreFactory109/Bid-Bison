/**
 * B Mate `metric_trend`: ad numbers by day, week or month. The SQL groups each ad type's report
 * rows into buckets; this file merges the ad types, works out the ratios from the SUMMED
 * figures (never an average of daily ratios) and says which buckets are not whole.
 * Pure, for the tests.
 */
import { changePct } from './period-compare.util.js';
import { round2 } from './number.util.js';

export type Granularity = 'day' | 'week' | 'month';
export const GRANULARITIES: readonly Granularity[] = ['day', 'week', 'month'];
/** Most buckets one answer may hold. */
export const MAX_BUCKETS = 120;

const DAY = 86_400_000;
const ms = (d: string): number => Date.parse(`${d}T00:00:00Z`);
const fmt = (t: number): string => new Date(t).toISOString().slice(0, 10);

/** SQL for the bucket label of a date column. Fixed text, no user input. Weeks start on Monday. */
export function bucketSql(col: string, g: Granularity): string {
  if (g === 'month') return `DATE_FORMAT(${col}, '%Y-%m-01')`;
  if (g === 'week') return `DATE_FORMAT(DATE_SUB(${col}, INTERVAL WEEKDAY(${col}) DAY), '%Y-%m-%d')`;
  return `DATE_FORMAT(${col}, '%Y-%m-%d')`;
}

/** First and last day a bucket label covers. */
export function bucketRange(label: string, g: Granularity): { from: string; to: string } {
  if (g === 'day') return { from: label, to: label };
  if (g === 'week') return { from: label, to: fmt(ms(label) + 6 * DAY) };
  const d = new Date(ms(label));
  return { from: label, to: fmt(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)) };
}

/** How many buckets a period holds (so a daily answer over a year can be refused before the query). */
export function bucketCount(from: string, to: string, g: Granularity): number {
  const first = bucketRange(bucketLabelOf(from, g), g).from;
  let n = 0;
  for (let t = ms(first); t <= ms(to); ) {
    n++;
    const r = bucketRange(fmt(t), g);
    t = ms(r.to) + DAY;
  }
  return n;
}

/** The bucket label a date falls in (the JS twin of bucketSql). */
export function bucketLabelOf(date: string, g: Granularity): string {
  if (g === 'day') return date;
  if (g === 'month') return `${date.slice(0, 7)}-01`;
  const dow = (new Date(ms(date)).getUTCDay() + 6) % 7; // Monday = 0
  return fmt(ms(date) - dow * DAY);
}

export interface RawBucket { bucket: string; impressions: number; clicks: number; spend: number; sales: number; orders: number; days: number }

export interface TrendRow {
  bucket: string;
  from: string;
  to: string;
  /** Days of the bucket that have report rows. */
  days_with_data: number;
  /** The bucket reaches outside the period asked for, or has report days missing. Do not compare it with whole ones. */
  partial: boolean;
  impressions: number;
  clicks: number;
  spend: number;
  sales: number;
  orders: number;
  acos: number | null;
  roas: number | null;
  cpc: number | null;
  ctr: number | null;
  cvr: number | null;
  /** Change against the bucket before, %, only between two whole buckets. */
  vs_previous?: { spend: number | null; sales: number | null; acos_points: number | null };
}

/** Merge the ad types' buckets (same label = summed), order them, add ratios and flags. */
export function buildTrend(parts: readonly (readonly RawBucket[])[], per: { from: string; to: string }, g: Granularity): TrendRow[] {
  const by = new Map<string, RawBucket>();
  for (const p of parts) for (const r of p) {
    const s = by.get(r.bucket) ?? { bucket: r.bucket, impressions: 0, clicks: 0, spend: 0, sales: 0, orders: 0, days: 0 };
    s.impressions += r.impressions; s.clicks += r.clicks; s.spend += r.spend; s.sales += r.sales; s.orders += r.orders;
    // Different ad types may have rows on different days: the most days any of them has.
    s.days = Math.max(s.days, r.days);
    by.set(r.bucket, s);
  }
  const rows = [...by.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)).map((s): TrendRow => {
    const range = bucketRange(s.bucket, g);
    const expected = Math.round((Math.min(ms(range.to), ms(per.to)) - Math.max(ms(range.from), ms(per.from))) / DAY) + 1;
    const spend = round2(s.spend), sales = round2(s.sales);
    return {
      bucket: s.bucket, from: range.from, to: range.to, days_with_data: s.days,
      partial: range.from < per.from || range.to > per.to || s.days < expected,
      impressions: Math.round(s.impressions), clicks: Math.round(s.clicks), spend, sales, orders: Math.round(s.orders),
      acos: sales > 0 ? round2((spend / sales) * 100) : null,
      roas: spend > 0 ? round2(sales / spend) : null,
      cpc: s.clicks > 0 ? round2(spend / s.clicks) : null,
      ctr: s.impressions > 0 ? round2((s.clicks / s.impressions) * 100) : null,
      cvr: s.clicks > 0 ? round2((s.orders / s.clicks) * 100) : null,
    };
  });
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1]!, b = rows[i]!;
    if (a.partial || b.partial) continue;
    b.vs_previous = {
      spend: changePct(b.spend, a.spend), sales: changePct(b.sales, a.sales),
      acos_points: a.acos != null && b.acos != null ? round2(b.acos - a.acos) : null,
    };
  }
  return rows;
}
