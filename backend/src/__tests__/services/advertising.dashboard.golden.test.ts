/**
 * Golden: every query each Dashboard endpoint sends (SQL + bind parameters, in order) and
 * the response it builds from the rows, for both attribution windows and the filters the
 * page sends. Recorded before the dashboard's queries were shared and cached, so a change
 * to what reaches MySQL, or to what the page gets back, shows up here.
 *
 * Every case runs 11 minutes after the previous one, past the dashboard cache, so each
 * call reaches the database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../repositories/tenant-lookup.repository.js', () => ({
  requireTenantDbName: vi.fn(async () => 'esf_db_abcdef0123_ann'),
}));

type Row = Record<string, unknown>;

/** Rows shaped like what each table returns, so the response builders have data to work on. */
function rowsFor(sql: string): Row[] {
  const day = (d: string, n: number): Row => ({
    report_date: d, impressions: 100 * n, clicks: 10 * n, unit_ordered: n, sales: `${(12.5 * n).toFixed(2)}`,
    spend: `${(4.25 * n).toFixed(2)}`, CPC: '0.43', SPC: '1.25', CTR: '10.00', CVR: '10.00', ROAS: '2.94',
    ACoS: '34.00', ACoS_percentage: '34.00', CPO: '4.25', ad_sales_percentage: '0.13',
  });
  if (/GROUP BY ad_type/i.test(sql)) {
    return [{ ad_type: 'SPONSORED_PRODUCTS', cnt: 3 }, { ad_type: 'SPONSORED_BRANDS', cnt: 3 }, { ad_type: 'SPONSORED_DISPLAY', cnt: 3 }];
  }
  if (/COUNT\(DISTINCT campaign_/i.test(sql)) return [{ cnt: 3 }];
  if (/ad_keyword_status,\s*COUNT/i.test(sql)) {
    return [
      { match_type: 'EXACT', ad_keyword_status: 'ENABLED', targeting_count: 5 },
      { match_type: 'BROAD', ad_keyword_status: 'PAUSED', targeting_count: 2 },
      { match_type: 'TARGETING_EXPRESSION', ad_keyword_status: 'ENABLED', targeting_count: 4 },
      { match_type: 'TARGETING_EXPRESSION_PREDEFINED', ad_keyword_status: 'ARCHIVED', targeting_count: 1 },
    ];
  }
  if (/FROM order_report_data/i.test(sql)) {
    return /GROUP BY report_date/i.test(sql)
      ? [{ report_date: '2026-10-01', sales: '80.00' }, { report_date: '2026-10-02', sales: '95.10' }]
      : [{ sales: '175.10' }];
  }
  if (/^\s*SELECT match_type|SELECT 'S[BD]' AS match_type/i.test(sql)) {
    return [{ match_type: 'EXACT', spend: '4.25', sales: '12.50', ACoS_percentage: '34.00', ROAS: '2.94' }];
  }
  if (/SELECT search_term|SELECT keyword_id/i.test(sql)) return [{ keyword: 'mouse', search_term: 'mouse', sales: '12.50' }];
  if (/report_date/i.test(sql)) return [day('2026-10-01', 1), day('2026-10-02', 2)];
  return [];
}

const query = vi.fn(async (sql: string, _params?: unknown) => [rowsFor(sql), null]);
vi.mock('../../lib/tenant-db.js', () => ({
  getTenantPool: () => ({ query, execute: query }),
}));

const { advertisingService: svc } = await import('../../services/advertising.service.js');
const { runWithAttributionWindow } = await import('../../utils/attribution-window.util.js');

const BASE = {
  marketplace_id: 'ATVPDKIKX0DER',
  start_date: '2026-10-01', end_date: '2026-10-30',
  prev_start_date: '2026-09-01', prev_end_date: '2026-09-30',
};
const VARIANTS: Record<string, Row> = {
  all: {},
  profile: { profile_id: 'p1' },
  sp_only: { advertising_type: 'SP' },
  sb_sd: { advertising_type: 'SB,SD' },
  match_types: { match_type: 'EXACT,BROAD' },
};
const ENDPOINTS: Record<string, (q: never) => Promise<unknown>> = {
  cards: (q) => svc.getDashboardCards('192', q),
  'performance-metrics': (q) => svc.getPerformanceMetrics('192', q),
  'daily-trend': (q) => svc.getDailyTrend('192', q),
  'active-campaigns': (q) => svc.getActiveCampaigns('192', q),
  targeting: (q) => svc.getTargetingData('192', q),
  'top-search-term': (q) => svc.getTopSearchTerms('192', q, 10),
  'active-keywords': (q) => svc.getActiveKeywords('192', q),
};

function normSql(sql: unknown): string {
  return String(sql).replace(/\s+/g, ' ').replace(/ ?([(),*/]) ?/g, '$1').trim();
}

let now = Date.parse('2026-11-01T00:00:00Z');
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterAll(() => { vi.useRealTimers(); });

describe.each(['7d', '14d'] as const)('dashboard golden (%s attribution)', (window) => {
  for (const [variant, extra] of Object.entries(VARIANTS)) {
    it.each(Object.keys(ENDPOINTS))(`%s / ${variant}`, async (name) => {
      now += 11 * 60_000;
      vi.setSystemTime(now);
      query.mockClear();
      const response = await runWithAttributionWindow(window, () => ENDPOINTS[name]!({ ...BASE, ...extra } as never));
      // Sorted: queries of one endpoint may run in parallel, so their order is not part of the contract.
      const queries = query.mock.calls
        .map(([sql, params]) => JSON.stringify({ sql: normSql(sql), params }))
        .sort();
      expect({ queries: queries.map((q) => JSON.parse(q)), response }).toMatchSnapshot();
    });
  }
});
