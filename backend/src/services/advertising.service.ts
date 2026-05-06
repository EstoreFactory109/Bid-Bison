import { userRepository } from '../repositories/user.repository.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { buildPagination, buildPaginationMeta, paginateInMemory } from '../utils/pagination.util.js';
import { normalizeDateRange } from '../utils/date-range.util.js';
import { applyMetricFiltersInMemory, parseMetricFilters } from '../utils/advertising-filter.util.js';
import {
  calcAcos, calcRoas, calcRoasPer, calcCpc, calcCtr,
  calcCpm, calcSpm, calcSpc, calcCvr, sumColumn,
} from '../utils/metrics.util.js';
import type {
  CampaignListQuery, AllCampaignsQuery, PortfolioListQuery,
  AdGroupListQuery, AmazonPortfolio,
} from '../types/advertising.types.js';

async function requireDb(userId: string): Promise<{ dbName: string }> {
  const user = await userRepository.findById(userId);
  if (!user?.db_name) throw new Error('User database not configured. Please re-login.');
  return { dbName: user.db_name };
}

function buildAdGroupSummary(rows: Record<string, unknown>[]) {
  const impressions = sumColumn(rows, 'impressions');
  const clicks = sumColumn(rows, 'clicks');
  const spend = sumColumn(rows, 'spend');
  const sales14d = sumColumn(rows, 'sales14d');
  const purchases = sumColumn(rows, 'purchases14d');
  return {
    impressions,
    clicks,
    spend,
    sales14d,
    purchases,
    ACoS: calcAcos(spend, sales14d),
    RoAS: calcRoas(sales14d, spend),
    RoAS_per: calcRoasPer(sales14d, spend),
    CPC: calcCpc(spend, clicks),
    CTR: calcCtr(clicks, impressions),
    CPM: calcCpm(spend, impressions),
    SPM: calcSpm(sales14d, impressions),
    SPC: calcSpc(sales14d, clicks),
    CVR: calcCvr(purchases, clicks),
  };
}

