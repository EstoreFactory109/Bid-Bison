/** Heatmap rollup by hour and weekday (utils/sales-heatmap.util.ts rollupHeatmap). */
import { describe, it, expect } from 'vitest';
import { rollupHeatmap, type HeatCell } from '../../utils/sales-heatmap.util.js';

const cell = (sales: number, cost = 0): HeatCell => ({ sales, orders: sales > 0 ? 1 : 0, cost, clicks: cost > 0 ? 2 : 0, ratio: 1, level: 0, quiet: false });

describe('rollupHeatmap', () => {
  it('sums every weekday per hour and every hour per weekday, ACoS only with cost', () => {
    const cells = Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => cell(h === 9 ? 10 : 0, d === 1 && h === 9 ? 2 : 0)));
    const r = rollupHeatmap(cells);
    expect(r.by_hour).toHaveLength(24);
    expect(r.by_hour[9]).toMatchObject({ hour: 9, sales: 70, orders: 7, cost: 2, acos: 2.86 });
    expect(r.by_hour[3]).toMatchObject({ sales: 0, acos: null });
    expect(r.by_weekday[1]).toMatchObject({ day: 'Monday', sales: 10, cost: 2, acos: 20 });
    expect(r.by_weekday[0]).toMatchObject({ day: 'Sunday', acos: null });
  });
});
