/**
 * Tests for metrics.util — the KPI arithmetic every dashboard, report and rule
 * evaluation reads through.
 *
 * WHY THIS EXISTS
 * Every calc* function guards its own divisor. That guard is the whole point:
 * an unguarded division yields NaN or Infinity, and both survive JSON
 * serialisation into the dashboard as blank or "∞" cells, then poison any
 * local column sort (`NaN - NaN`) and every downstream aggregate. Zero is the
 * correct answer for "no denominator" here, matching the IFNULL(...,0)
 * convention the report SQL already applies.
 *
 * ZERO_CAMPAIGN_METRICS is pinned separately: its own doc comment states the
 * keys must stay in sync with the SELECT aliases in getCampaignListMetrics(),
 * and a key silently dropping out is invisible until a campaign row renders
 * with a bare "%" in production.
 */

import { describe, expect, it } from 'vitest';
import {
  ZERO_CAMPAIGN_METRICS,
  calcAcos,
  calcCpc,
  calcCpm,
  calcCtr,
  calcCvr,
  calcRoas,
  calcRoasPer,
  calcSpc,
  calcSpm,
  sumColumn,
} from '../../utils/metrics.util.js';

describe('divisor guards — every ratio returns 0, never NaN or Infinity', () => {
  // [name, fn, numerator-ish arg, the arg that acts as the divisor]
  const cases: Array<[string, (a: number, b: number) => number]> = [
    ['calcAcos (sales)', calcAcos],
    ['calcRoas (spend)', calcRoas],
    ['calcRoasPer (spend)', calcRoasPer],
    ['calcCpc (clicks)', calcCpc],
    ['calcCtr (impressions)', calcCtr],
    ['calcCpm (impressions)', calcCpm],
    ['calcSpm (impressions)', calcSpm],
    ['calcSpc (clicks)', calcSpc],
    ['calcCvr (clicks)', calcCvr],
  ];

  it.each(cases)('%s returns 0 when the divisor is 0', (_name, fn) => {
    expect(fn(100, 0)).toBe(0);
  });

  it.each(cases)('%s returns 0 when the divisor is negative', (_name, fn) => {
    // Guards are `> 0`, not `!== 0` — a negative divisor must also short-circuit
    // rather than produce a negative ratio that reads as a real figure.
    expect(fn(100, -5)).toBe(0);
  });

  it.each(cases)('%s never yields NaN for a 0/0 input', (_name, fn) => {
    expect(fn(0, 0)).toBe(0);
    expect(Number.isNaN(fn(0, 0))).toBe(false);
  });
});

describe('calcAcos', () => {
  it('is spend as a percentage of sales', () => {
    expect(calcAcos(25, 100)).toBe(25);
  });

  it('rounds to 2 decimals', () => {
    // 10/3 * 100 = 333.333… → 333.33
    expect(calcAcos(10, 3)).toBe(333.33);
  });

  it('can exceed 100% — spending more than you earn is a real state', () => {
    expect(calcAcos(200, 100)).toBe(200);
  });

  it('is 0 when there is no spend but there are sales', () => {
    expect(calcAcos(0, 100)).toBe(0);
  });
});

describe('calcRoas / calcRoasPer', () => {
  it('calcRoas is the multiplier, calcRoasPer the same figure as a percentage', () => {
    expect(calcRoas(400, 100)).toBe(4);
    expect(calcRoasPer(400, 100)).toBe(400);
  });

  it('are exact reciprocals of ACoS at the same inputs', () => {
    const spend = 25;
    const sales = 100;
    expect(calcAcos(spend, sales)).toBe(25);
    expect(calcRoasPer(sales, spend)).toBe(400);
  });

  it('rounds to 2 decimals', () => {
    expect(calcRoas(10, 3)).toBe(3.33);
  });
});

