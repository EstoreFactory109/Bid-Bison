/**
 * Tests for the week metrics behind flow 3 email 03 and the weekly report:
 * what BidBison did (from the rule log), ACoS for a window, whether a week's
 * data has landed, and "saved" — which stays unknown until the business picks
 * how it is measured.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
const snapshot = vi.fn();
const wasted = vi.fn();

vi.mock('../../lib/tenant-db.js', () => ({
  getTenantPool: () => ({ query: (...a: unknown[]) => query(...a) }),
}));
vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: { getCampaignMetricsSnapshot: (...a: unknown[]) => snapshot(...a) },
}));
vi.mock('../../services/lifecycle-audit.service.js', () => ({
  wastedSpend: (...a: unknown[]) => wasted(...a),
}));

const metrics = await import('../../services/lifecycle-metrics.service.js');

const WEEK = { start: '2026-10-05', end: '2026-10-11' };

beforeEach(() => {
  query.mockResolvedValue([[]]);
  snapshot.mockResolvedValue({ sp: [], sb: [], sd: [] });
  wasted.mockResolvedValue(0);
});

describe('dates', () => {
  it('turns Unix seconds into report dates and counts window days inclusively', () => {
    const t = Date.parse('2026-10-05T18:00:00Z') / 1000;
    expect(metrics.isoDate(t)).toBe('2026-10-05');
    expect(metrics.isoDate(t, 6)).toBe('2026-10-11');
    expect(metrics.isoDate(t, -30)).toBe('2026-09-05');
    expect(metrics.windowDays(WEEK)).toBe(7);
  });
});

describe('actionCounts', () => {
  it('reads successful changes in the window for the marketplace', async () => {
    query.mockResolvedValue([[{ raised: '12', lowered: 30, paused: 4, harvested: 6 }]]);
    expect(await metrics.actionCounts('esf_db_x', 'M1', WEEK)).toEqual({ raised: 12, lowered: 30, paused: 4, harvested: 6 });

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(params).toEqual(['M1', '2026-10-05', '2026-10-11']);
    expect(sql).toContain("status = 'success'");
    expect(sql).not.toContain('day_parting');
  });
});

describe('performance', () => {
  it('totals spend and sales across ad types, ACoS as a percent', async () => {
    snapshot.mockResolvedValue({ sp: [{ spend: 300, sales: 1000, clicks: 150 }], sb: [{ spend: 100, sales: 0, clicks: 50 }], sd: [] });
    expect(await metrics.performance('esf_db_x', 'M1', WEEK)).toEqual({ spend: 400, sales: 1000, clicks: 200, acos: 40 });
  });

  it('has no ACoS without sales', async () => {
    snapshot.mockResolvedValue({ sp: [{ spend: 50, sales: 0 }], sb: [], sd: [] });
    expect((await metrics.performance('esf_db_x', 'M1', WEEK)).acos).toBeNull();
  });
});

describe('hasReportDataThrough', () => {
  it('compares the latest report date, whether the driver returns a Date or a string', async () => {
    query.mockResolvedValue([[{ latest: new Date('2026-10-11T00:00:00Z') }]]);
    expect(await metrics.hasReportDataThrough('esf_db_x', 'M1', '2026-10-11')).toBe(true);
    query.mockResolvedValue([[{ latest: '2026-10-10' }]]);
    expect(await metrics.hasReportDataThrough('esf_db_x', 'M1', '2026-10-11')).toBe(false);
    query.mockResolvedValue([[{ latest: null }]]);
    expect(await metrics.hasReportDataThrough('esf_db_x', 'M1', '2026-10-11')).toBe(false);
  });
});

describe('savedSpend', () => {
  const started = Date.parse('2026-10-05T18:00:00Z') / 1000;

  it('uses the baseline formula by default, and is unknown when switched off', async () => {
    wasted.mockResolvedValue(0);
    expect(await metrics.savedSpend('esf_db_x', 'M1', started, WEEK)).toBe(0);
    wasted.mockClear();
    vi.stubEnv('LIFECYCLE_SAVED_FORMULA', 'off');
    expect(await metrics.savedSpend('esf_db_x', 'M1', started, WEEK)).toBeNull();
    expect(wasted).not.toHaveBeenCalled();
  });

  it('baseline: the 30 days before, projected over the window, minus what was wasted in it', async () => {
    vi.stubEnv('LIFECYCLE_SAVED_FORMULA', 'baseline');
    wasted.mockImplementation(async (_db: string, _m: string, w: { start: string }) => (w.start === '2026-09-05' ? 900 : 130));

    // 900 / 30 = 30 a day; × 7 = 210; 210 − 130 = 80
    expect(await metrics.savedSpend('esf_db_x', 'M1', started, WEEK)).toBe(80);
    expect(wasted).toHaveBeenCalledWith('esf_db_x', 'M1', { start: '2026-09-05', end: '2026-10-04' });
  });

  it('never reports a negative saving', async () => {
    vi.stubEnv('LIFECYCLE_SAVED_FORMULA', 'baseline');
    wasted.mockImplementation(async (_db: string, _m: string, w: { start: string }) => (w.start === '2026-09-05' ? 30 : 500));
    expect(await metrics.savedSpend('esf_db_x', 'M1', started, WEEK)).toBe(0);
  });
});
