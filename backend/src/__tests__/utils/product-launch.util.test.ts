import { describe, expect, it } from 'vitest';
import { isNewLaunch, launchDates, parseOpenDate } from '../../utils/product-launch.util.js';
import { newFirst } from '../../services/unadvertised-products.service.js';

describe('parseOpenDate', () => {
  it("reads Amazon's US and European formats", () => {
    expect(parseOpenDate('2026-10-23 05:41:07 PDT')).toBe('2026-10-23');
    expect(parseOpenDate('23/10/2026 05:41:07 BST')).toBe('2026-10-23');
    expect(parseOpenDate('05.03.2026 10:00:00 MEZ')).toBe('2026-03-05');
    expect(parseOpenDate('10/23/2026 05:41:07')).toBe('2026-10-23');
  });
  it('unreadable is null', () => {
    expect(parseOpenDate('')).toBeNull();
    expect(parseOpenDate(null)).toBeNull();
    expect(parseOpenDate('2026-02-30 00:00:00')).toBeNull();
    expect(parseOpenDate('yesterday')).toBeNull();
  });
});

describe('launch day', () => {
  it('the earliest open date per ASIN, earlier when it already sold before', () => {
    const d = launchDates([
      { asin: 'b0a', open_date: '2026-10-23 05:41:07 PDT' },
      { asin: 'B0A', open_date: '2026-10-25 05:41:07 PDT' },
      { asin: 'B0B', open_date: '2026-10-20 00:00:00 PDT' },
      { asin: 'B0C', open_date: '' },
    ], new Map([['B0B', '2025-01-02']]));
    expect([...d]).toEqual([['B0A', '2026-10-23'], ['B0B', '2025-01-02']]);
  });
  it('new means launched in the last 30 days', () => {
    expect(isNewLaunch('2026-10-23', '2026-11-02')).toBe(true);
    expect(isNewLaunch('2026-10-03', '2026-11-02')).toBe(false);
    expect(isNewLaunch('2026-11-05', '2026-11-02')).toBe(false);
    expect(isNewLaunch(null, '2026-11-02')).toBe(false);
  });
});

describe('the no-campaign popup', () => {
  it('lists new launches first, newest first, then the rest in their order', () => {
    const p = (asin: string, stock: number) => ({ asin, sku: null, title: null, image: null, stock });
    const out = newFirst([p('A', 90), p('B', 50), p('C', 10), p('D', 5)], new Map([
      ['C', { launched_at: '2026-10-20', is_new: true }],
      ['D', { launched_at: '2026-10-28', is_new: true }],
      ['A', { launched_at: '2024-01-01', is_new: false }],
    ]));
    expect(out.map((x) => [x.asin, x.is_new])).toEqual([['D', true], ['C', true], ['A', false], ['B', false]]);
  });
});
