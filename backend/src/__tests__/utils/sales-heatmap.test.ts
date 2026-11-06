import { describe, it, expect } from 'vitest';
import { buildHeatmap, levelOf, orderHourIso, MIN_ORDERS, type HeatPoint } from '../../utils/sales-heatmap.util.js';

/** Every hour of four weeks, `base` sales an hour, `boost` extra at the given UTC hour. */
function weeks(base: number, boostHourUtc: number | null, boost = 0): HeatPoint[] {
  const out: HeatPoint[] = [];
  const start = Date.parse('2026-10-05T00:00:00Z'); // a Monday
  for (let i = 0; i < 28 * 24; i++) {
    const d = new Date(start + i * 3_600_000);
    const extra = boostHourUtc != null && d.getUTCHours() === boostHourUtc ? boost : 0;
    out.push({ at: d.toISOString(), sales: base + extra, orders: 1 });
  }
  return out;
}

describe('sales heatmap', () => {
  it('reads order report hours with their offset', () => {
    expect(orderHourIso('2026-10-06T18', '+00:00')).toBe('2026-10-06T18:00:00+00:00');
    expect(orderHourIso('2026-10-06 18', '-07:00')).toBe('2026-10-06T18:00:00-07:00');
    expect(orderHourIso('2026-10-06T18', '4:14Z')).toBe('2026-10-06T18:00:00Z');
    expect(orderHourIso('garbage', '+00:00')).toBeNull();
  });

  it('highlights nothing when sales are even round the clock', () => {
    const m = buildHeatmap(weeks(10, null), 'UTC');
    expect(m.enough).toBe(true);
    expect(m.cells.flat().every((c) => c.level === 0 && !c.quiet)).toBe(true);
    expect(m.peaks).toEqual([]);
  });

  it('marks a busy hour as a peak, in local time', () => {
    // 17:00 UTC is 10:00 in Los Angeles in October (PDT, UTC-7).
    const m = buildHeatmap(weeks(10, 17, 40), 'America/Los_Angeles');
    const mon10 = m.cells[1]![10]!;
    expect(mon10.level).toBe(3);
    expect(m.cells[1]![17]!.level).toBe(0);
    expect(m.peaks[0]).toMatchObject({ hour: 10 });
    expect(m.peaks.length).toBeLessThanOrEqual(5);
  });

  it('stays silent with too few orders', () => {
    const pts: HeatPoint[] = Array.from({ length: MIN_ORDERS - 1 }, (_, i) => ({ at: `2026-10-0${(i % 7) + 1}T10:00:00Z`, sales: 50, orders: 1 }));
    const m = buildHeatmap(pts, 'UTC');
    expect(m.enough).toBe(false);
    expect(m.cells.flat().every((c) => c.level === 0)).toBe(true);
  });

  it('falls back to order counts when no order has a price yet', () => {
    const pts = weeks(0, 12).map((p) => ({ ...p, orders: new Date(p.at).getUTCHours() === 12 ? 5 : 1 }));
    const m = buildHeatmap(pts, 'UTC');
    expect(m.total_sales).toBe(0);
    expect(m.cells[1]![12]!.level).toBe(3);
  });

  it('levels follow the thresholds', () => {
    expect(levelOf(1)).toBe(0);
    expect(levelOf(1.2)).toBe(1);
    expect(levelOf(1.5)).toBe(2);
    expect(levelOf(2)).toBe(3);
  });
});
