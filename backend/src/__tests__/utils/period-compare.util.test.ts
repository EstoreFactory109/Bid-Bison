/** Period comparisons (utils/period-compare.util.ts). */
import { describe, it, expect } from 'vitest';
import { changePct, compareKpis, comparisonPeriod, periodDays, priorPeriod, yearEarlier } from '../../utils/period-compare.util.js';

describe('periods', () => {
  it('counts inclusive days and finds the earlier period of the same length', () => {
    expect(periodDays({ from: '2026-11-01', to: '2026-11-30' })).toBe(30);
    expect(priorPeriod({ from: '2026-11-01', to: '2026-11-30' })).toEqual({ from: '2026-10-02', to: '2026-10-31' });
  });

  it('moves a period a year back, 29 February to the 28th', () => {
    expect(yearEarlier('2026-11-28')).toBe('2025-11-28');
    expect(yearEarlier('2028-02-29')).toBe('2027-02-28');
    expect(comparisonPeriod({ from: '2026-11-24', to: '2026-11-30' }, 'last_year')).toEqual({ from: '2025-11-24', to: '2025-11-30' });
    expect(comparisonPeriod({ from: '2026-11-24', to: '2026-11-30' }, 'previous_period')).toEqual({ from: '2026-11-17', to: '2026-11-23' });
  });
});

describe('changePct', () => {
  it('is null with nothing to compare against', () => {
    expect(changePct(10, 0)).toBeNull();
    expect(changePct(null, 5)).toBeNull();
    expect(changePct(15, 10)).toBe(50);
    expect(changePct(5, 10)).toBe(-50);
  });
});

describe('compareKpis', () => {
  it('lines up ad and store figures with ACoS and TACoS', () => {
    const rows = compareKpis({ spend: 200, sales: 1000, orders: 40, store_sales: 4000 }, { spend: 100, sales: 1000, orders: 40, store_sales: null });
    const by = Object.fromEntries(rows.map((r) => [r.metric, r]));
    expect(by['ad_spend']).toMatchObject({ now: 200, before: 100, change_pct: 100 });
    expect(by['acos_pct']).toMatchObject({ now: 20, before: 10, change_pct: 100 });
    expect(by['tacos_pct']).toMatchObject({ now: 5, before: null, change_pct: null });
  });
});

describe('previousMonthOrPeriod', () => {
  it('compares month-to-date with the same days of the month before', async () => {
    const { previousMonthOrPeriod } = await import('../../utils/period-compare.util.js');
    expect(previousMonthOrPeriod({ from: '2026-12-01', to: '2026-12-05' })).toEqual({ from: '2026-11-01', to: '2026-11-05' });
    expect(previousMonthOrPeriod({ from: '2027-01-01', to: '2027-01-31' })).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(previousMonthOrPeriod({ from: '2026-03-01', to: '2026-03-31' })).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(previousMonthOrPeriod({ from: '2026-11-01', to: '2026-11-30' })).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(previousMonthOrPeriod({ from: '2026-02-01', to: '2026-02-28' })).toEqual({ from: '2026-01-01', to: '2026-01-31' });
    expect(previousMonthOrPeriod({ from: '2026-11-10', to: '2026-11-20' })).toEqual({ from: '2026-10-30', to: '2026-11-09' });
  });
});
