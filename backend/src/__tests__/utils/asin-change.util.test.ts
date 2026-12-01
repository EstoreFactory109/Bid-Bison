/** Why one product's sales changed (utils/asin-change.util.ts). */
import { describe, it, expect } from 'vitest';
import { asinChangeReasons, type AsinPeriodFacts } from '../../utils/asin-change.util.js';

const f = (over: Partial<AsinPeriodFacts> = {}): AsinPeriodFacts => ({
  days: 30, storeSales: 3000, units: 100, adSpend: 300, adSales: 1200, impressions: 50000, clicks: 600, oosDays: 0, ...over,
});

describe('asinChangeReasons', () => {
  it('finds nothing when nothing moved', () => {
    expect(asinChangeReasons(f(), f())).toMatchObject({ direction: 'flat', reasons: [] });
  });

  it('names a stock-out first', () => {
    const r = asinChangeReasons(f({ storeSales: 1500, units: 50, oosDays: 12 }), f());
    expect(r.direction).toBe('down');
    expect(r.reasons[0]).toMatchObject({ kind: 'out_of_stock' });
    expect(r.reasons[0]!.text).toContain('12 of 30');
  });

  it('names stopped ads and lost visibility apart', () => {
    expect(asinChangeReasons(f({ adSpend: 0, adSales: 0, impressions: 0, clicks: 0 }), f()).reasons.map((x) => x.kind)).toContain('ad_spend');
    const vis = asinChangeReasons(f({ impressions: 20000 }), f());
    expect(vis.reasons.map((x) => x.kind)).toEqual(['ad_visibility']);
  });

  it('names a price change and organic sales', () => {
    const r = asinChangeReasons(f({ storeSales: 2000, units: 60, adSales: 1200 }), f());
    const kinds = r.reasons.map((x) => x.kind);
    expect(kinds).toContain('price');
    expect(kinds).toContain('organic');
  });

  it('compares per day, so periods of different lengths are fair', () => {
    expect(asinChangeReasons(f({ days: 15, storeSales: 1500, units: 50, adSpend: 150, adSales: 600, impressions: 25000, clicks: 300 }), f()).direction).toBe('flat');
  });

  it('says when there were no sales either side', () => {
    expect(asinChangeReasons(f({ storeSales: 0, units: 0 }), f({ storeSales: 0, units: 0 })).direction).toBe('no_sales');
  });
});
