/**
 * Units Amazon is receiving may delay a stock rule's pause but never switch ads back on (ad
 * expert review, Nov 2026: resume only on received stock).
 */
import { describe, expect, it } from 'vitest';
import { coverWithReceiving, decideGuardAction, guardSignals } from '../../utils/inventory-guard.util.js';
import { evaluateRule } from '../../utils/rule-engine.util.js';

const pauseBelow7 = [{ attribute: 'days_of_stock', operator: '<', value: 7 }];
const resumeAt10 = [{ attribute: 'days_of_stock', operator: '>=', value: 10 }];
const matches = (c: unknown[], m: Record<string, number>) => evaluateRule({ criteria: c as never }, m).passed;

/** 10 units a day; `stock` fulfillable, `receiving` being received. */
function signals(stock: number, receiving: number, isPaused: boolean, resume: unknown[] = resumeAt10) {
  const metrics = { days_of_stock: stock / 10, stock_qty: stock, avg_daily_units: 10, valid_days: 14 };
  const coverForPause = coverWithReceiving({ stockQty: stock, avgDailyUnits: 10, daysRemaining: stock / 10, receiving });
  return guardSignals({ criteria: pauseBelow7, resumeCriteria: resume, metrics, coverForPause, receiving, isPaused, matches });
}

describe('coverWithReceiving', () => {
  it('adds the units being received', () => {
    expect(coverWithReceiving({ stockQty: 50, avgDailyUnits: 10, daysRemaining: 5, receiving: 40 })).toBe(9);
  });
  it('is the fulfillable cover when nothing is being received', () => {
    expect(coverWithReceiving({ stockQty: 50, avgDailyUnits: 10, daysRemaining: 5, receiving: 0 })).toBe(5);
  });
  it('is unlimited for a product that sells nothing', () => {
    expect(coverWithReceiving({ stockQty: 0, avgDailyUnits: 0, daysRemaining: 0, receiving: 5 })).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('guardSignals', () => {
  it('a shipment being received holds off a pause', () => {
    expect(signals(50, 0, false).pauseMatched).toBe(true);
    expect(signals(50, 40, false).pauseMatched).toBe(false);
  });

  it('a shipment being received never resumes a paused product', () => {
    // 5 days fulfillable + 10 days being received: still paused, the resume level reads 5.
    const s = signals(50, 100, true);
    expect(s.resumeMatched).toBe(false);
    expect(decideGuardAction({ consecutiveBelowDays: 2, isPaused: true }, s).action).toBe('hold');
  });

  it('nor with no resume level set (resume = no longer below the pause level, on fulfillable stock)', () => {
    const s = signals(50, 100, true, []);
    expect(s.resumeMatched).toBe(false);
    expect(decideGuardAction({ consecutiveBelowDays: 2, isPaused: true }, s).action).toBe('hold');
  });

  it('nor with a resume level under the pause level', () => {
    const s = guardSignals({
      criteria: [{ attribute: 'days_of_stock', operator: '<', value: 14 }], resumeCriteria: resumeAt10,
      metrics: { days_of_stock: 12, stock_qty: 120 }, coverForPause: 30, receiving: 180, isPaused: true, matches,
    });
    expect(decideGuardAction({ consecutiveBelowDays: 2, isPaused: true }, s).action).toBe('hold');
  });

  it('received stock resumes as before', () => {
    const s = signals(120, 0, true);
    expect(decideGuardAction({ consecutiveBelowDays: 2, isPaused: true }, s).action).toBe('resume');
  });
});
