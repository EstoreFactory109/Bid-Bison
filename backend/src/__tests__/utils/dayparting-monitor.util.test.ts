import { describe, expect, it } from 'vitest';
import { dailyHealth, localDate, outcomeByClass } from '../../utils/dayparting-monitor.util.js';
import { buildCampaignProfile, profileEvidence } from '../../utils/dayparting-profile.util.js';

const NOW = Date.UTC(2026, 9, 10, 12); // Sat 10 Oct 2026, 12:00 UTC

describe('dailyHealth', () => {
  it('buckets AMS hours into LOCAL days and compares spend with the daily report', () => {
    // 03:00 UTC on 9 Oct is still 8 Oct in Los Angeles.
    const points = [
      { timeWindowStart: '2026-10-09 03:00:00', clicks: 2, cost: 10, sales: 30, orders: 1 },
      { timeWindowStart: '2026-10-09 18:00:00', clicks: 1, cost: 5, sales: 0, orders: 0 },
    ];
    const report = [{ date: '2026-10-08', clicks: 2, cost: 8, sales: 30 }];
    const rows = dailyHealth(points, report, 'America/Los_Angeles', 5, NOW);

    const oct8 = rows.find((r) => r.date === '2026-10-08')!;
    expect(oct8.ams).toEqual({ clicks: 2, cost: 10, sales: 30 });
    expect(oct8.costDiffPct).toBe(25);
    expect(rows.find((r) => r.date === '2026-10-09')!.report).toBeNull();
    expect(rows).toHaveLength(5);
  });

  it('marks the last days as still settling', () => {
    const rows = dailyHealth([], [], 'UTC', 5, NOW);
    expect(rows.map((r) => r.settling)).toEqual([false, false, true, true, true]);
    expect(rows[4]!.date).toBe(localDate(NOW, 'UTC'));
  });
});

describe('outcomeByClass', () => {
  // Boost Saturday 12:00 UTC, cut Saturday 03:00 UTC, everything else unchanged.
  const grid = Array.from({ length: 7 }, () => Array(24).fill(1));
  grid[6]![12] = 1.3;
  grid[6]![3] = 0.7;
  const applied = Date.UTC(2026, 9, 3, 0); // Sat 3 Oct

  it('splits hours by what the plan did to them, before vs after it went live', () => {
    const points = [
      { timeWindowStart: '2026-09-26 12:00:00', clicks: 10, cost: 5, sales: 20, orders: 1 },  // before, boosted hour
      { timeWindowStart: '2026-09-26 03:00:00', clicks: 4, cost: 4, sales: 0, orders: 0 },    // before, cut hour
      { timeWindowStart: '2026-10-03 12:00:00', clicks: 12, cost: 7, sales: 35, orders: 2 },  // after, boosted hour
      { timeWindowStart: '2026-10-03 05:00:00', clicks: 3, cost: 2, sales: 4, orders: 1 },    // after, unchanged
      { timeWindowStart: '2026-09-01 12:00:00', clicks: 99, cost: 99, sales: 99, orders: 9 }, // outside both windows
    ];
    const o = outcomeByClass(points, grid, 'UTC', applied, NOW);

    expect(o.before.boosted).toMatchObject({ clicks: 10, cost: 5, sales: 20, acos: 25 });
    expect(o.before.cut).toMatchObject({ clicks: 4, cost: 4, sales: 0, acos: null });
    expect(o.after.boosted).toMatchObject({ clicks: 12, cost: 7, sales: 35, acos: 20 });
    expect(o.after.unchanged.clicks).toBe(3);
    expect(o.before.all.clicks).toBe(14);
    expect(o.afterDays).toBe(7.5);
    expect(o.after.boosted.costPerDay).toBeCloseTo(7 / 7.5, 2);
  });
});

describe('profileEvidence', () => {
  it('records the numbers each multiplier was computed from', () => {
    const pts = Array.from({ length: 28 * 24 }, (_, i) => ({
      timeWindowStart: new Date(Date.UTC(2026, 8, 6) + i * 3_600_000).toISOString(),
      clicks: 2, cost: 1, sales: i % 24 === 19 ? 10 : 0, orders: 0,
    }));
    const p = buildCampaignProfile(pts, 'UTC');
    const ev = profileEvidence(p);
    expect(ev.pooled).toBe(false);
    expect(ev.cells[1]![19]).toEqual([8, 4, 40]);   // four Mondays at 19:00
    expect(ev.raw[1]![19]).toBe(Math.round(p.rawGrid[1]![19]! * 100) / 100);
    expect(ev.campaignRoas).toBeCloseTo(p.totals.sales / p.totals.cost, 2);
  });
});