export const advertisingService = {

  async getCampaigns(userId: string, q: CampaignListQuery) {
    const { dbName } = await requireDb(userId);
    const { limit, offset, page } = buildPagination(q.page, q.pageSize ?? 20);
    if (!q.ad_type) q.ad_type = 'SPONSORED_PRODUCTS';

    const { rows, total } = await advertisingRepository.listCampaigns(dbName, q, limit, offset);
    return {
      records: rows,
      pagination: buildPaginationMeta(page, limit, total),
    };
  },

  async getAllCampaigns(userId: string, q: AllCampaignsQuery) {
    const { dbName } = await requireDb(userId);
    if (!q.state) q.state = 'ENABLED';
    const rows = await advertisingRepository.listAllCampaigns(dbName, q);
    return rows;
  },

  async getPortfolios(userId: string, body: PortfolioListQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(body.start_date, body.end_date);
    const perPage = body['per-page'] ?? body.pageSize ?? 20;
    const { limit, offset, page } = buildPagination(body.page, perPage);
    const metricFilters = parseMetricFilters(body.metric_filter);
    const orderKey = body.order_column;
    const orderDir = body.order_value === 'SORT_ASC' ? 1 : -1;

    // Fetch fresh portfolios from Amazon API
    const client = new AmazonAdvertisingClient(dbName, body.marketplace_id);
    const apiResp = await client.post<{ portfolios?: AmazonPortfolio[] }>(
      '/sp/portfolios/list',
      {},
      'application/vnd.spPortfolio.v3+json',
    );
    const amazonPortfolios: AmazonPortfolio[] = apiResp?.portfolios ?? [];

    // Fetch campaign-level metrics grouped by portfolio_id
    const { campaigns, sp, sb, sd } = await advertisingRepository.getPortfolioCampaignMetrics(
      dbName, body.marketplace_id, start_date, end_date,
    );

    // Build campaign_id → metrics lookup (SP + SB + SD, each campaign belongs to one type)
    const metricsMap = new Map<string, Record<string, number>>();
    for (const r of [...sp, ...sb, ...sd] as Record<string, unknown>[]) {
      metricsMap.set(String(r['campaign_id']), r as Record<string, number>);
    }

    // Aggregate metrics by portfolio_id
    const portfolioAgg = new Map<string, {
      impressions: number; clicks: number; spend: number; sales14d: number;
    }>();
    for (const c of campaigns as Record<string, unknown>[]) {
      const pid = String(c['portfolio_id']);
      const m = metricsMap.get(String(c['campaign_id'])) ?? {};
      const agg = portfolioAgg.get(pid) ?? { impressions: 0, clicks: 0, spend: 0, sales14d: 0 };
      agg.impressions += Number(m['impressions'] ?? 0);
      agg.clicks      += Number(m['clicks'] ?? 0);
      agg.spend       += Number(m['spend'] ?? 0);
      agg.sales14d    += Number(m['sales14d'] ?? 0);
      portfolioAgg.set(pid, agg);
    }

    // Merge Amazon portfolio list with DB metrics
    type PortfolioRow = AmazonPortfolio & Record<string, unknown>;
    let data: PortfolioRow[] = amazonPortfolios.map(item => {
      const pid = String(item.portfolioId);
      const agg = portfolioAgg.get(pid) ?? { impressions: 0, clicks: 0, spend: 0, sales14d: 0 };
      return {
        ...item,
        budget_amount:     item.budget?.amount ?? 0,
        budget_start_date: item.budget?.startDate ?? null,
        budget_end_date:   item.budget?.endDate ?? null,
        impressions: agg.impressions,
        clicks:      agg.clicks,
        spend:       agg.spend,
        sales14d:    agg.sales14d,
        ACoS:    calcAcos(agg.spend, agg.sales14d),
        RoAS:    calcRoas(agg.sales14d, agg.spend),
        RoAS_per: calcRoasPer(agg.sales14d, agg.spend),
        CPC:     calcCpc(agg.spend, agg.clicks),
        CTR:     calcCtr(agg.clicks, agg.impressions),
        CPM:     calcCpm(agg.spend, agg.impressions),
        SPM:     calcSpm(agg.sales14d, agg.impressions),
        SPC:     calcSpc(agg.sales14d, agg.clicks),
      };
    });

    // Search filter
    if (body.search) {
      const q = body.search.toLowerCase();
      data = data.filter(p => (String(p['name'] ?? '')).toLowerCase().includes(q));
    }

    // Metric filter (in-memory — portfolio list is small enough)
    data = applyMetricFiltersInMemory(data, metricFilters) as PortfolioRow[];

    // Sort
    if (orderKey) {
      data.sort((a, b) => (Number(a[orderKey] ?? 0) - Number(b[orderKey] ?? 0)) * orderDir);
    }

    // Totals
    const impressions = sumColumn(data, 'impressions');
    const clicks      = sumColumn(data, 'clicks');
    const spend       = sumColumn(data, 'spend');
    const sales       = sumColumn(data, 'sales14d');
    const sum_of_column_data = {
      budget_amount: sumColumn(data, 'budget_amount'),
      impressions,
      clicks,
      spend,
      sales,
      ACoS:    calcAcos(spend, sales),
      RoAS:    calcRoas(sales, spend),
      RoAS_per: calcRoasPer(sales, spend),
      CPC:     calcCpc(spend, clicks),
      CTR:     calcCtr(clicks, impressions),
      CPM:     calcCpm(spend, impressions),
      SPM:     calcSpm(sales, impressions),
      SPC:     calcSpc(sales, clicks),
    };

    const total = data.length;
    const records = paginateInMemory(data, page, limit);
    return {
      records,
      pagination: buildPaginationMeta(page, limit, total),
      sum_of_column_data,
    };
  },

  async getAllPortfolios(userId: string, marketplaceId: string) {
    const { dbName } = await requireDb(userId);
    const client = new AmazonAdvertisingClient(dbName, marketplaceId);
    const data = await client.get<AmazonPortfolio[]>('/sp/portfolios');
    return data ?? [];
  },

  async getAdGroups(userId: string, q: AdGroupListQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    q.start_date = start_date;
    q.end_date   = end_date;

    const { sp, sb, sd } = await advertisingRepository.listAdGroups(dbName, q);
    let allRows = [...sp, ...sb, ...sd] as Record<string, unknown>[];

    // Optional ad_type filter
    if (q.ad_type) {
      allRows = allRows.filter(r => r['campaign_type'] === q.ad_type);
    }

    // Sort
    if (q.order_key) {
      const dir = q.order_value === 'SORT_ASC' ? 1 : -1;
      const key = q.order_key;
      allRows.sort((a, b) => (Number(a[key] ?? 0) - Number(b[key] ?? 0)) * dir);
    }

    const sum_of_column_data = buildAdGroupSummary(allRows);

    // Ad group list is paginated client-side via ArrayDataProvider in PHP — keep same pattern
    const { limit, offset, page } = buildPagination(1, 200);
    const records = paginateInMemory(allRows, page, limit);

    return {
      records,
      pagination: buildPaginationMeta(page, limit, allRows.length),
      sum_of_column_data,
    };
  },

  getDashboardFilters() {
    return {
      match_type_data: {
        EXACT: 'Exact',
        PHRASE: 'Phrase',
        BROAD: 'Broad',
        TARGETING_EXPRESSION_PREDEFINED: 'Auto',
        TARGETING_EXPRESSION: 'PAT',
      },
      advertising_type_data: {
        SP: 'Sponsored Products',
        SB: 'Sponsored Brands',
        SD: 'Sponsored Display',
        ST: 'Sponsored Television',
      },
      metrics_data: {
        acos:         'ACoS',
        roas:         'RoAS',
        spend:        'Spend',
        sales:        'Total Sales',
        cpc:          'CPC',
        cvr:          'CVR',
        unit_ordered: 'Orders',
        clicks:       'Clicks',
        ctr:          'CTR',
        spc:          'SPC',
      },
    };
  },

  async getDashboardProfileData(userId: string) {
    const { dbName } = await requireDb(userId);
    const rows = await advertisingRepository.listAdCredentials(dbName);
    const result: Record<string, { seller_name: string | null; profile_id: string | null; marketplace: string; marketplace_id: string }[]> = {};
    for (const row of rows as Record<string, unknown>[]) {
      const details = row['credential_details']
        ? (JSON.parse(row['credential_details'] as string) as Record<string, unknown>)
        : {};
      const marketplace = String(row['marketplace'] ?? '');
      if (!result[marketplace]) result[marketplace] = [];
      result[marketplace].push({
        seller_name:   (details['seller_name'] as string) ?? null,
        profile_id:    (details['profile_id'] as string) ?? null,
        marketplace,
        marketplace_id: String(row['marketplace_id'] ?? ''),
      });
    }
    return result;
  },
};