describe('calcCpc / calcCtr / calcCpm / calcSpm / calcSpc / calcCvr', () => {
  it('calcCpc is spend per click', () => {
    expect(calcCpc(50, 40)).toBe(1.25);
  });

  it('calcCtr is clicks per impression as a percentage', () => {
    expect(calcCtr(5, 1000)).toBe(0.5);
  });

  it('calcCpm is spend per thousand impressions', () => {
    expect(calcCpm(5, 1000)).toBe(5);
  });

  it('calcSpm is sales per thousand impressions', () => {
    expect(calcSpm(20, 1000)).toBe(20);
  });

  it('calcSpc is sales per click', () => {
    expect(calcSpc(200, 40)).toBe(5);
  });

  it('calcCvr is purchases per click — a ratio, NOT a percentage', () => {
    // Deliberate asymmetry with calcCtr: CVR is not multiplied by 100 here,
    // while the rule-engine thresholds (kpi-threshold, recommendation) compare
    // cvr against percentage-scale numbers like 5 and 10. Anything feeding this
    // value into those comparisons has to scale it first.
    expect(calcCvr(4, 40)).toBe(0.1);
  });

  it('rounds each to 2 decimals', () => {
    expect(calcCpc(10, 3)).toBe(3.33);
    expect(calcCtr(1, 3)).toBe(33.33);
  });
});

describe('sumColumn', () => {
  it('sums the requested key across rows and rounds the total', () => {
    const rows = [{ spend: 1.111 }, { spend: 2.222 }, { spend: 3.333 }];
    expect(sumColumn(rows, 'spend')).toBe(6.67);
  });

  it('treats a missing key as 0 rather than producing NaN', () => {
    expect(sumColumn([{ spend: 10 }, { clicks: 5 }], 'spend')).toBe(10);
  });

  it('treats an unparseable value as 0', () => {
    // `Number('abc') || 0` — the guard that keeps one bad DB cell from
    // NaN-ing an entire column total.
    expect(sumColumn([{ spend: 'abc' }, { spend: '5' }], 'spend')).toBe(5);
  });

  it('treats null and undefined as 0', () => {
    expect(sumColumn([{ spend: null }, { spend: undefined }, { spend: 7 }], 'spend')).toBe(7);
  });

  it('is 0 for an empty row set', () => {
    expect(sumColumn([], 'spend')).toBe(0);
  });

  it('parses numeric strings, which is how mysql2 returns DECIMAL columns', () => {
    expect(sumColumn([{ spend: '10.50' }, { spend: '4.50' }], 'spend')).toBe(15);
  });
});

describe('ZERO_CAMPAIGN_METRICS', () => {
  it('is frozen so a caller cannot mutate the shared zero shape', () => {
    expect(Object.isFrozen(ZERO_CAMPAIGN_METRICS)).toBe(true);
  });

  it('every value is the number 0 — not null, not undefined', () => {
    for (const [key, value] of Object.entries(ZERO_CAMPAIGN_METRICS)) {
      expect(value, `${key} must be numeric 0`).toBe(0);
    }
  });

  it('covers every metric the campaign list renders, so no row is missing a key', () => {
    // Locked to the SELECT aliases of getCampaignListMetrics(). A campaign with
    // no report rows in range is absent from those results entirely; spreading
    // this first is what gives it a complete numeric shape instead of a row
    // with no metric keys at all.
    const required = [
      'impressions', 'clicks', 'CTR', 'spend', 'CPC', 'CPM', 'sales', 'ACoS',
      'RoAS', 'SPC', 'CVR', 'unit_ordered',
      'new_to_brand_orders', 'new_to_brand_orders_percentage',
      'new_to_brand_sales', 'new_to_brand_sales_percentage',
      'detail_page_views', 'viewable_impressions', 'top_of_search_impression_share',
      'video_video_first_quartile', 'video_mid_point', 'video_third_quartile',
      'video_complete', 'video_unmute', 'video_through_rate',
      'click_through_rate_for_views',
    ];

    expect(Object.keys(ZERO_CAMPAIGN_METRICS).sort()).toEqual(required.sort());
  });

  it('spreading it first lets real values win', () => {
    const merged: Record<string, number> = { ...ZERO_CAMPAIGN_METRICS, spend: 42, ACoS: 17.5 };
    expect(merged['spend']).toBe(42);
    expect(merged['ACoS']).toBe(17.5);
    expect(merged['clicks']).toBe(0);
  });
});
