export interface PaginationQuery {
  page?: number | string;
  pageSize?: number | string;
}

export interface DateRangeQuery {
  start_date?: string;
  end_date?: string;
}

export interface MetricFilter {
  attribute: string;
  operator: string;
  value: number | string;
}

export interface PaginationMeta {
  totalCount: number;
  page: number;
  page_size: number;
  page_count: number;
}

export interface MetricSummary {
  impressions: number;
  clicks: number;
  spend: number;
  sales14d?: number;
  sales?: number;
  purchases?: number;
  ACoS: number;
  RoAS: number;
  RoAS_per: number;
  CPC: number;
  CTR: number;
  CPM: number;
  SPM: number;
  SPC: number;
  CVR?: number;
  budget_amount?: number;
}

export interface CampaignListQuery extends PaginationQuery, DateRangeQuery {
  marketplace_id: string;
  campaign_name?: string;
  ad_type?: string;
  targeting_settings?: string;
  state?: string;
  portfolio_id?: string;
  order_column?: string;
  order_value?: 'SORT_ASC' | 'SORT_DESC';
}

export interface AllCampaignsQuery {
  marketplace_id?: string;
  campaign_type?: string;
  state?: string;
  targeting_type?: string;
}

export interface PortfolioListQuery extends PaginationQuery, DateRangeQuery {
  marketplace_id: string;
  search?: string;
  order_column?: string;
  order_value?: 'SORT_ASC' | 'SORT_DESC';
  metric_filter?: MetricFilter[] | string;
  'per-page'?: number | string;
}

export interface AdGroupListQuery extends DateRangeQuery {
  marketplace_id: string;
  campaign_id?: string;
  campaign_name?: string;
  ad_group_name?: string;
  metric_filter?: MetricFilter[] | string;
  order_key?: string;
  order_value?: 'SORT_ASC' | 'SORT_DESC';
  ad_type?: string;
}

export interface AdCredential {
  access_token: string;
  refresh_token: string;
  access_token_expiry: number;
  client_id: string;
  client_secret: string;
  region: string;
  profile_id: string;
  marketplace_id?: string;
  seller_name?: string;
}

export interface AmazonPortfolio {
  portfolioId: string | number;
  name?: string;
  state?: string;
  budget?: {
    amount?: number;
    startDate?: string;
    endDate?: string;
    policy?: string;
  };
  [key: string]: unknown;
}

// ── Wave 4: Dashboard & Analytics ─────────────────────────────────────────

export interface DashboardQuery {
  start_date?: string;
  end_date?: string;
  prev_start_date?: string;
  prev_end_date?: string;
  marketplace_id?: string;
  advertising_type?: string;
  match_type?: string;
  metrics?: string;
  request_type?: string;
  profile_id?: string;
}

export interface KpiValue {
  current: number;
  prev: number;
  change_percentage: number;
}

export interface PerformanceMetricsData {
  spend: KpiValue;
  sales: KpiValue;
  total_sales: KpiValue;
  acos: KpiValue;
  tacos: KpiValue;
  clicks: KpiValue;
  orders: KpiValue;
  cvr: KpiValue;
  cpc: KpiValue;
  spc: KpiValue;
  ctr: KpiValue;
}

export interface GraphDataPoint {
  report_date: string;
  impressions: number;
  clicks: number;
  unit_ordered: number;
  sales: number;
  spend: number;
  CPO: number;
  CPC: number;
  ROAS: number;
  ACoS: number;
  ACoS_percentage: number;
}

export interface MatchTypePerformance {
  total_ad_spends: Record<string, number>;
  total_ad_sales: Record<string, number>;
  total_acos: Record<string, number>;
  total_roas: Record<string, number>;
  total_sales: Record<string, number>;
  all_performance_total: {
    all_ad_spends_total: number;
    all_ad_sales_total: number;
    all_ad_acos_total: number;
    all_ad_roas_total: number;
    all_sales_total: number;
  };
}

export interface DashboardCardData {
  all_ads_performance_data: MatchTypePerformance;
  all_ads_performance_graph_data: GraphDataPoint[];
  all_prev_ads_performance_data: MatchTypePerformance;
  all_prev_ads_performance_graph_data: GraphDataPoint[];
}

export interface DailyTrendPoint {
  report_date: string;
  impressions: number;
  clicks: number;
  unit_ordered: number;
  sales: number;
  spend: number;
  CPC: number;
  SPC: number;
  CTR: number;
  CVR: number;
  ROAS: number;
  ACoS: number;
  ACoS_percentage: number;
  TACoS?: number;
  ad_sales_percentage?: number;
}

export interface ActiveCampaignType {
  current_count: number;
  prev_count: number;
  change: number;
}

export interface TargetingDataItem {
  label: string;
  current: number;
  prev: number;
  change_percentage: number;
}

export interface CampaignsAnalyticsQuery extends DateRangeQuery {
  marketplace_id?: string;
  advertising_type?: string;
  profile_id?: string;
  request_type?: string;
}

export interface CampaignsListQuery extends PaginationQuery, DateRangeQuery {
  marketplace_id?: string;
  advertising_type?: string;
  profile_id?: string;
  campaign_name?: string;
  campaign_id?: string;
  ad_type?: string;
  state?: string;
  targeting_settings?: string;
  budget_type?: string;
  portfolio_id?: string;
  order_column?: string;
  order_value?: string;
  metric_filter?: MetricFilter[] | string;
  no_pagination?: boolean | string;
  request_type?: string;
}
