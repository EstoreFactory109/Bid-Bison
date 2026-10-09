/**
 * Tests for the dashboard's KPI builder.
 *
 * THE RELATIONSHIP THESE PIN. order_report_data is the all-orders flat file, so
 * it already contains the orders the ads produced:
 *
 *     order sales = ad sales + organic sales
 *
 * The builder used to compute total sales as `ad sales + order sales`, counting
 * every ad-driven sale twice. That inflated the denominator of TACoS and made ad
 * spend look less significant than it is — and the more ad-driven the account, the
 * larger the understatement. The same relationship is already encoded in
 * advertising.repository.ts, which derives organic_sales as
 * total_ordered_sales - SUM(sales14d) and computes TACoS over
 * total_ordered_sales alone; these tests hold the two in agreement.
 *
 * ACoS is deliberately unaffected: it is spend over AD sales, and always was.
 */

import { describe, expect, it } from 'vitest';
import { buildPerformanceMetrics, kpiDelta } from '../../utils/dashboard-metrics.util.js';

/** One pre-grouped metrics row, as getRawMetrics returns them. */
const row = (over: Record<string, number> = {}) => ({
  spend: 0, sales: 0, clicks: 0, unit_ordered: 0,
  CVR: 0, CPC: 0, SPC: 0, CTR: 0,
  ...over,
});

describe('buildPerformanceMetrics — total sales is order sales', () => {
  it('reports order sales as the total, without adding ad sales on top', () => {
    // $400 of the $1,000 in orders came through ads.
    const m = buildPerformanceMetrics([row({ spend: 100, sales: 400 })], [], 1000, 0);

    expect(m.sales.current).toBe(400);
    expect(m.total_sales.current).toBe(1000);
  });

  it('computes TACoS over order sales — 10%, not the 7.1% double-counting gave', () => {
    const m = buildPerformanceMetrics([row({ spend: 100, sales: 400 })], [], 1000, 0);

    expect(m.tacos.current).toBe(10);
    // What `sales + orderSales` produced: 100 / 1400.
    expect(m.tacos.current).not.toBe(7.14);
  });

  it('understated TACoS most on the most ad-driven accounts', () => {
    // 90% of sales ad-driven: the old formula nearly halved the figure.
    const m = buildPerformanceMetrics([row({ spend: 200, sales: 900 })], [], 1000, 0);

    expect(m.tacos.current).toBe(20);          // 200 / 1000
    // The old formula: 200 / 1900 = 10.53.
    expect(m.tacos.current).toBeGreaterThan(10.53 * 1.8);
  });

  it('leaves ACoS alone — that one is spend over AD sales and always was', () => {
    const m = buildPerformanceMetrics([row({ spend: 100, sales: 400 })], [], 1000, 0);

    expect(m.acos.current).toBe(25);   // 100 / 400
    expect(m.roas.current).toBe(4);    // 400 / 100
  });

  it('applies the same rule to the comparison period, so the delta is honest', () => {
    const m = buildPerformanceMetrics(
      [row({ spend: 100, sales: 400 })],
      [row({ spend: 100, sales: 400 })],
      1000,
      2000,
    );

    expect(m.total_sales.prev).toBe(2000);
    expect(m.tacos.prev).toBe(5);              // 100 / 2000
    expect(m.tacos.current).toBe(10);
    // Spend held flat while sales halved, so TACoS doubled: a real 100% rise.
    expect(m.tacos.change_percentage).toBe(100);
  });

  it('reports TACoS as 0 when there are no order sales, rather than falling back to ACoS', () => {
    // An account whose orders report has not synced. 0 is not a claim that ad
    // spend is free — it is the absence of a denominator — but the previous
    // behaviour silently substituted ad sales and printed ACoS in the TACoS slot,
    // which reads as a real number and is not one.
    const m = buildPerformanceMetrics([row({ spend: 100, sales: 400 })], [], 0, 0);

    expect(m.total_sales.current).toBe(0);
    expect(m.tacos.current).toBe(0);
    expect(m.acos.current).toBe(25);
  });

  it('sums several ad types into one figure', () => {
    const m = buildPerformanceMetrics(
      [row({ spend: 60, sales: 240 }), row({ spend: 40, sales: 160 })],
      [],
      1000,
      0,
    );

    expect(m.spend.current).toBe(100);
    expect(m.sales.current).toBe(400);
    expect(m.tacos.current).toBe(10);
  });

  it('handles empty inputs without producing NaN', () => {
    const m = buildPerformanceMetrics([], [], 0, 0);

    for (const v of Object.values(m)) {
      expect(Number.isFinite(v.current)).toBe(true);
      expect(Number.isFinite(v.prev)).toBe(true);
      expect(Number.isFinite(v.change_percentage)).toBe(true);
    }
  });

  it('rounds money to two decimals', () => {
    const m = buildPerformanceMetrics([row({ spend: 33.333, sales: 66.666 })], [], 99.999, 0);

    expect(m.spend.current).toBe(33.33);
    expect(m.sales.current).toBe(66.67);
    expect(m.total_sales.current).toBe(100);
  });
});

describe('kpiDelta', () => {
  it('pairs current and previous with the change between them', () => {
    expect(kpiDelta(150, 100)).toEqual({ current: 150, prev: 100, change_percentage: 50 });
  });

  it('does not divide by zero on a previous of zero', () => {
    const d = kpiDelta(150, 0);
    expect(Number.isFinite(d.change_percentage)).toBe(true);
  });
});

describe('buildPerformanceMetrics — ratios come from period totals', () => {
  // Two days of rows carrying (wrong-to-sum) per-row ratios. The builder must
  // ignore those and divide the totals instead.
  const days = [
    row({ spend: 10, sales: 40, clicks: 20, unit_ordered: 2, impressions: 1000, CVR: 10, CPC: 0.5, SPC: 2, CTR: 2 }),
    row({ spend: 30, sales: 60, clicks: 80, unit_ordered: 6, impressions: 3000, CVR: 7.5, CPC: 0.38, SPC: 0.75, CTR: 2.67 }),
  ];

  it('computes CVR, CPC, SPC and CTR as total numerator over total denominator', () => {
    const m = buildPerformanceMetrics(days, days, 0, 0);

    expect(m.cvr.current).toBe(8);     // 8 orders / 100 clicks
    expect(m.cpc.current).toBe(0.4);   // $40 / 100 clicks
    expect(m.spc.current).toBe(1);     // $100 / 100 clicks
    expect(m.ctr.current).toBe(2.5);   // 100 clicks / 4000 impressions
    expect(m.cvr.prev).toBe(8);
  });

  it('returns zero instead of dividing by zero', () => {
    const m = buildPerformanceMetrics([row({ spend: 5 })], [], 0, 0);

    expect(m.cvr.current).toBe(0);
    expect(m.cpc.current).toBe(0);
    expect(m.spc.current).toBe(0);
    expect(m.ctr.current).toBe(0);
  });
});
