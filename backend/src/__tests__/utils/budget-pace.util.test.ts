/** Today's budget pace of one campaign (utils/budget-pace.util.ts). */
import { describe, it, expect } from 'vitest';
import { budgetPace } from '../../utils/budget-pace.util.js';

const H = 3_600_000;
const start = Date.parse('2026-11-30T08:00:00Z');
const end = start + 24 * H;

describe('budgetPace', () => {
  it('is out at 100% or more', () => {
    expect(budgetPace(50, 100, start + 10 * H, start, end)).toMatchObject({ level: 'out', spent: 50, runs_out_at: null });
  });

  it('says when it runs out at today\'s pace', () => {
    // 50% gone after 6 hours: 100% at 12 hours.
    const p = budgetPace(20, 50, start + 6 * H, start, end);
    expect(p.level).toBe('will_run_out');
    expect(p.projected_pct).toBe(200);
    expect(p.runs_out_at).toBe(new Date(start + 12 * H).toISOString());
    expect(p.spent).toBe(10);
  });

  it('is near from 80% when the pace does not reach 100% before the day ends', () => {
    // 85% after 23 of 24 hours ends the day near 89%.
    expect(budgetPace(10, 85, start + 23 * H, start, end)).toMatchObject({ level: 'near', runs_out_at: null });
    // 85% after 20 hours runs out before midnight.
    expect(budgetPace(10, 85, start + 20 * H, start, end).level).toBe('will_run_out');
  });

  it('projects nothing in the first minutes of the day', () => {
    const p = budgetPace(10, 10, start + 0.5 * H, start, end);
    expect(p).toMatchObject({ projected_pct: null, runs_out_at: null, level: 'ok' });
  });

  it('is idle with nothing spent and ok on a slow pace', () => {
    expect(budgetPace(10, 0, start + 12 * H, start, end).level).toBe('idle');
    expect(budgetPace(10, 30, start + 12 * H, start, end)).toMatchObject({ level: 'ok', projected_pct: 60, day_gone_pct: 50 });
  });

  it('is near at 80%+ late in the day on a pace that ends under 100%', () => {
    expect(budgetPace(10, 96, end - 1, start, end).level).toBe('near');
  });
});
