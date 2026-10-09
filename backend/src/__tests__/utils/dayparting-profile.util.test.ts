import { describe, expect, it } from 'vitest';
import {
  applyPreset, buildCampaignProfile, clampAndRound, fallbackDaypartingPreset, gridToConfiguration,
  isNeutral, limitChurn, localDowHour, POOL_BELOW_CLICKS, type HourlyPoint,
} from '../../utils/dayparting-profile.util.js';
import { validateDaypartingChoices } from '../../utils/dayparting-autopilot-prompt.util.js';
import { daypartingBreaker } from '../../services/dayparting-autopilot.service.js';

/** 28 days × 24 hours of UTC points starting Sunday 2026-09-06, from a per-UTC-hour generator. */
function series(gen: (utcHour: number, dayIndex: number) => Partial<HourlyPoint>): HourlyPoint[] {
  const out: HourlyPoint[] = [];
  const start = Date.UTC(2026, 8, 6);
  for (let d = 0; d < 28; d++) {
    for (let h = 0; h < 24; h++) {
      const t = new Date(start + (d * 24 + h) * 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
      out.push({ timeWindowStart: t, clicks: 0, cost: 0, sales: 0, orders: 0, ...gen(h, d) });
    }
  }
  return out;
}

describe('localDowHour', () => {
  it('converts UTC to the marketplace local weekday and hour', () => {
    // Monday 03:00 UTC is Sunday 23:00 in New York (EDT, UTC-4).
    expect(localDowHour('2026-09-07 03:00:00', 'America/New_York')).toEqual({ dow: 0, hour: 23 });
    expect(localDowHour('2026-09-07 03:00:00', 'UTC')).toEqual({ dow: 1, hour: 3 });
  });
});

describe('buildCampaignProfile', () => {
  it('stays neutral when the campaign has no sales to measure against', () => {
    const p = buildCampaignProfile(series(() => ({ clicks: 5, cost: 2 })), 'UTC');
    expect(p.measurable).toBe(false);
    expect(isNeutral(p.rawGrid)).toBe(true);
  });

  it('raises efficient hours and lowers wasteful ones', () => {
    // Every hour spends the same; only 18:00-21:00 UTC converts.
    const pts = series((h) => ({ clicks: 4, cost: 2, sales: h >= 18 && h < 22 ? 20 : 0, orders: h >= 18 && h < 22 ? 1 : 0 }));
    const p = buildCampaignProfile(pts, 'UTC');
    expect(p.measurable).toBe(true);
    expect(p.pooled).toBe(false);
    expect(p.rawGrid[3]![19]!).toBeGreaterThan(1.5);
    // 16 clicks with no sales, shrunk by 16/(16+20): 1 - 0.444 = 0.556.
    expect(p.rawGrid[3]![4]!).toBeCloseTo(1 - 16 / 36, 5);
  });

  // 3 clicks and one lucky sale is noise. Shrinkage must keep such a cell close to neutral.
  it('shrinks thin cells toward 1.0', () => {
    const pts = series((h, d) => ({
      clicks: 1, cost: 0.5,
      sales: (h === 5 && d === 0) ? 50 : (h % 2 === 0 ? 1 : 0),
    }));
    const p = buildCampaignProfile(pts, 'UTC');
    // Sunday 05:00 had one huge sale on a handful of clicks.
    expect(p.rawGrid[0]![5]!).toBeLessThan(10);
  });

  it('pools weekdays and weekends for sparse campaigns', () => {
    const pts = series((h, d) => (d % 3 === 0 && h === 12 ? { clicks: 2, cost: 1, sales: 4, orders: 1 } : {}));
    const p = buildCampaignProfile(pts, 'UTC');
    expect(p.totals.clicks).toBeLessThan(POOL_BELOW_CLICKS);
    expect(p.pooled).toBe(true);
    // Every weekday row is identical, as is every weekend row.
    expect(p.rawGrid[1]).toEqual(p.rawGrid[2]);
    expect(p.rawGrid[0]).toEqual(p.rawGrid[6]);
  });
});

describe('grid shaping', () => {
  const g = [[0.4, 1, 1.8, ...Array(21).fill(1)], ...Array.from({ length: 6 }, () => Array(24).fill(1))];

  it('presets constrain direction', () => {
    expect(applyPreset(g, 'trim_off_hours')[0]!.slice(0, 3)).toEqual([0.4, 1, 1]);
    expect(applyPreset(g, 'boost_peaks')[0]!.slice(0, 3)).toEqual([1, 1, 1.8]);
    expect(applyPreset(g, 'balanced')[0]!.slice(0, 3)).toEqual([0.4, 1, 1.8]);
    expect(isNeutral(applyPreset(g, 'none'))).toBe(true);
  });

  it('clamps to the seller bounds and rounds to 0.05', () => {
    expect(clampAndRound([[0.4, 1.03, 1.8]], 0.6, 1.4)).toEqual([[0.6, 1.05, 1.4]]);
  });

  it('limits each cell to ±0.2 from the applied grid', () => {
    expect(limitChurn([[0.6, 1.4, 1]], [[1, 1, 1]])).toEqual([[0.8, 1.2, 1]]);
    expect(limitChurn([[0.6]], null)).toEqual([[0.6]]);
  });

  it('serialises to the Day-Parting configuration rows', () => {
    const rows = gridToConfiguration(g);
    expect(rows).toHaveLength(168);
    expect(rows[0]).toEqual({ day_name: 'sunday', time_value: '00:00', cell_value: 0.4 });
    expect(rows[167]).toEqual({ day_name: 'saturday', time_value: '23:00', cell_value: 1 });
  });
});

describe('fallbackDaypartingPreset', () => {
  const profile = (acos: number | null, clicks = 500) => ({
    totals: { clicks, cost: 100, sales: acos ? 10000 / acos : 0, orders: 1, acos },
    cells: [], usedCells: [], pooled: false, rawGrid: [], measurable: acos != null,
  });
  it.each([
    [60, 30, 'trim_off_hours'],
    [15, 30, 'boost_peaks'],
    [30, 30, 'balanced'],
  ] as const)('ACoS %s vs target %s → %s', (acos, target, key) => {
    expect(fallbackDaypartingPreset(profile(acos), target)).toBe(key);
  });
  it('does nothing without data', () => {
    expect(fallbackDaypartingPreset(profile(null), 30)).toBe('none');
    expect(fallbackDaypartingPreset(profile(30, 10), 30)).toBe('none');
  });
});

describe('validateDaypartingChoices', () => {
  const camps = [
    { campaignId: 'A', acos: 60, fallback: 'trim_off_hours' as const },
    { campaignId: 'B', acos: 15, fallback: 'boost_peaks' as const },
  ];

  it('accepts a valid reply', () => {
    const v = validateDaypartingChoices(JSON.stringify({ assignments: [
      { campaign_id: 'A', preset: 'trim_off_hours', reason: 'r' },
      { campaign_id: 'B', preset: 'balanced', reason: 'r' },
    ] }), camps, 30);
    expect(v.usable).toBe(true);
    expect(v.rejections).toEqual([]);
    expect(v.choices.map((c) => c.preset)).toEqual(['trim_off_hours', 'balanced']);
  });

  it('replaces a contradictory boost with the fallback and records why', () => {
    const v = validateDaypartingChoices({ assignments: [
      { campaign_id: 'A', preset: 'boost_peaks', reason: 'r' },
      { campaign_id: 'B', preset: 'made_up', reason: 'r' },
      { campaign_id: 'Z', preset: 'none', reason: 'r' },
    ] }, camps, 30);
    expect(v.choices.map((c) => c.preset)).toEqual(['trim_off_hours', 'boost_peaks']);
    expect(v.rejections.map((r) => r.code).sort()).toEqual(['contradicts_metrics', 'unknown_campaign', 'unknown_preset']);
  });

  it('falls back for every campaign on an unusable reply', () => {
    const v = validateDaypartingChoices('garbage', camps, 30);
    expect(v.usable).toBe(false);
    expect(v.choices.map((c) => c.preset)).toEqual(['trim_off_hours', 'boost_peaks']);
  });
});

describe('daypartingBreaker', () => {
  const now = Date.UTC(2026, 9, 6);
  const day = 86_400_000;
  const pt = (daysAgo: number, cost: number, sales: number): HourlyPoint => ({
    timeWindowStart: new Date(now - daysAgo * day).toISOString(), clicks: 1, cost, sales, orders: 0,
  });

  it('trips when spend jumps and ACoS worsens together', () => {
    expect(daypartingBreaker([pt(10, 100, 400), pt(3, 200, 400)], now).trip).toBe(true);
  });
  it('does not trip on growth that stays efficient', () => {
    expect(daypartingBreaker([pt(10, 100, 400), pt(3, 200, 1000)], now).trip).toBe(false);
  });
  it('does not trip without a prior week', () => {
    expect(daypartingBreaker([pt(3, 200, 100)], now).trip).toBe(false);
  });
});
