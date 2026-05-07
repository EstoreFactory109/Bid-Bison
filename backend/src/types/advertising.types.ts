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

// ── Wave 5: Rule Management & Recommendations ──────────────────────────────

export type RuleType = 'bid' | 'search_term' | 'budget';
export type RuleStatus = 'ACTIVE' | 'INACTIVE';
export type BidChangeType = 'INCREASE' | 'DECREASE' | 'SET_TO';
export type BidValueType = 'PERCENTAGE' | 'FIXED';
export type BudgetRuleType = 'SCHEDULE' | 'PERFORMANCE';
export type ScheduleType = 'DAILY' | 'WEEKLY' | 'MONTHLY';
export type ConditionOperator = '>=' | '<=' | '>' | '<' | '=' | '!=';

export type RuleAttribute =
  | 'acos' | 'roas' | 'spends' | 'sales' | 'cpc' | 'cvr'
  | 'unit_ordered' | 'clicks' | 'impressions' | 'ctr'
  | 'ad_sales_percentage' | 'total_sales' | 'total_orders' | 'total_acos';

export interface RuleCondition {
  attribute: RuleAttribute;
  operator: ConditionOperator;
  value: number;
}

export interface SubRuleInput {
  rule_name: string;
  rule_type: RuleType;
  campaign_list?: Record<string, string>;
  asin_included?: string[];
  criteria: RuleCondition[];
  filtered_by?: Array<{ field: string; value: string }>;
  bid_change_type?: BidChangeType;
  bid_value?: number;
  bid_value_type?: BidValueType;
  min_bid?: number;
  max_bid?: number;
  max_afford_bid?: number;
  move_from_negative_targeting?: string;
  move_to_negative_targeting_type?: string;
  move_to_negative_targeting_ids?: string[];
  time_periods?: string[];
  exclude_campaigns?: string[];
  frequency?: unknown[];
  budget_rule_type?: BudgetRuleType;
  budget_date_range?: string[];
  budget_recommended_events?: unknown[];
  recurrence?: unknown[];
  performance_metric?: unknown[];
  increase_by_percentage?: number;
  increased_budget_amount?: number;
}

export interface SubRule extends SubRuleInput {
  id: number;
  master_rule_id: number;
  marketplace_id?: string;
  marketplace_name?: string;
  rule_status?: RuleStatus;
  next_execution_time?: number | null;
  previous_execution_time?: number | null;
  created_at?: string;
  updated_at?: string;
}

export interface MasterRuleInput {
  name: string;
  description?: string;
  rule_type: RuleType;
  rule_status?: RuleStatus;
  rule_mode?: string;
  marketplace_id: string;
  marketplace_name?: string;
  campaign_list?: Record<string, string>;
  asin_included?: string[];
  schedule_type?: ScheduleType;
  schedule_day?: number;
  schedule_day_name?: string;
  schedule_week_days?: string[];
  schedule_week_day_index?: number;
  sub_rules: SubRuleInput[];
}

export interface MasterRule extends Omit<MasterRuleInput, 'sub_rules'> {
  id: number;
  next_execution_time?: number | null;
  previous_execution_time?: number | null;
  created_at?: string;
  updated_at?: string;
  sub_rule_list?: SubRule[];
}

export interface RuleListQuery extends PaginationQuery {
  marketplace_id?: string;
  rule_type?: RuleType;
  rule_status?: RuleStatus;
  search?: string;
}

export interface RuleLogsQuery extends PaginationQuery, DateRangeQuery {
  marketplace_id?: string;
  rule_id?: string | number;
  master_rule_id?: string | number;
  rule_type?: string;
  campaign_id?: string;
}

export interface ActionLogsQuery extends DateRangeQuery {
  marketplace_id?: string;
}

export type RecommendationAlertType =
  | 'negative_seller_feedbacks'
  | 'payment_billing_notifications'
  | 'buyBox_affected_products'
  | 'acos_increasing_by_higher_margin'
  | 'adv_performance_reduced'
  | 'diff_sku_of_same_asin';

export type RecommendationSeverity = 'low' | 'medium' | 'high' | 'critical';

export interface GeneratedRecommendation {
  type: string;
  severity: RecommendationSeverity;
  priority: number;
  title: string;
  description: string;
  campaign_id?: string;
  campaign_name?: string;
  metrics_snapshot?: Partial<KpiSnapshot>;
  suggested_action?: string;
}

export interface RecommendationAlertQuery {
  marketplace_id?: string;
  alert_type?: RecommendationAlertType;
  is_read?: boolean | string;
  start_date?: string;
  end_date?: string;
}

export interface KpiSnapshot {
  impressions: number;
  clicks: number;
  spend: number;
  sales: number;
  orders: number;
  acos: number;
  roas: number;
  cpc: number;
  ctr: number;
  cvr: number;
  tacos?: number;
}

export type HealthStatus = 'excellent' | 'good' | 'warning' | 'critical';

export interface KpiClassification {
  status: HealthStatus;
  score: number;
  flags: Array<{
    metric: string;
    value: number;
    status: HealthStatus;
    message: string;
  }>;
}

export interface EvaluationResult {
  passed: boolean;
  conditions: Array<{
    attribute: string;
    operator: string;
    threshold: number;
    actual: number;
    passed: boolean;
  }>;
}

export interface CampaignHealthQuery extends DateRangeQuery {
  marketplace_id?: string;
  campaign_id?: string;
  advertising_type?: string;
}

export interface KpiEvaluationQuery extends DateRangeQuery {
  marketplace_id?: string;
  campaign_id?: string;
  advertising_type?: string;
  conditions?: string;
}
