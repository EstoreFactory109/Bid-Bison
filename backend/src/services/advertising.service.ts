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
import { buildMatchTypeBlock, mergeGraphDataByDate } from '../utils/analytics-grouping.util.js';
import { buildPerformanceMetrics, kpiDelta } from '../utils/dashboard-metrics.util.js';
import { computeChangePercentage } from '../utils/time-series.util.js';
import { rowsToCsv } from '../utils/export.util.js';
import type {
  CampaignListQuery, AllCampaignsQuery, PortfolioListQuery,
  AdGroupListQuery, AmazonPortfolio,
  DashboardQuery, DashboardCardData, PerformanceMetricsData, DailyTrendPoint,
  ActiveCampaignType, TargetingDataItem,
  CampaignsAnalyticsQuery, CampaignsListQuery,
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

  // ── Wave 4: Dashboard & Analytics ─────────────────────────────────────────

  async getDashboardCards(userId: string, q: DashboardQuery): Promise<DashboardCardData> {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { start_date: prevStart, end_date: prevEnd } = normalizeDateRange(q.prev_start_date, q.prev_end_date);
    const mid = q.marketplace_id ?? '';
    const matchTypes = q.match_type ? q.match_type.split(',').map(s => s.trim()).filter(Boolean) : undefined;

    const [cur, prev] = await Promise.all([
      advertisingRepository.getMatchTypeMetrics(dbName, mid, start_date, end_date, matchTypes),
      advertisingRepository.getMatchTypeMetrics(dbName, mid, prevStart, prevEnd, matchTypes),
    ]);

    const curMatchRows = [
      ...cur.spByMatchType as Record<string, unknown>[],
      ...cur.sbByMatchType as Record<string, unknown>[],
      ...cur.stByMatchType as Record<string, unknown>[],
    ];
    const prevMatchRows = [
      ...prev.spByMatchType as Record<string, unknown>[],
      ...prev.sbByMatchType as Record<string, unknown>[],
      ...prev.stByMatchType as Record<string, unknown>[],
    ];
    const curGraphRows = [
      ...cur.spGraph as Record<string, unknown>[],
      ...cur.sbGraph as Record<string, unknown>[],
      ...cur.sdGraph as Record<string, unknown>[],
      ...cur.stGraph as Record<string, unknown>[],
    ];
    const prevGraphRows = [
      ...prev.spGraph as Record<string, unknown>[],
      ...prev.sbGraph as Record<string, unknown>[],
      ...prev.sdGraph as Record<string, unknown>[],
      ...prev.stGraph as Record<string, unknown>[],
    ];

    return {
      all_ads_performance_data:           buildMatchTypeBlock(curMatchRows),
      all_ads_performance_graph_data:     mergeGraphDataByDate(curGraphRows) as never,
      all_prev_ads_performance_data:      buildMatchTypeBlock(prevMatchRows),
      all_prev_ads_performance_graph_data: mergeGraphDataByDate(prevGraphRows) as never,
    };
  },

  async getPerformanceMetrics(userId: string, q: DashboardQuery): Promise<PerformanceMetricsData> {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { start_date: prevStart, end_date: prevEnd } = normalizeDateRange(q.prev_start_date, q.prev_end_date);
    const mid = q.marketplace_id ?? '';

    const [curMetrics, prevMetrics, curOrders, prevOrders] = await Promise.all([
      advertisingRepository.getRawMetrics(dbName, mid, start_date, end_date),
      advertisingRepository.getRawMetrics(dbName, mid, prevStart, prevEnd),
      advertisingRepository.getOrderSales(dbName, mid, start_date, end_date, false),
      advertisingRepository.getOrderSales(dbName, mid, prevStart, prevEnd, false),
    ]);

    const curOrderSales  = (curOrders as Record<string,unknown>[]).reduce((a, r) => a + Number(r['sales'] ?? 0), 0);
    const prevOrderSales = (prevOrders as Record<string,unknown>[]).reduce((a, r) => a + Number(r['sales'] ?? 0), 0);

    const allCurRows  = [...curMetrics.sp,  ...curMetrics.sb,  ...curMetrics.sd]  as Record<string, unknown>[];
    const allPrevRows = [...prevMetrics.sp, ...prevMetrics.sb, ...prevMetrics.sd] as Record<string, unknown>[];

    return buildPerformanceMetrics(allCurRows, allPrevRows, curOrderSales, prevOrderSales);
  },

  async getDailyTrend(userId: string, q: DashboardQuery): Promise<DailyTrendPoint[]> {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const mid = q.marketplace_id ?? '';

    const [metrics, orderRows] = await Promise.all([
      advertisingRepository.getRawMetrics(dbName, mid, start_date, end_date),
      advertisingRepository.getOrderSales(dbName, mid, start_date, end_date, true),
    ]);

    // Order sales by date lookup
    const orderByDate = new Map<string, number>();
    for (const r of orderRows as Record<string,unknown>[]) {
      orderByDate.set(String(r['report_date'] ?? ''), Number(r['sales'] ?? 0));
    }

    // Merge SP+SB+SD rows by date
    const allRows = [
      ...metrics.sp as Record<string,unknown>[],
      ...metrics.sb as Record<string,unknown>[],
      ...metrics.sd as Record<string,unknown>[],
    ];

    const sumKeys = ['impressions','clicks','unit_ordered','sales','spend','CPC','SPC','CTR','CVR','ROAS','ACoS','ACoS_percentage','ad_sales_percentage'];
    const byDate = new Map<string, Record<string,unknown>>();
    for (const row of allRows) {
      const d = String(row['report_date'] ?? '');
      if (!byDate.has(d)) byDate.set(d, { report_date: d, ...Object.fromEntries(sumKeys.map(k => [k, 0])) });
      const entry = byDate.get(d)!;
      for (const k of sumKeys) {
        (entry[k] as number) = Math.round(((entry[k] as number) + Number(row[k] ?? 0)) * 100) / 100;
      }
    }

    return Array.from(byDate.values())
      .sort((a, b) => String(a['report_date']).localeCompare(String(b['report_date'])))
      .map(row => {
        const d = String(row['report_date']);
        const spend      = Number(row['spend'] ?? 0);
        const adSales    = Number(row['sales'] ?? 0);
        const orderSales = orderByDate.get(d) ?? 0;
        const totalSales = adSales + orderSales;
        const tacos      = totalSales > 0 ? Math.round((spend / totalSales) * 10000) / 100 : 0;
        return {
          report_date:        d,
          impressions:        Number(row['impressions'] ?? 0),
          clicks:             Number(row['clicks'] ?? 0),
          unit_ordered:       Number(row['unit_ordered'] ?? 0),
          sales:              adSales,
          spend,
          CPC:                Number(row['CPC'] ?? 0),
          SPC:                Number(row['SPC'] ?? 0),
          CTR:                Number(row['CTR'] ?? 0),
          CVR:                Number(row['CVR'] ?? 0),
          ROAS:               Number(row['ROAS'] ?? 0),
          ACoS:               Number(row['ACoS'] ?? 0),
          ACoS_percentage:    Number(row['ACoS_percentage'] ?? 0),
          TACoS:              tacos,
          ad_sales_percentage: Number(row['ad_sales_percentage'] ?? 0),
        } satisfies DailyTrendPoint;
      });
  },

  async getActiveCampaigns(userId: string, q: DashboardQuery): Promise<Record<string, ActiveCampaignType>> {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { start_date: prevStart, end_date: prevEnd } = normalizeDateRange(q.prev_start_date, q.prev_end_date);
    const mid = q.marketplace_id ?? '';

    const [cur, prev] = await Promise.all([
      advertisingRepository.getActiveCampaignCounts(dbName, mid, start_date, end_date),
      advertisingRepository.getActiveCampaignCounts(dbName, mid, prevStart, prevEnd),
    ]);

    const build = (key: keyof typeof cur): ActiveCampaignType => ({
      current_count: cur[key],
      prev_count:    prev[key],
      change:        computeChangePercentage(cur[key], prev[key]),
    });

    return {
      SP:  build('sp'),
      SB:  build('sb'),
      SBV: build('sbv'),
      SD:  build('sd'),
      ST:  build('st'),
    };
  },

  async getTargetingData(userId: string, q: DashboardQuery): Promise<{
    keyword_targeting: TargetingDataItem[];
    pat_targeting: TargetingDataItem[];
    auto_targeting: TargetingDataItem[];
  }> {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const { start_date: prevStart, end_date: prevEnd } = normalizeDateRange(q.prev_start_date, q.prev_end_date);
    const mid = q.marketplace_id ?? '';
    const matchTypes = q.match_type ? q.match_type.split(',').map(s => s.trim()).filter(Boolean) : undefined;

    const [curRows, prevRows] = await Promise.all([
      advertisingRepository.getTargetingBreakdown(dbName, mid, start_date, end_date, matchTypes),
      advertisingRepository.getTargetingBreakdown(dbName, mid, prevStart, prevEnd, matchTypes),
    ]);

    // match_type → status → count
    type CountMap = Map<string, Map<string, number>>;
    const toMap = (rows: Record<string,unknown>[]): CountMap => {
      const m: CountMap = new Map();
      for (const r of rows) {
        const mt  = String(r['match_type'] ?? '').toUpperCase();
        const st  = String(r['ad_keyword_status'] ?? '').toUpperCase();
        const cnt = Number(r['targeting_count'] ?? 0);
        if (!m.has(mt)) m.set(mt, new Map());
        m.get(mt)!.set(st, (m.get(mt)!.get(st) ?? 0) + cnt);
      }
      return m;
    };

    const curMap  = toMap(curRows  as Record<string,unknown>[]);
    const prevMap = toMap(prevRows as Record<string,unknown>[]);

    const getCount = (map: CountMap, mt: string, status?: string) => {
      const inner = map.get(mt);
      if (!inner) return 0;
      if (status) return inner.get(status) ?? 0;
      return Array.from(inner.values()).reduce((a, b) => a + b, 0);
    };

    const buildItem = (label: string, mt: string, status?: string): TargetingDataItem => {
      const cur  = getCount(curMap, mt, status);
      const prev = getCount(prevMap, mt, status);
      return { label, current: cur, prev, change_percentage: computeChangePercentage(cur, prev) };
    };

    return {
      keyword_targeting: [
        buildItem('Exact',  'EXACT',  'ENABLED'),
        buildItem('Phrase', 'PHRASE', 'ENABLED'),
        buildItem('Broad',  'BROAD',  'ENABLED'),
      ],
      pat_targeting: [
        buildItem('PAT',  'TARGETING_EXPRESSION', 'ENABLED'),
      ],
      auto_targeting: [
        buildItem('Auto', 'TARGETING_EXPRESSION_PREDEFINED', 'ENABLED'),
      ],
    };
  },

  async getTopSearchTerms(userId: string, q: DashboardQuery, limit = 10) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const mid = q.marketplace_id ?? '';
    return advertisingRepository.getTopSearchTerms(dbName, mid, start_date, end_date, limit);
  },

  async getActiveKeywords(userId: string, q: DashboardQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const mid = q.marketplace_id ?? '';
    return advertisingRepository.getActiveKeywords(dbName, mid, start_date, end_date);
  },

  async getCampaignAnalytics(userId: string, q: CampaignsAnalyticsQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const mid = q.marketplace_id ?? '';

    const { sp, sb, sd } = await advertisingRepository.getCampaignAnalyticsRows(
      dbName, mid, start_date, end_date, q.profile_id,
    );

    // Enrich with all_campaign_list data
    const allMeta = await advertisingRepository.listAllCampaignsMeta(dbName, {
      marketplace_id: q.marketplace_id,
      ad_type: q.advertising_type,
    });
    const metaMap = new Map<string, Record<string,unknown>>();
    for (const r of allMeta as Record<string,unknown>[]) {
      metaMap.set(String(r['campaign_id']), r);
    }

    const enrich = (rows: Record<string,unknown>[]) =>
      rows.map(r => {
        const meta = metaMap.get(String(r['campaign_id'])) ?? {};
        return {
          ...r,
          campaign_name:     meta['campaign_name'] ?? r['campaign_name'],
          state:             meta['state']         ?? null,
          bid_strategy:      meta['bid_strategy']  ?? null,
          budget_type:       meta['budget_type']   ?? null,
          budget_amount:     meta['budget_amount'] ?? r['campaign_budget_amount'] ?? null,
          targeting_settings: meta['targeting_settings'] ?? null,
          portfolio_id:      meta['portfolio_id']  ?? null,
        };
      });

    let adType = (q.advertising_type ?? '').toUpperCase();
    let result: Record<string,unknown>[];
    if (adType === 'SP' || adType === 'SPONSORED_PRODUCTS') {
      result = enrich(sp as Record<string,unknown>[]);
    } else if (adType === 'SB' || adType === 'SPONSORED_BRANDS') {
      result = enrich(sb as Record<string,unknown>[]);
    } else if (adType === 'SD' || adType === 'SPONSORED_DISPLAY') {
      result = enrich(sd as Record<string,unknown>[]);
    } else {
      result = enrich([
        ...sp as Record<string,unknown>[],
        ...sb as Record<string,unknown>[],
        ...sd as Record<string,unknown>[],
      ]);
    }

    return result;
  },

  async getCampaignsList(userId: string, q: CampaignsListQuery) {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const mid = q.marketplace_id ?? '';
    const metricFilters = parseMetricFilters(q.metric_filter);
    const noPagination  = q.no_pagination === true || q.no_pagination === 'true' || q.no_pagination === '1';

    if (noPagination) {
      const metaRows = await advertisingRepository.listAllCampaignsMeta(dbName, {
        marketplace_id:     q.marketplace_id,
        campaign_name:      q.campaign_name,
        ad_type:            q.ad_type ?? q.advertising_type,
        state:              q.state,
        targeting_settings: q.targeting_settings,
      });
      return {
        records: metaRows,
        pagination: buildPaginationMeta(1, metaRows.length || 1, metaRows.length),
      };
    }

    const { limit, offset, page } = buildPagination(q.page, q.pageSize ?? 20);
    const { rows: metaRows, total } = await advertisingRepository.listCampaignsMeta(
      dbName,
      {
        marketplace_id:     q.marketplace_id,
        campaign_name:      q.campaign_name,
        ad_type:            q.ad_type ?? q.advertising_type,
        state:              q.state,
        targeting_settings: q.targeting_settings,
        budget_type:        q.budget_type,
        portfolio_id:       q.portfolio_id,
        order_column:       q.order_column,
        order_value:        q.order_value,
      },
      limit,
      offset,
    );

    if (!metaRows.length) {
      return { records: [], pagination: buildPaginationMeta(page, limit, 0) };
    }

    const campaignIds = (metaRows as Record<string,unknown>[]).map(r => String(r['campaign_id']));
    const { sp, sb, sd } = await advertisingRepository.getCampaignListMetrics(
      dbName, campaignIds, start_date, end_date, q.marketplace_id, q.profile_id,
    );

    const metricsMap = new Map<string, Record<string,unknown>>();
    const mergeMetrics = (rows: Record<string,unknown>[], type: string) => {
      for (const r of rows) {
        const id = String(r['campaign_id']);
        if (!metricsMap.has(id)) metricsMap.set(id, { ...r, ad_type: type });
      }
    };
    mergeMetrics(sp as Record<string,unknown>[], 'SPONSORED_PRODUCTS');
    mergeMetrics(sb as Record<string,unknown>[], 'SPONSORED_BRANDS');
    mergeMetrics(sd as Record<string,unknown>[], 'SPONSORED_DISPLAY');

    let records = (metaRows as Record<string,unknown>[]).map(meta => {
      const m = metricsMap.get(String(meta['campaign_id'])) ?? {};
      return { ...meta, ...m };
    });

    // Metric filter (in-memory after merge)
    records = applyMetricFiltersInMemory(records, metricFilters) as Record<string,unknown>[];

    // Totals row
    const totalImpressions = sumColumn(records, 'impressions');
    const totalClicks      = sumColumn(records, 'clicks');
    const totalSpend       = sumColumn(records, 'spend');
    const totalSales       = sumColumn(records, 'sales');
    const totalOrders      = sumColumn(records, 'unit_ordered');
    const sum_of_column_data = {
      impressions:  totalImpressions,
      clicks:       totalClicks,
      spend:        totalSpend,
      sales:        totalSales,
      unit_ordered: totalOrders,
      ACoS:  calcAcos(totalSpend, totalSales),
      RoAS:  calcRoas(totalSales, totalSpend),
      CPC:   calcCpc(totalSpend, totalClicks),
      CTR:   calcCtr(totalClicks, totalImpressions),
      SPC:   calcSpc(totalSales, totalClicks),
      CVR:   calcCvr(totalOrders, totalClicks),
    };

    return {
      records,
      pagination: buildPaginationMeta(page, limit, total),
      sum_of_column_data,
    };
  },

  async exportCampaigns(userId: string, q: CampaignsListQuery): Promise<string> {
    const { dbName } = await requireDb(userId);
    const { start_date, end_date } = normalizeDateRange(q.start_date, q.end_date);
    const mid = q.marketplace_id ?? '';

    const metaRows = await advertisingRepository.listAllCampaignsMeta(dbName, {
      marketplace_id:     q.marketplace_id,
      campaign_name:      q.campaign_name,
      ad_type:            q.ad_type ?? q.advertising_type,
      state:              q.state,
      targeting_settings: q.targeting_settings,
    });

    if (!metaRows.length) return '';

    const campaignIds = (metaRows as Record<string,unknown>[]).map(r => String(r['campaign_id']));
    const { sp, sb, sd } = await advertisingRepository.getCampaignListMetrics(
      dbName, campaignIds, start_date, end_date, mid, q.profile_id,
    );

    const metricsMap = new Map<string, Record<string,unknown>>();
    for (const r of [...sp, ...sb, ...sd] as Record<string,unknown>[]) {
      const id = String(r['campaign_id']);
      if (!metricsMap.has(id)) metricsMap.set(id, r);
    }

    const rows = (metaRows as Record<string,unknown>[]).map(meta => ({
      ...meta,
      ...(metricsMap.get(String(meta['campaign_id'])) ?? {}),
    }));

    const columns = [
      'campaign_id','campaign_name','ad_type','state','budget_type','budget_amount',
      'impressions','clicks','spend','sales','unit_ordered','ACoS','RoAS','CPC','CTR','SPC','CVR',
    ];
    const headerLabels: Record<string,string> = {
      campaign_id:   'Campaign ID',
      campaign_name: 'Campaign Name',
      ad_type:       'Ad Type',
      state:         'State',
      budget_type:   'Budget Type',
      budget_amount: 'Budget',
      impressions:   'Impressions',
      clicks:        'Clicks',
      spend:         'Spend',
      sales:         'Sales',
      unit_ordered:  'Orders',
      ACoS:          'ACoS',
      RoAS:          'RoAS',
      CPC:           'CPC',
      CTR:           'CTR',
      SPC:           'SPC',
      CVR:           'CVR',
    };

    return rowsToCsv(rows, columns, headerLabels);
  },
};
