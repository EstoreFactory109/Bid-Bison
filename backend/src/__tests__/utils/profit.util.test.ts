/** Profit after ads (utils/profit.util.ts). */
import { describe, it, expect } from 'vitest';
import { parseCostLine, profitRows } from '../../utils/profit.util.js';

describe('profitRows', () => {
  const sales = [{ asin: 'b0aaaaaaaa', sales: 1000, units: 50 }, { asin: 'B0BBBBBBBB', sales: 400, units: 20 }];
  const ads = new Map([['B0AAAAAAAA', 300], ['B0BBBBBBBB', 20]]);

  it('takes COGS, fees and the product ad spend off each product', () => {
    const { rows } = profitRows(sales, ads, new Map([['B0AAAAAAAA', 10], ['B0BBBBBBBB', 5]]), { feePct: 15, totalAdSpend: 400 });
    expect(rows[0]).toMatchObject({ asin: 'B0AAAAAAAA', cogs: 500, fees: 150, ad_spend: 300, profit: 50, margin_pct: 5, loses_money_after_ads: false });
    expect(rows[1]).toMatchObject({ cogs: 100, fees: 60, profit: 220, missing_cogs: false });
  });

  it('takes the other ad spend off at account level only', () => {
    const { totals } = profitRows(sales, ads, new Map([['B0AAAAAAAA', 10], ['B0BBBBBBBB', 5]]), { totalAdSpend: 400 });
    expect(totals).toMatchObject({ sales: 1400, cogs: 600, fees: null, product_ad_spend: 320, other_ad_spend: 80, profit: 400, missing_cogs: 0 });
    expect(totals.margin_pct).toBe(28.57);
  });

  it('never counts a missing cost as 0: no product profit, no account profit', () => {
    const { rows, totals } = profitRows(sales, ads, new Map([['B0AAAAAAAA', 25]]), { totalAdSpend: 320 });
    expect(rows[1]).toMatchObject({ missing_cogs: true, profit: null, loses_money_after_ads: null });
    expect(rows[0]).toMatchObject({ profit: -550, loses_money_after_ads: true });
    expect(totals).toMatchObject({ profit: null, missing_cogs: 1, missing_cogs_sales: 400, profit_of_costed_products: -550 });
  });

  it('ignores a fee % outside 0 to 100', () => {
    expect(profitRows(sales, ads, new Map(), { feePct: 120, totalAdSpend: 0 }).totals.fees).toBeNull();
  });
});

describe('parseCostLine', () => {
  it('reads comma, semicolon and tab lines and skips a header', () => {
    expect(parseCostLine('B0AAAAAAAA, 12.5')).toEqual({ asin: 'B0AAAAAAAA', unit_cost: 12.5 });
    expect(parseCostLine('b0aaaaaaaa;$3.99')).toEqual({ asin: 'B0AAAAAAAA', unit_cost: 3.99 });
    expect(parseCostLine('"B0AAAAAAAA"\t7')).toEqual({ asin: 'B0AAAAAAAA', unit_cost: 7 });
    expect(parseCostLine('ASIN,cost')).toBeNull();
    expect(parseCostLine('  ')).toBeNull();
  });

  it('says what is wrong with a bad line', () => {
    expect(parseCostLine('hello,5')).toEqual({ error: '"hello" is not an ASIN' });
    expect(parseCostLine('B0AAAAAAAA,abc')).toEqual({ error: 'B0AAAAAAAA: "abc" is not a cost' });
    expect(parseCostLine('B0AAAAAAAA,0')).toMatchObject({ error: expect.any(String) });
  });
});
