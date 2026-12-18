import { describe, it, expect } from 'vitest';
import { pickSharedAdsReports, daysBetween, settledAt } from '../../utils/esf-shared-ads.util.js';

const NOW = 1_800_000_000;
const ev = (day: string, status: string, d: Record<string, unknown>) => ({ event_date: day, event_status: status, event_details: JSON.stringify(d) });
const sp = { campaign_type: 'sponsoredProducts', record_type: 'campaigns' };
const KEY = 'SPONSORED_PRODUCTS/spCampaigns';

describe('pickSharedAdsReports', () => {
  it('lists the newest fresh report per day, empty days and missing days', () => {
    const rows = [
      ev('2026-12-01', 'DONE', { ...sp, report_id: 'old', requested_at: NOW - 7200 }),
      ev('2026-12-01', 'DONE', { ...sp, report_id: 'new', requested_at: NOW - 3600 }),
      ev('2026-12-02', 'NO_DATA', { ...sp, report_id: 'empty', requested_at: NOW - 3600 }),
    ];
    const a = pickSharedAdsReports(rows, KEY, '2026-12-01', '2026-12-03', NOW);
    expect(a.reports.map((r) => r.reportId)).toEqual(['new']);
    expect(a.noData).toEqual(['2026-12-02']);
    expect(a.missing).toEqual(['2026-12-03']);
  });

  it('leaves out stale reports, other report kinds, search terms and unfinished events', () => {
    const rows = [
      ev('2026-12-01', 'DONE', { ...sp, report_id: 'stale', requested_at: NOW - 40 * 3600 }),
      ev('2026-12-02', 'DONE', { campaign_type: 'sponsoredDisplay', record_type: 'campaigns', report_id: 'sd', requested_at: NOW }),
      ev('2026-12-03', 'DONE', { ...sp, is_search_term: 1, report_id: 'st', requested_at: NOW }),
      ev('2026-12-04', 'PENDING', { ...sp, report_id: 'p', requested_at: NOW }),
    ];
    const a = pickSharedAdsReports(rows, KEY, '2026-12-01', '2026-12-04', NOW);
    expect(a.reports).toEqual([]);
    expect(a.missing).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
  });

  it('lists a multi-day report once with its range', () => {
    const d = { ...sp, report_id: 'chunk', requested_at: NOW, range_start: '2026-12-01', range_end: '2026-12-02' };
    const a = pickSharedAdsReports([ev('2026-12-01', 'DONE', d), ev('2026-12-02', 'DONE', d)], KEY, '2026-12-01', '2026-12-02', NOW);
    expect(a.reports).toEqual([{ reportId: 'chunk', startDate: '2026-12-01', endDate: '2026-12-02', requestedAt: NOW, days: ['2026-12-01', '2026-12-02'] }]);
    expect(a.missing).toEqual([]);
  });

  it('names only the days each report was picked for, so overlapping reports never count a day twice', () => {
    const chunk = { ...sp, report_id: 'chunk', requested_at: NOW - 3600, range_start: '2026-12-01', range_end: '2026-12-03' };
    const rows = [
      ev('2026-12-01', 'DONE', chunk), ev('2026-12-02', 'DONE', chunk), ev('2026-12-03', 'DONE', chunk),
      ev('2026-12-03', 'DONE', { ...sp, report_id: 'day3', requested_at: NOW }),
    ];
    const a = pickSharedAdsReports(rows, KEY, '2026-12-01', '2026-12-03', NOW);
    expect(a.reports.map((r) => [r.reportId, r.days])).toEqual([['chunk', ['2026-12-01', '2026-12-02']], ['day3', ['2026-12-03']]]);
  });

  it('does not share a report asked for before its day settled', () => {
    const day = '2026-12-10';
    const early = ev(day, 'DONE', { ...sp, report_id: 'early', requested_at: settledAt(day) - 1 });
    const now = settledAt(day) + 3600;
    expect(pickSharedAdsReports([early], KEY, day, day, now).missing).toEqual([day]);
    const settled = ev(day, 'DONE', { ...sp, report_id: 'ok', requested_at: settledAt(day) });
    expect(pickSharedAdsReports([early, settled], KEY, day, day, now).reports.map((r) => r.reportId)).toEqual(['ok']);
  });

  it('matches keywords, search terms and advertised products by their own record type', () => {
    const rows = [
      ev('2026-12-01', 'DONE', { campaign_type: 'sponsoredProducts', record_type: 'keywords', report_id: 'kw', requested_at: NOW }),
      ev('2026-12-01', 'DONE', { ...sp, is_search_term: 1, report_id: 'st', requested_at: NOW }),
      ev('2026-12-01', 'DONE', { campaign_type: 'sponsoredProducts', record_type: 'product_ads', report_id: 'pa', requested_at: NOW }),
    ];
    const ids = (key: string) => pickSharedAdsReports(rows, key, '2026-12-01', '2026-12-01', NOW).reports.map((r) => r.reportId);
    expect(ids('SPONSORED_PRODUCTS/spKeywords')).toEqual(['kw']);
    expect(ids('SPONSORED_PRODUCTS/spSearchTerm')).toEqual(['st']);
    expect(ids('SPONSORED_PRODUCTS/spAdvertisedProduct')).toEqual(['pa']);
    expect(ids(KEY)).toEqual([]);
  });

  it('refuses an unknown report kind or a bad range', () => {
    expect(pickSharedAdsReports([], 'SPONSORED_DISPLAY/sdAdvertisedProduct', '2026-12-01', '2026-12-01', NOW).reports).toEqual([]);
    expect(daysBetween('2026-12-02', '2026-12-01')).toEqual([]);
    expect(daysBetween('2026-10-01', '2026-12-31')).toEqual([]);
    expect(daysBetween('2026-12-30', '2027-01-02')).toHaveLength(4);
  });
});
