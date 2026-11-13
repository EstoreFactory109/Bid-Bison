import { describe, expect, it, vi } from 'vitest';


import { computeDaysOfStock, decideGuardAction, demandSample } from '../../utils/inventory-guard.util.js';
import { guardDataNotes, guardRunSummary } from '../../utils/inventory-guard.util.js';

const days = (from: string, n: number) => Array.from({ length: n }, (_, k) => {
  const d = new Date(`${from}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10);
});

describe('demandSample: gaps and pre-launch days are not zero sales', () => {
  it('a report that stopped arriving does not dilute demand (That Mouse, 37 orders a week, 4 units)', () => {
    const window = days('2026-10-11', 14);
    const orderDates = new Set(window.slice(0, 7)); // orders report failing after the first week
    const own = window.slice(0, 7).map((date) => ({ date, units: 5 }));
    const { dailyUnits } = demandSample({ own, ownSource: 'orders report', salesTrafficDates: new Set(), orderDates, start: window[0], end: window[13], launched: null });
    expect(dailyUnits).toHaveLength(7);
    const r = computeDaysOfStock({ stockQty: 4, dailyUnits, windowDays: 14 });
    expect(r.ok && r.daysRemaining).toBeLessThan(1);
  });

  it('a product launched inside the window counts from its first day', () => {
    const window = days('2026-10-11', 14);
    const own = window.slice(7).map((date) => ({ date, units: 2 }));
    const { dailyUnits } = demandSample({ own, ownSource: 'orders report', salesTrafficDates: new Set(), orderDates: new Set(window), start: window[0], end: window[13], launched: window[7] });
    expect(dailyUnits.map((d) => d.date)).toEqual(window.slice(7));
  });

  it('a covered day with no sale still counts as zero', () => {
    const window = days('2026-10-11', 4);
    const { dailyUnits } = demandSample({ own: [{ date: window[0], units: 3 }], ownSource: 'orders report', salesTrafficDates: new Set(), orderDates: new Set(window), start: window[0], end: window[3], launched: null });
    expect(dailyUnits.map((d) => d.units)).toEqual([3, 0, 0, 0]);
  });
});

describe('decideGuardAction: no second day when stock is about to run out', () => {
  it('pauses on the first day when 3 or fewer days of cover are left', () => {
    expect(decideGuardAction({ consecutiveBelowDays: 0, isPaused: false }, { pauseMatched: true, resumeMatched: false }, 2, 1.2).action).toBe('pause');
  });
  it('still waits a second day with more cover (one big order must not switch ads off)', () => {
    expect(decideGuardAction({ consecutiveBelowDays: 0, isPaused: false }, { pauseMatched: true, resumeMatched: false }, 2, 9).action).toBe('hold');
  });
});

describe('stock rule run summary', () => {
  it('says what it did and what it could not judge', () => {
    expect(guardRunSummary({ checked: 40, paused: 3, resumed: 0, pending: 2, skipped: 1 }))
      .toBe('Checked 40 products: 3 paused, 0 re-enabled, 2 below the level (paused if still below tomorrow), 1 could not be judged');
  });
  it('warns when the sales data stopped arriving', () => {
    const n = guardDataNotes({ today: '2026-10-25', windowEnd: '2026-10-24', salesTrafficLatest: '2026-10-09', ordersLatest: '2026-10-24', staleStock: 0, skipped: [{ asin: 'B0X', reason: 'no inventory record' }] });
    expect(n).toMatch(/Sales & Traffic report stops at 2026-10-09/);
    expect(n).toMatch(/Not judged \(1\): B0X: no inventory record/);
    expect(guardDataNotes({ today: '2026-10-25', windowEnd: '2026-10-24', salesTrafficLatest: '2026-10-01', ordersLatest: '2026-10-02', staleStock: 2, skipped: [] }))
      .toMatch(/Sales data is out of date.*2 products with a stock figure/);
  });
  it('lists only a few unjudged products, so the summary stays short', () => {
    const skipped = Array.from({ length: 44 }, (_, k) => ({ asin: `B0${k}`, reason: 'only 0 usable sales days of the last 14 (minimum 3), not enough history to judge days of cover' }));
    const n = guardDataNotes({ today: '2026-10-25', windowEnd: '2026-10-24', salesTrafficLatest: '2026-10-24', ordersLatest: '2026-10-24', staleStock: 0, skipped });
    expect(n).toMatch(/Not judged \(44\): B00: .*; and 39 more \(see each product's row\)/);
    expect(n.length).toBeLessThan(1500);
  });
});
