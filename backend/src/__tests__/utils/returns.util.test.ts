import { describe, expect, it } from 'vitest';
import { HIGH_RETURN_PCT, reasonLabel, summarizeReturns, type ReturnRow } from '../../utils/returns.util.js';

const row = (asin: string, quantity: number, reason: string, disposition = 'SELLABLE', title: string | null = null): ReturnRow =>
  ({ asin, sku: null, title, quantity, reason, disposition });

describe('reasonLabel', () => {
  it('uses plain words for known codes and makes unknown ones readable', () => {
    expect(reasonLabel('PART_NOT_COMPATIBLE')).toBe('Part not compatible');
    expect(reasonLabel('SOMETHING_NEW')).toBe('Something new');
    expect(reasonLabel('')).toBe('Not given');
    expect(reasonLabel(null)).toBe('Not given');
  });
});

describe('summarizeReturns', () => {
  const rows = [
    row('B000000001', 4, 'DEFECTIVE', 'CUSTOMER_DAMAGED', 'Soft top'),
    row('B000000001', 2, 'NOT_COMPATIBLE', 'SELLABLE'),
    row('B000000002', 1, 'NO_REASON_GIVEN'),
    row('b000000003', 5, 'DEFECTIVE'),
  ];
  const sold = new Map([['B000000001', 40], ['B000000002', 200], ['B000000003', 10]]);

  it('counts units, reasons and the rate per product, high returns first, then most units', () => {
    const s = summarizeReturns(rows, sold);
    expect(s.units_returned).toBe(12);
    expect(s.units_sold).toBe(250);
    expect(s.return_rate_pct).toBe(4.8);
    expect(s.products.map((p) => p.asin)).toEqual(['B000000001', 'B000000003', 'B000000002']);
    const first = s.products.find((p) => p.asin === 'B000000001')!;
    expect(first).toMatchObject({ units_returned: 6, units_sold: 40, return_rate_pct: 15, title: 'Soft top' });
    expect(first.top_reasons[0]).toMatchObject({ reason: 'DEFECTIVE', units: 4, share_pct: 66.7, label: 'Defective' });
    expect(first.resellable_pct).toBe(33.3);
    expect(s.reasons[0]).toMatchObject({ reason: 'DEFECTIVE', units: 9 });
  });

  it('marks high returns only with enough returns and enough sales', () => {
    const s = summarizeReturns(rows, sold);
    // 15% of 40 with 6 returns: yes. 50% of 10 sold: too few sold to mean anything.
    expect(s.products.find((p) => p.asin === 'B000000001')!.high_return).toBe(true);
    expect(s.products.find((p) => p.asin === 'B000000003')!.high_return).toBe(false);
    expect(HIGH_RETURN_PCT).toBe(10);
  });

  it('never invents a rate when units sold are unknown or zero', () => {
    const none = summarizeReturns(rows, null);
    expect(none.return_rate_pct).toBeNull();
    expect(none.units_sold).toBeNull();
    expect(none.products.every((p) => p.return_rate_pct === null && p.units_sold === null)).toBe(true);
    const missing = summarizeReturns([row('B000000009', 2, 'DEFECTIVE')], new Map([['B000000001', 5]]));
    expect(missing.products[0]!.units_sold).toBeNull();
    expect(missing.products[0]!.return_rate_pct).toBeNull();
    const zero = summarizeReturns([row('B000000009', 2, 'DEFECTIVE')], new Map([['B000000009', 0]]));
    expect(zero.products[0]!.return_rate_pct).toBeNull();
  });

  it('counts a missing quantity as one unit, skips rows with no ASIN and cuts the list', () => {
    const s = summarizeReturns([row('B000000001', 0, 'X'), row('', 3, 'X'), row('B000000002', 1, 'X')], null, 1);
    expect(s.units_returned).toBe(2);
    expect(s.products).toHaveLength(1);
    expect(s.products_total).toBe(2);
  });

  it('handles no returns at all', () => {
    const s = summarizeReturns([], new Map([['B000000001', 10]]));
    expect(s).toMatchObject({ units_returned: 0, units_sold: 10, return_rate_pct: 0, reasons: [], products: [], products_total: 0 });
  });
});
