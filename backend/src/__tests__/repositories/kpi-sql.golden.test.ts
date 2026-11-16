/**
 * Golden SQL for every query whose ACoS / RoAS / CPC / CTR / CVR / CPM / SPM / SPC / CPO
 * expressions come from utils/kpi-sql.util.ts.
 *
 * The snapshot was recorded BEFORE those expressions moved into the shared builder, so it
 * pins the exact text (and bind parameters) each query sent at that point: a builder change
 * that alters any column's rounding, scale or NULL handling fails here.
 *
 * Whitespace is normalised (runs collapsed; spaces next to ( ) , * / dropped), because the
 * hand-written sites mixed `a / NULLIF(b, 0)` with `a/NULLIF(b,0)`; neither changes what
 * MySQL computes. Everything else, letter case included, must match exactly.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../repositories/sd-bid-control.repository.js', () => ({
  sdBidControlRepository: { annotate: vi.fn(async (_db: string, rows: unknown[]) => rows) },
}));

import { getTenantPool } from '../../lib/tenant-db.js';
import { sdBidControlRepository } from '../../repositories/sd-bid-control.repository.js';
import { advertisingRepository as repo } from '../../repositories/advertising.repository.js';
import { targetingReportRepository } from '../../repositories/targeting-report.repository.js';
import { havingExpression } from '../../utils/advertising-filter.util.js';
import { runWithAttributionWindow, type AttributionWindow } from '../../utils/attribution-window.util.js';

const DB = 'esf_db_abcdef0123_ann';
const MKT = 'ATVPDKIKX0DER';
const FROM = '2026-10-01';
const TO = '2026-10-31';

const query = vi.fn();

/** Collapse whitespace, and drop it next to SQL punctuation where it carries no meaning. */
function normSql(sql: unknown): string {
  return String(sql).replace(/\s+/g, ' ').replace(/ ?([(),*/]) ?/g, '$1').trim();
}

beforeEach(() => {
  query.mockResolvedValue([[{ total: 0 }], null]);
  vi.mocked(getTenantPool).mockReturnValue({ query, execute: query } as never);
  vi.mocked(sdBidControlRepository.annotate).mockImplementation(async (_db, rows) => rows as never);
});

/** Every query the call sent, normalised, in order. */
async function captured(run: () => Promise<unknown>): Promise<Array<{ sql: string; params: unknown }>> {
  query.mockClear();
  await run();
  return query.mock.calls.map(([sql, params]) => ({ sql: normSql(sql), params }));
}

const EVERY_METRIC_FILTER = [
  'ACoS', 'total_acos', 'RoAS', 'RoAS_per', 'CPC', 'CPM', 'CTR', 'SPC', 'SPM', 'CVR', 'clicks', 'sales',
].map((attribute) => ({ attribute, operator: '>', value: 1 }));

const CASES: Record<string, () => Promise<unknown>> = {
  listAdGroups: () => repo.listAdGroups(DB, {
    start_date: FROM, end_date: TO, marketplace_id: MKT, profile_id: 'p1',
    metric_filter: EVERY_METRIC_FILTER,
  } as never),
  getRawMetrics: () => repo.getRawMetrics(DB, MKT, FROM, TO, 'p1'),
  getMatchTypeMetrics: () => repo.getMatchTypeMetrics(DB, MKT, FROM, TO, ['EXACT'], 'p1'),
  getTopSearchTerms: () => repo.getTopSearchTerms(DB, MKT, FROM, TO, 10, 'p1'),
  getActiveKeywords: () => repo.getActiveKeywords(DB, MKT, FROM, TO, 'p1'),
  getCampaignAnalyticsRows: () => repo.getCampaignAnalyticsRows(DB, MKT, FROM, TO, 'p1'),
  getCampaignListMetrics: () => repo.getCampaignListMetrics(DB, ['c1', 'c2'], FROM, TO, MKT, 'p1'),
  getCampaignMetricsSnapshot: () => repo.getCampaignMetricsSnapshot(DB, MKT, FROM, TO, 'c1'),
  listKeywords: () => repo.listKeywords(DB, { marketplace_id: MKT, start_date: FROM, end_date: TO }, 10, 0),
  listSearchTerms: () => repo.listSearchTerms(DB, {
    marketplace_id: MKT, start_date: FROM, end_date: TO, metric_filter: EVERY_METRIC_FILTER as never,
  }, 10, 0, { includeSb: true, hideExisting: true }),
  listProductTargeting: () => repo.listProductTargeting(DB, { marketplace_id: MKT, start_date: FROM, end_date: TO }, 10, 0),
  listProductList: () => repo.listProductList(DB, { marketplace_id: MKT, start_date: FROM, end_date: TO }, 10, 0),
  listProductAds: () => repo.listProductAds(DB, {
    marketplace_id: MKT, start_date: FROM, end_date: TO, metric_filter: EVERY_METRIC_FILTER,
  }, 10, 0),
  listPortfolioCampaigns: () => repo.listPortfolioCampaigns(DB, { marketplace_id: MKT, start_date: FROM, end_date: TO }),
  getKpiHistory: () => repo.getKpiHistory(DB, MKT, 30, 'c1'),
  getTopCampaignsBySpend: () => repo.getTopCampaignsBySpend(DB, MKT, FROM, TO, 5),
  listAllTargetingKeywords: () => repo.listAllTargetingKeywords(DB, { marketplace_id: MKT, start_date: FROM, end_date: TO }, 10, 0),
  listAllSearchTerms: () => repo.listAllSearchTerms(DB, { marketplace_id: MKT, start_date: FROM, end_date: TO }, 10, 0),
  listProductSearchTermsFromAllSearchTerms: () =>
    repo.listProductSearchTermsFromAllSearchTerms(DB, { marketplace_id: MKT, start_date: FROM, end_date: TO }, 10, 0),
  listProductAudienceTargets: () => targetingReportRepository.listProductAudienceTargets(DB, {
    marketplace_id: MKT, start_date: FROM, end_date: TO,
  }, 10, 0),
};

// Every column the placement page can sort by, since each one is its own ORDER BY expression.
for (const order of ['spend', 'impressions', 'clicks', 'sales14d', 'ACoS', 'RoAS', 'CPC', 'CTR', 'placement_classification', 'campaign_name']) {
  CASES[`listPlacementReport:${order}`] = () => repo.listPlacementReport(DB, {
    marketplace_id: MKT, start_date: FROM, end_date: TO, order_column: order,
  }, 10, 0);
}

describe.each(['7d', '14d'] as AttributionWindow[])('KPI SQL golden (%s attribution)', (window) => {
  it.each(Object.keys(CASES))('%s', async (name) => {
    const calls = await runWithAttributionWindow(window, () => captured(CASES[name]!));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls).toMatchSnapshot();
  });

  it('metric-filter HAVING expressions', () => {
    const keys = [
      'impressions', 'clicks', 'spend', 'spends', 'sales7d', 'sales', 'orders', 'unit_ordered', 'total_acos',
      'sales14d', 'ACoS', 'RoAS', 'RoAS_per', 'CPC', 'CPM', 'SPM', 'CTR', 'SPC', 'CVR',
    ];
    const out = Object.fromEntries(keys.map((k) => [k, {
      sp: havingExpression(k, 'sp', window),
      sb_sd: havingExpression(k, 'sb_sd', window),
    }]));
    expect(out).toMatchSnapshot();
  });
});
