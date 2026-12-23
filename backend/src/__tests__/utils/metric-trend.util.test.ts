/** metric_trend: bucket maths (utils/metric-trend.util.ts). */
import { describe, it, expect } from 'vitest';
import { bucketCount, bucketLabelOf, bucketRange, bucketSql, buildTrend, type RawBucket } from '../../utils/metric-trend.util.js';

const b = (bucket: string, spend: number, sales: number, days: number, extra: Partial<RawBucket> = {}): RawBucket =>
  ({ bucket, impressions: 1000, clicks: 100, spend, sales, orders: 10, days, ...extra });

describe('buckets', () => {
  it('weeks start on Monday, months on the 1st', () => {
    expect(bucketLabelOf('2026-12-16', 'week')).toBe('2026-12-14'); // a Wednesday
    expect(bucketLabelOf('2026-12-14', 'week')).toBe('2026-12-14');
    expect(bucketLabelOf('2026-12-20', 'week')).toBe('2026-12-14'); // Sunday
    expect(bucketLabelOf('2026-12-16', 'month')).toBe('2026-12-01');
    expect(bucketLabelOf('2026-12-16', 'day')).toBe('2026-12-16');
  });
  it('ranges', () => {
    expect(bucketRange('2026-12-14', 'week')).toEqual({ from: '2026-12-14', to: '2026-12-20' });
    expect(bucketRange('2026-02-01', 'month')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(bucketRange('2028-02-01', 'month').to).toBe('2028-02-29');
  });
  it('counts the buckets of a period', () => {
    expect(bucketCount('2026-12-01', '2026-12-31', 'day')).toBe(31);
    expect(bucketCount('2026-12-01', '2026-12-31', 'week')).toBe(5); // Mondays 30 Nov, 7, 14, 21, 28 Dec
    expect(bucketCount('2026-10-15', '2026-12-16', 'month')).toBe(3);
  });
  it('SQL is fixed text per grouping', () => {
    expect(bucketSql('report_date', 'month')).toContain("'%Y-%m-01'");
    expect(bucketSql('report_date', 'week')).toContain('WEEKDAY(report_date)');
    expect(bucketSql('report_date', 'day')).toContain("'%Y-%m-%d'");
  });
});

describe('buildTrend', () => {
  const per = { from: '2026-12-01', to: '2026-12-31' };

  it('sums ad types in one bucket and works ratios from the sums', () => {
    const rows = buildTrend([[b('2026-12-01', 100, 400, 31)], [b('2026-12-01', 50, 100, 31, { clicks: 50, orders: 5 })]], per, 'month');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ spend: 150, sales: 500, orders: 15, clicks: 150, acos: 30, roas: 3.33, cpc: 1, partial: false, days_with_data: 31 });
  });

  it('marks buckets cut by the period or missing report days as partial', () => {
    const rows = buildTrend([[b('2026-11-30', 10, 40, 2), b('2026-12-07', 10, 40, 7), b('2026-12-14', 10, 40, 5)]], { from: '2026-12-01', to: '2026-12-31' }, 'week');
    expect(rows.map((r) => r.partial)).toEqual([true, false, true]);
  });

  it('compares only whole buckets with the one before', () => {
    const rows = buildTrend([[b('2026-12-07', 100, 400, 7), b('2026-12-14', 150, 450, 7), b('2026-12-21', 90, 300, 3)]], per, 'week');
    expect(rows[0]!.vs_previous).toBeUndefined();
    expect(rows[1]!.vs_previous).toEqual({ spend: 50, sales: 12.5, acos_points: 8.33 });
    expect(rows[2]!.vs_previous).toBeUndefined(); // partial: only 3 of 7 days (and it runs past the end)
  });

  it('ratios are null when there is nothing to divide by', () => {
    const rows = buildTrend([[b('2026-12-01', 0, 0, 31, { clicks: 0, impressions: 0, orders: 0 })]], per, 'month');
    expect(rows[0]).toMatchObject({ acos: null, roas: null, cpc: null, ctr: null, cvr: null });
  });

  it('orders buckets by date', () => {
    const rows = buildTrend([[b('2026-12-14', 1, 1, 7), b('2026-12-07', 1, 1, 7)]], per, 'week');
    expect(rows.map((r) => r.bucket)).toEqual(['2026-12-07', '2026-12-14']);
  });
});
