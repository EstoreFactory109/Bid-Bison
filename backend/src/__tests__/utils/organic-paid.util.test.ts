/** Organic vs paid sales per ASIN (utils/organic-paid.util.ts). */
import { describe, it, expect } from 'vitest';
import { organicPaidRows } from '../../utils/organic-paid.util.js';

describe('organicPaidRows', () => {
  it('splits each ASIN into paid and organic, summing several paid sources', () => {
    const rows = organicPaidRows(
      [{ asin: 'B0AAA', sales: 1000, units: 20 }, { asin: 'b0bbb', sales: 200, units: 4 }],
      [{ asin: 'b0aaa', sales: 300 }, { asin: 'B0AAA', sales: 100 }, { asin: 'B0BBB', sales: 50 }],
    );
    const a = rows.find((r) => r.asin === 'B0AAA')!;
    expect(a).toMatchObject({ total_sales: 1000, paid_sales: 400, organic_sales: 600, paid_share: 40, units: 20, paid_above_total: false });
    expect(rows.find((r) => r.asin === 'B0BBB')).toMatchObject({ paid_sales: 50, organic_sales: 150, paid_share: 25 });
  });

  it('never shows organic below zero and flags paid above the store sales', () => {
    const [r] = organicPaidRows([{ asin: 'B0CCC', sales: 100 }], [{ asin: 'B0CCC', sales: 130 }]);
    expect(r).toMatchObject({ organic_sales: 0, paid_share: 100, paid_above_total: true });
  });

  it('keeps an ASIN with ad sales but no store sale, without a share', () => {
    const [r] = organicPaidRows([], [{ asin: 'B0DDD', sales: 20 }]);
    expect(r).toMatchObject({ total_sales: 0, paid_sales: 20, paid_share: null, units: null, paid_above_total: true });
  });
});
