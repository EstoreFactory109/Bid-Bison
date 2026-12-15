export interface PaginationQuery {
  page?: number | string;
  pageSize?: number | string;
  // Frontend (ConvertParams) serializes the page size as `per-page`; endpoints
  // that paginate for the UI must read this, not just `pageSize`.
  'per-page'?: number | string;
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
  profile_id?: string;
  search?: string;
  order_column?: string;
  order_value?: 'SORT_ASC' | 'SORT_DESC';
  metric_filter?: MetricFilter[] | string;
  'per-page'?: number | string;
}

export interface AdGroupListQuery extends DateRangeQuery {
  marketplace_id: string;
  profile_id?: string;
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
  roas: KpiValue;
  tacos: KpiValue;
  clicks: KpiValue;
  orders: KpiValue;
  cvr: KpiValue;
  cpc: KpiValue;
  spc: KpiValue;
  ctr: KpiValue;
  /** Total Sales / TACoS cannot be trusted (orders report refused or failing): show "not available", not 0. */
  store_sales_status?: { available: boolean; reason?: string };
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
  roas: number;
  acos: number;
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

/**
 * Master rule type. Drives which executor a rule's sub-rules reach — except
 * 'inventory', which exists only to tell the two Automation tabs apart: an
 * inventory rule is routed by its sub-rule scope ('products'), which the
 * rule-evaluation worker reads before it ever looks at this field.
 */
export type RuleType = 'bid' | 'search_term' | 'budget' | 'inventory';
export type RuleStatus = 'ACTIVE' | 'INACTIVE';
export type BidChangeType = 'INCREASE' | 'DECREASE' | 'SET_TO';
export type BidValueType = 'PERCENTAGE' | 'FIXED';
export type BudgetRuleType = 'SCHEDULE' | 'PERFORMANCE';
export type ScheduleType = 'DAILY' | 'WEEKLY' | 'MONTHLY';
export type ConditionOperator = '>=' | '<=' | '>' | '<' | '=' | '!=';

export type RuleAttribute =
  | 'acos' | 'roas' | 'spends' | 'sales' | 'cpc' | 'cvr'
  | 'unit_ordered' | 'clicks' | 'impressions' | 'ctr'
  | 'ad_sales_percentage' | 'total_sales' | 'total_orders' | 'total_acos'
  // SB/SD AI Strategy signals (computed only by the SB/SD bid workers)
  | 'ntb_order_share' | 'cost_per_dpv'
  // Inventory guard signals (computed only for a 'products'-scoped rule)
  | 'days_of_stock' | 'stock_qty' | 'avg_daily_units';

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
  /** search_term rules only: separate criteria for wasteful terms to negate (independent of harvest criteria). */
  negative_criteria?: RuleCondition[];
  filtered_by?: Array<{ field: string; value: string }>;
  bid_change_type?: BidChangeType;
  bid_value?: number;
  bid_value_type?: BidValueType;
  min_bid?: number;
  max_bid?: number;
  max_afford_bid?: number;
  move_from_negative_targeting?: string;
  // search_term harvesting: which negative match type(s) to use for a wasteful term. Accepts
  // a plain string for backward compatibility with rules saved before multi-select shipped —
  // always normalized to an array (see toStringArray in advertising.service.ts) before storage.
  move_to_negative_targeting_type?: string | string[];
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
  // Custom rules default to Sponsored Products. When SB/SD is chosen, the create/update flow
  // stamps this into the master `description` JSON (the convention parseStrategyAdType reads),
  // so the worker routes the rule to the SB/SD executors.
  advertising_type?: 'SPONSORED_PRODUCTS' | 'SPONSORED_BRANDS' | 'SPONSORED_DISPLAY';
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
  rule_mode?: string;
  rule_mode_not?: string;
  /** Excludes a rule type. Lets the Rule Book tab hide the stock rules, which have their own tab. */
  rule_type_not?: string;
}

export interface RuleLogsQuery extends PaginationQuery, DateRangeQuery {
  marketplace_id?: string;
  rule_id?: string | number;
  master_rule_id?: string | number;
  rule_type?: string;
  campaign_id?: string;
  /** One log status: success (applied), dry_run (test), failed, skipped. Anything else is ignored. */
  status?: string;
}

export interface ActionLogsQuery extends DateRangeQuery {
  marketplace_id?: string;
}

export type RecommendationAlertType =
  | 'out_of_stock'
  | 'incomplete_products'
  | 'inactive_products'
  | 'non_advertised'
  | 'buyBox_affected_products'
  | 'diff_sku_of_same_asin'
  | 'ineligible_ads'
  | 'campaigns_rejected'
  | 'payment_billing_notifications'
  | 'acos_increasing_by_higher_margin'
  | 'negative_product_review'
  | 'negative_seller_feedbacks'
  | 'adv_performance_reduced'
  | 'product_issue_duration'
  | 'sales_price_changes';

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
  type?: string;
  is_read?: boolean | string;
  start_date?: string;
  end_date?: string;
  /** Free-text search — matched against the stored json_data blob (product/ASIN/SKU/campaign name, etc.). */
  search?: string;
  page?: number | string;
  'per-page'?: number | string;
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

// ── Wave 6: Automation Runtime & Worker DTOs ───────────────────────────────

export type AdType = 'SP' | 'SB' | 'SD' | 'ST';
export type CredentialType = 'SP-API' | 'Advertising-API';
export type EventStatus = 'PENDING' | 'SCHEDULED' | 'IN_PROGRESS' | 'DONE' | 'FAILED' | 'UNAUTHORIZED' | 'NOT_PROCESS';
export type EventPriority = 'LOW' | 'MEDIUM' | 'HIGH';
export type ExecutionMode = 'dry_run' | 'live';

// Job data shapes (BullMQ payloads)
export interface TokenRefreshJobData {
  userId: string;
  dbName: string;
  marketplaceId: string;
  credentialType: CredentialType;
}

export interface RecommendationJobData {
  userId: string;
  dbName: string;
  marketplaceId: string;
  userEmail?: string;
  userName?: string;
  dateRange?: { start: string; end: string };
}

export interface RuleEvaluationJobData {
  userId: string;
  dbName: string;
  marketplaceId: string;
  masterRuleId?: number;
  mode: ExecutionMode;
  /**
   * "Check now" (Autopilot / AI Strategies): every ACTIVE AI strategy runs now, whatever the
   * 48-hour cycle says, recorded as a manual check (which does not move the cycle). Other
   * rules are not run.
   */
  aiCheckNow?: boolean;
}

export interface ReportSyncJobData {
  userId: string;
  dbName: string;
  marketplaceId: string;
  adType: AdType;
  reportDate: string;
  profile_id?: string;
  eventId?: number;
}

export interface CampaignSyncJobData {
  userId: string;
  dbName: string;
  marketplaceId: string;
}

export interface CampaignMutationAction {
  campaignId: string;
  action: 'UPDATE_BID' | 'UPDATE_BUDGET' | 'PAUSE' | 'ENABLE' | 'UPDATE_STATUS';
  payload: Record<string, unknown>;
  sourceRuleId?: number;
}

export interface CampaignExecutionJobData {
  userId: string;
  dbName: string;
  marketplaceId: string;
  actions: CampaignMutationAction[];
  mode: ExecutionMode;
}

// Execution log entry persisted to system_event_processes (or adv_rule_execution_logs)
export interface ExecutionLogEntry {
  userId: string;
  dbName: string;
  marketplaceId: string;
  jobType: string;
  status: EventStatus;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  detail?: string;
  affectedCount?: number;
  retryCount?: number;
}

// Report ingestion row (normalised before DB insert)
export interface NormalisedReportRow {
  campaign_id: string;
  ad_group_id?: string;
  keyword_id?: string;
  asin?: string;
  impressions: number;
  clicks: number;
  spend: number;
  sales: number;
  orders: number;
  report_date: string;
  ad_type: AdType;
}

// Scheduler recurring job config
export interface ScheduledJobConfig {
  name: string;
  queue: string;
  cronExpression: string;
  buildJobData: () => Promise<unknown[]>;
  jobIdPrefix: string;
}

// Amazon mutation API response shapes
export interface AdApiUpdateResponse {
  campaignId?: string;
  /** Position of the item in the request, when Amazon gives it (v3/v4 wrappers do). */
  index?: number;
  keywordId?: string;
  targetId?: string;
  /**
   * SP product-ad id. Its own field rather than being folded into campaignId,
   * because a product-ad response carries BOTH — so a shared field would make
   * the campaign id shadow the ad id and every result lookup miss.
   */
  adId?: string;
  /** SB v4 ad-group id. Same reasoning as adId — an ad-group create response carries both. */
  adGroupId?: string;
  code: string;
  details?: string;
}

/**
 * One product ad and its live state. Shared by Sponsored Products
 * (POST /sp/productAds/list) and Sponsored Display (GET /sd/productAds), which
 * differ in how they are fetched but describe the same thing: one advertised ASIN
 * inside one ad group, with an id that can be switched on or off by itself.
 */
export interface ProductAdRow {
  adId: string;
  campaignId: string;
  adGroupId: string;
  state: string;
  asin?: string;
  sku?: string;
}

export interface CampaignUpdatePayload {
  campaignId: string;
  name?: string;
  state?: 'ENABLED' | 'PAUSED' | 'ARCHIVED';
  budget?: { budgetType: string; budget: number };
  endDate?: string;
  /** null removes the campaign from its portfolio (SP v3 and SD allow null). */
  portfolioId?: string | null;
  bidding?: { strategy?: string; adjustments?: Array<{ predicate: string; percentage: number }> };
  /** SP "Adjust reach on and off Amazon" (utils/off-amazon.util.ts), sent as given. */
  offAmazonSettings?: Record<string, unknown>;
}

export interface KeywordBidUpdatePayload {
  keywordId: string;
  bid: number;
  /** Required by the Sponsored Brands keyword update endpoint (ignored by SP). */
  adGroupId?: string;
}

export interface TargetBidUpdatePayload {
  targetId: string;
  bid: number;
}

// ── Wave 7: Subscription, Billing & Feature Access DTOs ───────────────────────

export type PlanName = 'starter' | 'growth' | 'scale' | 'unlimited';
export type BillingInterval = 'month' | 'year';
export type SubscriptionStatus =
  | 'active'
  | 'trialing'
  | 'canceled'
  | 'past_due'
  | 'unpaid'
  | 'incomplete'
  | 'incomplete_expired'
  | 'paused';

export type StripeWebhookEvent =
  | 'checkout.session.completed'
  | 'checkout.session.expired'
  | 'customer.subscription.created'
  | 'customer.subscription.updated'
  | 'customer.subscription.deleted'
  | 'customer.subscription.paused'
  | 'customer.subscription.resumed'
  | 'customer.subscription.trial_will_end'
  | 'invoice.payment_succeeded'
  | 'invoice.payment_failed'
  | 'invoice.payment_action_required'
  | 'invoice.finalized'
  | 'invoice.upcoming';

export type UsageFeature =
  | 'api_calls_per_day'
  | 'campaigns_per_account'
  | 'ad_groups_per_campaign'
  | 'keywords_per_ad_group'
  | 'users_count'
  | 'automation_runs'
  | 'worker_executions'
  | 'reports_processed'
  | 'recommendations_generated';

export type PlanModule =
  | 'ADVERTISING'
  | 'PRODUCT_ANALYTICS'
  | 'TARGETING'
  | 'REPORTING'
  | 'DAY_PARTING'
  | 'RULE_MANAGEMENT';

export type PlanFeature =
  | 'BASIC_ANALYTICS'
  | 'ADVANCED_ANALYTICS'
  | 'CUSTOM_ANALYTICS'
  | 'API_ACCESS'
  | 'WHITE_LABEL'
  | 'SLA_GUARANTEE'
  | 'PRIORITY_SUPPORT'
  | 'DEDICATED_SUPPORT'
  | 'CUSTOM_INTEGRATIONS';

export interface PlanLimits {
  /** Connected Amazon marketplaces (Advertising profiles). -1 = unlimited. */
  max_marketplaces: number;
  max_users: number;
  max_projects: number;
  api_calls_per_day: number;
  data_retention_days: number;
  campaigns_per_account: number;
  ad_groups_per_campaign: number;
  keywords_per_ad_group: number;
  automation_runs_per_day: number;
  worker_executions_per_day: number;
}

export interface SubscriptionPlan {
  id: number;
  name: string;
  stripe_price_id: string | null;
  stripe_product_id: string | null;
  description: string | null;
  price_monthly: string | null;
  price_yearly: string | null;
  currency: string;
  billing_interval: BillingInterval | null;
  trial_period_days: number;
  features: string | null;
  max_users: number;
  max_projects: number;
  is_active: boolean;
  sort_order: number;
}

export interface UserSubscriptionRecord {
  id: number;
  user_id: string;
  plan_id: number;
  stripe_subscription_id: string;
  stripe_customer_id: string;
  status: SubscriptionStatus;
  current_period_start: number;
  current_period_end: number;
  trial_start: number | null;
  trial_end: number | null;
  canceled_at: number | null;
  cancel_at_period_end: boolean;
  billing_interval: BillingInterval;
  amount: string;
  currency: string;
  metadata: string | null;
  created_at: number;
  updated_at: number;
}

export interface SubscriptionInvoiceRecord {
  id: number;
  user_id: string;
  subscription_id: number;
  stripe_invoice_id: string;
  stripe_payment_intent_id: string | null;
  number: string | null;
  amount_due: number;
  amount_paid: number;
  currency: string;
  status: 'draft' | 'open' | 'paid' | 'uncollectible' | 'void';
  billing_reason: string | null;
  due_date: number | null;
  paid_at: number | null;
  metadata: string | null;
  created_at: number;
  updated_at: number;
}

export interface UsageRecord {
  id: number;
  user_id: string;
  subscription_id: number;
  feature: UsageFeature;
  usage_count: number;
  limit: number;
  period_start: number;
  period_end: number;
  created_at: number;
  updated_at: number;
}

// Request / response shapes

export interface CreateCheckoutSessionRequest {
  price_id: string;
  success_url: string;
  cancel_url: string;
  /** Offer code from a marketing link (`?offer=BISON50`), monthly prices only. */
  offer_code?: string | null;
}

export interface CreateBillingPortalRequest {
  return_url: string;
}

export interface CancelSubscriptionRequest {
  at_period_end?: boolean;
  /** Client (React) field name for at_period_end */
  cancel_at_period_end?: boolean;
  /** Sent by the client; informational — the user's own subscription is resolved server-side */
  subscription_id?: string;
  /** Cancellation reason chosen by the user (logged) */
  reason?: string;
}

/** Plan list item shaped for the React subscription page */
export interface FormattedPlan {
  id: number;
  /** Stable tier identifier the client matches its static copy against. */
  key: PlanName;
  name: string;
  stripe_price_id: string;
  billing_interval: BillingInterval;
  billing_interval_description: string;
  price: number;
  formatted_price: string;
  currency: string;
  trial_period_days: number;
  has_trial: boolean;
  /** Marketplaces included in this tier. -1 = unlimited. */
  max_marketplaces: number;
  features: string[];
}

export interface CheckoutSessionResult {
  url: string;
  session_id: string;
}

export interface BillingPortalResult {
  url: string;
}

export interface SubscriptionStatusResult {
  has_subscription: boolean;
  status: SubscriptionStatus | null;
  plan_name: PlanName | null;
  plan_id: number | null;
  stripe_subscription_id: string | null;
  current_period_end: number | null;
  cancel_at_period_end: boolean;
  trial_end: number | null;
}

export interface UsageSummaryResult {
  period_start: number;
  period_end: number;
  items: Array<{
    feature: UsageFeature;
    usage: number;
    limit: number;
    remaining: number;
    percentage: number;
    is_unlimited: boolean;
  }>;
}

export interface PlanCapabilitiesResult {
  plan: PlanName;
  /** Display label for the tier, e.g. 'Growth'. */
  plan_label: string;
  modules: PlanModule[];
  features: PlanFeature[];
  limits: PlanLimits;
  usage: {
    marketplaces_used: number;
    /** -1 when the tier is unlimited. */
    marketplaces_remaining: number;
  };
}

export interface WebhookHandlerContext {
  dbName: string;
  userId: string;
  stripeCustomerId: string;
}

// ── Wave 8: Campaign Mutations, Targeting & Day-Parting ────────────────────

// Campaign mutation
export interface CreateCampaignRequest {
  marketplace_id: string;
  campaign_name: string;
  ad_type?: 'SPONSORED_PRODUCTS' | 'SPONSORED_BRANDS' | 'SPONSORED_DISPLAY';
  targeting_type?: 'MANUAL' | 'AUTO';
  state?: 'ENABLED' | 'PAUSED';
  budget: number;
  budget_type?: 'DAILY' | 'MONTHLY_RECAPPING';
  start_date?: string;
  end_date?: string;
  bid_strategy?: string;
  portfolio_id?: string;
  dry_run?: boolean | string;
  /** Sponsored Brands only — the ad-level creative (see SbCreativeInput). */
  brand_entity_id?: string;
  creative?: SbCreativeInput;
}

// ── Sponsored Brands creative ───────────────────────────────────────────────
// In the SB v4 API the creative does NOT live on the campaign: a campaign holds
// ad groups, and each ad group holds ads, and it is the AD that carries
// { adFormat, creative, landingPage }. Everything below models that ad object.

/** Landing page an SB ad sends the shopper to. */
export interface SbLandingPageInput {
  /** STORE | DETAIL_PAGE | CUSTOM_URL — matches Amazon's landingPage.pageType. */
  page_type?: string;
  /** Store / custom URL. Required for STORE and CUSTOM_URL. */
  url?: string;
  /** ASINs backing a generated ("new landing page") product list. */
  asins?: string[];
}

/** The creative block of a single SB ad. */
export interface SbCreativeInput {
  /** PRODUCT_COLLECTION | STORE_SPOTLIGHT | VIDEO | BRAND_VIDEO */
  ad_format?: string;
  ad_name?: string;
  brand_name?: string;
  headline?: string;
  /** Asset id returned by POST /stores/assets (see createStoresAssets). */
  brand_logo_asset_id?: string;
  brand_logo_url?: string;
  asins?: string[];
  video_asset_ids?: string[];
  landing_page?: SbLandingPageInput;
}

/** One SB ad as we persist and render it. */
export interface SbAdRecord {
  ad_id?: string;
  ad_group_id?: string;
  ad_name?: string;
  state?: string;
  ad_format?: string;
  brand_name?: string;
  headline?: string;
  brand_logo_asset_id?: string;
  brand_logo_url?: string;
  asins?: string[];
  video_asset_ids?: string[];
  landing_page?: SbLandingPageInput;
}

export interface SbCreativeQuery {
  marketplace_id: string;
  campaign_id: string;
}

export interface UpdateSbCreativeRequest {
  marketplace_id: string;
  campaign_id: string;
  ad_id: string;
  ad_name?: string;
  state?: string;
  headline?: string;
  brand_name?: string;
  brand_logo_asset_id?: string;
  asins?: string[];
  landing_page?: SbLandingPageInput;
  dry_run?: boolean | string;
}

export interface UpdateCampaignRequest {
  marketplace_id: string;
  campaign_id: string;
  campaign_name?: string;
  state?: 'ENABLED' | 'PAUSED' | 'ARCHIVED';
  budget?: number;
  budget_type?: string;
  start_date?: string;
  end_date?: string;
  bid_strategy?: string;
  top_of_search_placement?: number;
  product_pages_placement?: number;
  portfolio_id?: string;
  dry_run?: boolean | string;
}

export interface BulkCampaignUpdateItem {
  campaign_id: string;
  state?: 'ENABLED' | 'PAUSED' | 'ARCHIVED';
  budget?: number;
  /** DAILY (default) or LIFETIME. */
  budget_type?: string;
  /** YYYY-MM-DD. */
  end_date?: string;
  /** Move into this portfolio; null removes the campaign from its portfolio. */
  portfolio_id?: string | null;
  bid_strategy?: string;
}

export interface BulkCampaignUpdateRequest {
  marketplace_id: string;
  campaigns: BulkCampaignUpdateItem[];
  dry_run?: boolean | string;
}

// Ad group mutation
export interface UpdateAdGroupRequest {
  marketplace_id: string;
  ad_group_id: string;
  campaign_id: string;
  ad_group_name?: string;
  state?: 'ENABLED' | 'PAUSED' | 'ARCHIVED';
  default_bid?: number;
  dry_run?: boolean | string;
}

// Placement
export interface CampaignPlacementQuery {
  marketplace_id: string;
  campaign_id: string;
}

export interface UpdatePlacementRequest {
  marketplace_id: string;
  campaign_id: string;
  placement: 'PLACEMENT_TOP' | 'PLACEMENT_REST_OF_SEARCH' | 'PLACEMENT_PRODUCT_PAGE';
  percentage?: number;
  dry_run?: boolean | string;
}

// Keyword targeting
export interface CreateKeywordItem {
  campaign_id: string;
  ad_group_id: string;
  keyword_text: string;
  match_type: 'EXACT' | 'PHRASE' | 'BROAD';
  bid?: number;
  state?: 'ENABLED' | 'PAUSED';
}

export interface CreateKeywordsRequest {
  marketplace_id: string;
  keywords: CreateKeywordItem[];
  dry_run?: boolean | string;
}

export interface CreateNegativeKeywordItem {
  campaign_id: string;
  ad_group_id?: string;
  keyword_text: string;
  match_type?: 'NEGATIVE_EXACT' | 'NEGATIVE_PHRASE';
  /**
   * Which Amazon resource the negative is created on. Absent means Sponsored Products, which
   * is what every caller sent before Sponsored Brands negatives existed.
   */
  advertising_type?: 'SPONSORED_PRODUCTS' | 'SPONSORED_BRANDS';
}

export interface CreateNegativeKeywordsRequest {
  marketplace_id: string;
  negative_keywords: CreateNegativeKeywordItem[];
  dry_run?: boolean | string;
}

// ── Negative keyword / target management (list + delete) ─────────────────────

export type NegativeLevel = 'AD_GROUP' | 'CAMPAIGN';
export type NegativeEntity = 'keyword' | 'target';

/**
 * The four Sponsored Products resources that hold negatives. Each pairs a level
 * (campaign-wide vs one ad group) with an entity kind (search-term keyword vs
 * product/brand target), and each has its OWN list and delete endpoint on Amazon —
 * which is why a delete has to know which of the four a row came from.
 */
export type NegativeResourceKey =
  | 'SP_AD_GROUP_KEYWORD'
  | 'SP_CAMPAIGN_KEYWORD'
  | 'SP_AD_GROUP_TARGET'
  | 'SP_CAMPAIGN_TARGET';

/** One negative as Amazon reports it, normalized across the four resource shapes. */
export interface AmazonNegativeRow {
  amazon_id: string;
  level: NegativeLevel;
  entity: NegativeEntity;
  campaign_id: string | null;
  ad_group_id: string | null;
  keyword_text: string | null;
  match_type: string | null;
  expression_type: string | null;
  expression_value: string | null;
  state: string | null;
  /** Sponsored Brands negatives come from their own endpoint; absent means Sponsored Products. */
  advertising_type?: NegativeAdType;
}

export type NegativeAdType = 'SPONSORED_PRODUCTS' | 'SPONSORED_BRANDS';

/** Per-id result of a delete call. `ok` means Amazon no longer has the entity. */
export interface NegativeDeleteOutcome {
  ok: boolean;
  code?: string;
  details?: string;
}

export interface NegativeTargetingQuery {
  marketplace_id: string;
  entity?: NegativeEntity | 'all';
  level?: NegativeLevel | 'all';
  campaign_id?: string;
  ad_group_id?: string;
  match_type?: string;
  search?: string;
  /** "Added by" filter (utils/negative-origin.util.ts NegativeAddedBy). */
  added_by?: string;
  page?: number | string;
  pageSize?: number | string;
  'per-page'?: number | string;
}

/** A row of the manage-negatives list, as the client renders it. */
export interface NegativeTargetingRow {
  id: number;
  entity: NegativeEntity;
  level: NegativeLevel;
  amazon_id: string;
  value: string;
  match_type: string | null;
  expression_type: string | null;
  state: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  ad_group_id: string | null;
  ad_group_name: string | null;
  created_at: number | null;
  last_synced_at: number | null;
}

export interface DeleteNegativeTargetingRequest {
  marketplace_id: string;
  ids: Array<number | string>;
  dry_run?: boolean | string;
}

/**
 * A stored negative resolved into everything a delete needs.
 *
 * `profile_id` is load-bearing, not decoration: one marketplace can carry several
 * Advertising profiles, and a delete issued under the wrong profile's scope comes back as
 * NOT_FOUND — which the client (correctly, for its own scope) reads as "already gone". The
 * row would then be soft-deleted here while the negative stayed live on Amazon. Deletes are
 * therefore grouped by profile and issued under the one that owns the row.
 */
export interface NegativeDeleteTarget {
  id: string;
  row_id: number;
  entity: NegativeEntity;
  level: NegativeLevel;
  amazon_id: string;
  value: string | null;
  campaign_id: string | null;
  ad_group_id: string | null;
  match_type: string | null;
  profile_id: string | null;
  /** Picks the Amazon endpoint the delete goes to. */
  advertising_type: NegativeAdType;
}

export interface KeywordBidUpdateItem {
  keyword_id: string;
  bid: number;
  campaign_type?: string;
  targeting_type?: string;
}

export interface KeywordBidUpdateRequest {
  marketplace_id: string;
  updates: KeywordBidUpdateItem[];
  dry_run?: boolean | string;
}

export interface KeywordStateUpdateItem {
  keyword_id: string;
  state: 'ENABLED' | 'PAUSED';
  campaign_type?: string;
  targeting_type?: string;
}

export interface KeywordStateUpdateRequest {
  marketplace_id: string;
  updates: KeywordStateUpdateItem[];
  dry_run?: boolean | string;
}

export interface KeywordTargetingQuery extends PaginationQuery, DateRangeQuery {
  marketplace_id: string;
  profile_id?: string;
  campaign_id?: string;
  ad_group_id?: string;
  keyword?: string;
  match_type?: string;
  state?: string;
}

export interface SearchTermQuery extends DateRangeQuery {
  marketplace_id: string;
  campaign_id?: string;
  keyword?: string;
  search_term?: string;
  order_column?: string;
  order_value?: string;
  is_negative?: number | string;
  metric_filter?: MetricFilter[] | string;
  page?: number | string;
  'per-page'?: number | string;
  pageSize?: number | string;
  // Ad type of the source search term — SPONSORED_PRODUCTS and/or SPONSORED_BRANDS. Filtered
  // on since the harvest tab began reading sb_search_term_report alongside the SP report.
  campaign_type?: string | string[];
  // Harvest tab only: also list terms that already exist as a keyword in a manual campaign.
  // Off by default — the list is for finding NEW keywords.
  include_existing?: boolean | string;
  // campaign_status column on sp_search_term_report — ENABLED/PAUSED/ARCHIVED.
  campaign_state?: string | string[];
  // match_type column on sp_search_term_report — EXACT/PHRASE/BROAD.
  match_type?: string | string[];
  // ad_keyword_status column on sp_search_term_report — ENABLED/PAUSED/ARCHIVED.
  keyword_state?: string | string[];
  // NOT a column on sp_search_term_report — resolved via a subquery against
  // all_campaign_list.targeting_settings (AUTO/MANUAL), scoped by marketplace + campaign_id.
  targeting_type?: string | string[];
}

// Product & category targeting
export interface ProductTargetItem {
  campaign_id: string;
  ad_group_id: string;
  expression_type: string;
  value: string;
  bid?: number;
  state?: 'ENABLED' | 'PAUSED';
}

export interface CreateProductTargetsRequest {
  marketplace_id: string;
  targets: ProductTargetItem[];
  dry_run?: boolean | string;
}

export interface CategoryTargetItem {
  campaign_id: string;
  ad_group_id: string;
  category_id: string;
  bid?: number;
  state?: 'ENABLED' | 'PAUSED';
}

export interface CreateCategoryTargetsRequest {
  marketplace_id: string;
  targets: CategoryTargetItem[];
  dry_run?: boolean | string;
}

export interface ProductTargetingQuery extends PaginationQuery, DateRangeQuery {
  marketplace_id: string;
  campaign_id?: string;
  ad_group_id?: string;
  target_type?: string;
}

// Portfolio campaigns
export interface PortfolioCampaignsQuery {
  marketplace_id: string;
  portfolio_id?: string;
  start_date?: string;
  end_date?: string;
}

// Bid suggestions
export interface BidSuggestionsQuery {
  marketplace_id: string;
  ad_group_id?: string;
  targeting_expression_type?: string;
  targets?: string;
}

// Product analytics
export interface ProductAnalyticsQuery extends PaginationQuery, DateRangeQuery {
  marketplace_id: string;
  profile_id?: string;
  campaign_id?: string;
  asin?: string;
  sku?: string;
  state?: string;
  search?: string;
  ad_group_name?: string;
  campaign_name?: string;
  campaign_status?: string;
  campaign_type?: string;
  is_advertised?: string;
  order_column?: string;
  order_value?: string;
  metric_filter?: string;
}

/**
 * Body of PUT /advertising/product-ads/:id/status — pause or enable one advertised
 * product. The id in the path is Amazon's ad id; the identity fields below are what
 * the local row is filled in with the first time we see that ad, and are optional
 * because Amazon only needs the id.
 */
export interface ProductAdStateUpdateRequest {
  marketplace_id: string;
  state: string;
  profile_id?: string;
  campaign_id?: string;
  ad_group_id?: string;
  asin?: string;
  sku?: string;
}

/**
 * Body of PUT /advertising/product-ads/sku-status — pause or enable every product ad
 * carrying one ASIN, within one marketplace.
 *
 * Scoped to a marketplace because an Advertising credential is per-marketplace; there
 * is no cross-marketplace call to make here even if the ASIN is sold in several.
 */
export interface ProductAdSkuStateUpdateRequest {
  marketplace_id: string;
  asin: string;
  state: string;
  profile_id?: string;
}

// Day-parting
export type DaypartingStatus = 'ACTIVE' | 'INACTIVE';

export interface DaypartingWindowInput {
  day_of_week:    number;
  start_hour:     number;
  end_hour:       number;
  bid_multiplier: number;
  is_active:      boolean;
}

export interface DaypartingScheduleInput {
  marketplace_id: string;
  campaign_id:    string;
  campaign_name?: string;
  timezone:       string;
  status?:        DaypartingStatus;
  windows:        DaypartingWindowInput[];
}

export interface DaypartingScheduleRecord extends DaypartingScheduleInput {
  id:         number;
  created_at: string;
  updated_at: string;
}

export interface DaypartingQuery {
  marketplace_id: string;
  campaign_id?:   string;
  status?:        DaypartingStatus;
}

// Mutation response
export interface MutationResult {
  success:       boolean;
  dry_run:       boolean;
  mode:          ExecutionMode;
  affected_count: number;
  failed_count:  number;
  mutation_id:   string;
  duration_ms:   number | null;
  results: Array<{
    entity_id:   string;
    entity_type: string;
    action:      string;
    status:      'preview' | 'applied' | 'failed';
    error?:      string;
  }>;
}

// ── Wave 9: Observability + Admin DTOs ──────────────────────────────────────

export type HealthState = 'healthy' | 'degraded' | 'unhealthy';

export interface ComponentHealth {
  name:       string;
  state:      HealthState;
  latencyMs?: number;
  message?:   string;
  checkedAt:  string;
}

export interface SystemHealth {
  status:     HealthState;
  uptime:     number;
  components: ComponentHealth[];
  checkedAt:  string;
}

export interface QueueStats {
  name:      string;
  waiting:   number;
  active:    number;
  completed: number;
  failed:    number;
  delayed:   number;
  paused:    number;
}

export interface QueueHealth {
  queues:      QueueStats[];
  stalledJobs: number;
  checkedAt:   string;
}

export interface TraceContext {
  correlationId: string;
  operation:     string;
  startedAt:     number;
  meta:          Record<string, unknown>;
}

export interface TraceResult<T = unknown> {
  correlationId: string;
  operation:     string;
  durationMs:    number;
  success:       boolean;
  result?:       T;
  error?:        string;
}

export type MetricLabel = Record<string, string>;

export interface CounterMetric {
  value:  number;
  labels: MetricLabel;
}

export interface HistogramMetric {
  count:  number;
  sum:    number;
  min:    number;
  max:    number;
  avg:    number;
  labels: MetricLabel;
}

export interface MetricsSnapshot {
  counters:    Record<string, CounterMetric>;
  histograms:  Record<string, HistogramMetric>;
  collectedAt: string;
}

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerStatus {
  name:         string;
  state:        CircuitState;
  failures:     number;
  successes:    number;
  lastFailure?: string;
  nextRetry?:   string;
}

export interface AdminJobReplayRequest {
  queueName:      string;
  jobId:          string;
}

export interface AdminSyncTriggerRequest {
  userId:        number;
  marketplaceId: string;
  dbName:        string;
  syncType:      'campaign' | 'token' | 'report' | 'recommendation' | 'rule';
  profile_id?:   string;   // Advertising-API profile to target (omit = all profiles)
  start_date?:   string;   // YYYY-MM-DD, report date range start (omit = yesterday)
  end_date?:     string;   // YYYY-MM-DD, report date range end   (omit = yesterday)
}

export interface AdminTenantHealth {
  userId:       number;
  dbName:       string;
  dbReachable:  boolean;
  latencyMs?:   number;
  error?:       string;
}

export interface ExecutionDiagnostic {
  jobId:         string;
  queue:         string;
  userId?:       number;
  marketplaceId?: string;
  state:         string;
  attempts:      number;
  durationMs?:   number;
  failReason?:   string;
  createdAt?:    number;
  processedAt?:  number;
  finishedAt?:   number;
}

// ── Wave 10: AI Optimization + Autonomous Recommendation DTOs ────────────────

// Campaign health scoring
export interface CampaignHealthScore {
  campaignId:      string;
  campaignName:    string;
  adType?:         string;
  score:           number;          // 0–100
  status:          HealthStatus;    // excellent / good / warning / critical
  metrics:         KpiSnapshot;
  breakdown: {
    acosScore:     number;
    roasScore:     number;
    ctrScore:      number;
    cvrScore:      number;
    activityScore: number;
  };
  recommendations: GeneratedRecommendation[];
  scoredAt:        string;
}

// Anomaly detection
export type AnomalyType =
  | 'spend_spike'
  | 'roas_drop'
  | 'ctr_anomaly'
  | 'conversion_drop'
  | 'traffic_collapse'
  | 'impression_spike';

export interface Anomaly {
  type:           AnomalyType;
  severity:       RecommendationSeverity;
  confidence:     number;           // 0–1
  campaignId:     string;
  campaignName:   string;
  metric:         string;
  currentValue:   number;
  baselineValue:  number;
  changePercent:  number;
  message:        string;
  detectedAt:     string;
}

export interface AnomalyDetectionResult {
  anomalies:   Anomaly[];
  analyzed:    number;
  period: {
    current:  { start: string; end: string };
    baseline: { start: string; end: string };
  };
  detectedAt: string;
}

// Simulation
export type SimulationType = 'bid_adjustment' | 'budget_change' | 'spend_reallocation';

export interface SimulationInput {
  campaignId:       string;
  campaignName:     string;
  simulationType:   SimulationType;
  currentMetrics:   KpiSnapshot;
  currentBudget?:   number;
  adjustment: {
    bidChangePercent?:    number;
    budgetChangePercent?: number;
    newBudget?:           number;
  };
}

export interface SimulationResult {
  campaignId:          string;
  campaignName:        string;
  simulationType:      SimulationType;
  projectedSpend:      number;
  projectedSales:      number;
  projectedRoas:       number;
  projectedAcos:       number;
  projectedClicks:     number;
  projectedOrders:     number;
  spendDeltaPercent:   number;
  salesDeltaPercent:   number;
  roasDeltaPercent:    number;
  confidence:          number;
  explanation:         string;
  simulatedAt:         string;
}

// ── Wave 9: Campaign Creation Helpers ─────────────────────────────────────────

export interface KeywordTargetingSuggestionsRequest {
  marketplace_id: string;
  ad_group_id?: string;
  asins?: string[];
  recommendation_type?: string;
}

export interface ProductTargetingSuggestionsRequest {
  marketplace_id: string;
  asins?: string[];
  page?: number | string;
  'per-page'?: number | string;
  limit?: number | string;
}

export interface CategoryTargetingSuggestionsRequest {
  marketplace_id: string;
  asins?: string[];
}

export interface BrandListRequest {
  marketplace_id: string;
  keyword?: string;
  page?: number | string;
  pageSize?: number | string;
}

export interface AdGroupListRequest {
  marketplace_id: string;
  campaign_list?: Array<{ campaign_type: string; campaign_id: string }>;
  listing_type?: string;
}

export interface CheckProductByAsinRequest {
  marketplace_id: string;
  asins?: string[];
  product_asins?: string[];
}

export interface NegativeTargetingBrandRequest {
  marketplace_id: string;
  keyword?: string;
  page?: number | string;
  pageSize?: number | string;
}

export interface ProductTargetingByAsinRequest {
  marketplace_id: string;
  asins?: string[];
}

export interface TargetingCategoriesRequest {
  marketplace_id: string;
  asins?: string[];
}

export interface UpdateCampaignFilterRequest {
  campaign_filter: Record<string, unknown>;
}

// ── Wave 9: Portfolio Management ──────────────────────────────────────────────

export interface CreatePortfolioRequest {
  marketplace_id: string;
  name: string;
  state?: string;
  amount?: number;
  start_date?: string;
  end_date?: string;
  currency_code?: string;
  policy?: string;
}

export interface UpdatePortfolioRequest extends CreatePortfolioRequest {
  portfolio_id: string;
}

// ── Wave 9: Report types ──────────────────────────────────────────────────────

export interface ProductReportQuery extends PaginationQuery {
  marketplace_id?: string;
  profile_id?: string;
  item_name?: string;
  asin1?: string;
  seller_sku?: string;
  search?: string;
  no_pagination?: boolean | string;
}

// ── Wave 9: Day-Parting legacy paths ──────────────────────────────────────────

export interface DaypartingKeywordQuery {
  marketplace_id?: string;
  campaign_type?: string;
  campaign_ids?: string;
  ad_group_ids?: string;
  keyword_type?: string;
  keyword?: string;
  type?: string;
  search?: string;
}

export interface DaypartingActionLogsQuery extends PaginationQuery {
  marketplace_id?: string;
  campaign_name?: string;
  start_date?: string;
  end_date?: string;
  // The Action Log modal (client/src/modules/pages/day-parting/lib/action-log-modal.tsx)
  // sends these four. `day_parting_id` is a `day_parting_data.id` — NOT the
  // `day_parting_id` column stored in day_parting_history_logs, which holds an
  // `adv_day_parting.id`. The service resolves one to the other; see
  // getDaypartingActionLogsList.
  day_parting_id?: number | string;
  date?: string;
  search?: string;
  timing?: string;
}

// ── Wave 9: Targeting module ──────────────────────────────────────────────────

export interface TargetingKeywordListQuery extends PaginationQuery {
  marketplace_id?: string;
  profile_id?: string;
  campaign_name?: string;
  campaign_type?: string;
  keyword?: string;
  match_type?: string;
  ad_keyword_status?: string;
  targeting_type?: string;
  start_date?: string;
  end_date?: string;
  order_column?: string;
  order_value?: string;
}

export interface TargetingSearchTermQuery extends PaginationQuery {
  marketplace_id?: string;
  profile_id?: string;
  campaign_name?: string;
  campaign_type?: string;
  campaign_status?: string;
  keyword?: string;
  search_term?: string;
  match_type?: string;
  ad_keyword_status?: string;
  targeting_type?: string;
  portfolio_id?: string;
  start_date?: string;
  end_date?: string;
  order_column?: string;
  order_value?: string;
}

export interface TargetingProductSearchTermQuery extends PaginationQuery {
  marketplace_id?: string;
  profile_id?: string;
  campaign_id?: string;
  asin?: string;
  start_date?: string;
  end_date?: string;
  campaign_type?: string;
  campaign_name?: string;
  campaign_status?: string;
  keyword_type?: string;
  ad_keyword_status?: string;
  search_term?: string;
  order_column?: string;
  order_value?: string;
}

/** GET /targeting/product-audience-list — SP product/auto targets + SD product/audience targets. */
export interface TargetingProductAudienceQuery extends PaginationQuery {
  marketplace_id?: string;
  profile_id?: string;
  start_date?: string;
  end_date?: string;
  campaign_type?: string;
  campaign_name?: string;
  target_type?: string;
  state?: string;
  search?: string;
  order_column?: string;
  order_value?: string;
}

// ── Wave 9: Budget recommended events ────────────────────────────────────────

export interface BudgetRecommendedEventsRequest {
  marketplace_id: string;
  campaign_id: string;
}

// ── Wave 9: Subscription extras ──────────────────────────────────────────────

/**
 * Subscription details in the legacy (PHP server) shape the React client
 * consumes: top-level has_active_plan / next_billing_date / user_data plus a
 * nested subscription_details block.
 */
/** Why a subscription cannot be paused right now; null when it can. */
export type PauseIneligibleReason =
  | 'no_subscription'
  | 'managed'
  | 'not_monthly'
  | 'not_paid'
  | 'already_paused'
  | 'limit_reached';

export interface PauseState {
  /** Unix seconds the current pause ends; null when not paused. */
  paused_until: number | null;
  can_pause: boolean;
  pauses_remaining: number;
  reason: PauseIneligibleReason | null;
}

export interface SubscriptionDetailsResult {
  has_active_plan: boolean;
  pause: PauseState;
  /** Stable tier key ('starter' | 'growth' | …), null when there is no plan. */
  plan_key: PlanName | null;
  /**
   * True when the subscription sits on a price that is no longer sold (the
   * retired Pro / Management packages). Such an account keeps working, but the
   * UI prompts it to move to one of the current packages — otherwise it would
   * renew onto a product we no longer offer.
   */
  is_legacy_plan: boolean;
  /**
   * Whether Stripe has a card it can charge. False during a no-card trial —
   * the signal the UI uses to prompt for one before access pauses.
   */
  has_payment_method: boolean;
  /** The card Stripe would charge, for display (brand, last 4, expiry); null when none. */
  payment_card: { brand: string; last4: string; exp_month: number | null; exp_year: number | null } | null;
  plan_id: string | null;
  plan_name: string | null;
  description: string | null;
  status: SubscriptionStatus | null;
  price: string | null;
  amount: number | null;
  currency: string | null;
  billing_interval: string | null;
  next_billing_date: string | null;
  cancel_at_period_end: boolean;
  user_data: Record<string, unknown> | null;
  subscription_details: {
    id: string;
    stripe_subscription_id: string;
    status: SubscriptionStatus;
    billing_interval: string | null;
    current_period_start: number | null;
    current_period_end: number | null;
    trial_start: number | null;
    trial_end: number | null;
    canceled_at: number | null;
    cancel_at_period_end: boolean;
    amount: number | null;
    currency: string | null;
  } | null;
}

export interface ChangePlanRequest {
  price_id?: string;
  /** Client (React) field name for price_id */
  new_plan_id?: string;
  billing_interval?: string;
  prorate?: boolean;
}

export interface SelectPlanRequest {
  price_id?: string;
  /** Client (React) field name for price_id */
  plan_id?: string;
  /** Sent by the client; ignored — trial days are resolved from the env plan */
  trial_days?: number;
  success_url?: string;
  cancel_url?: string;
  offer_code?: string | null;
}

// AI recommendations
export type AiRecommendationType =
  | 'bid_optimization'
  | 'budget_optimization'
  | 'targeting_expansion'
  | 'keyword_harvest'
  | 'negative_keyword'
  | 'campaign_structure'
  | 'bid_strategy_change'
  | 'dayparting_suggestion';

export interface AiRecommendation {
  id:                  string;
  type:                AiRecommendationType;
  title:               string;
  description:         string;
  reasoning:           string;
  confidence:          number;       // 0–1
  priority:            number;       // 1=highest
  severity:            RecommendationSeverity;
  campaignId?:         string;
  campaignName?:       string;
  affectedCampaigns?:  string[];
  projectedImpact: {
    spendChange?:  number;
    roasChange?:   number;
    salesChange?:  number;
    acosChange?:   number;
  };
  suggestedAction:     string;
  supportingMetrics?:  Partial<KpiSnapshot>;
  source:              'ai' | 'rule_based';
  generatedAt:         string;
}

// Strategic insight
export interface StrategicInsight {
  type:               string;
  title:              string;
  summary:            string;
  details:            string;
  recommendations:    string[];
  affectedCampaigns:  string[];
  priority:           number;
  generatedAt:        string;
}

// Trend prediction
export interface KpiTrendPoint {
  date:        string;
  value:       number;
  isProjected: boolean;
}

export interface KpiTrendPrediction {
  campaignId:    string;
  metric:        string;
  history:       KpiTrendPoint[];
  prediction:    KpiTrendPoint[];
  trend:         'improving' | 'stable' | 'declining';
  confidence:    number;
  generatedAt:   string;
}

// AI provider types
export interface AiMessage {
  role:    'user' | 'assistant';
  content: string;
}

export interface AiCompletionOptions {
  maxTokens?:   number;
  temperature?: number;
  systemPrompt?: string;
  /**
   * Enforced structured output. When set, the provider constrains the reply to this
   * JSON Schema instead of merely asking for JSON in the system prompt, so a malformed
   * response becomes impossible rather than unlikely. Callers that omit it are unaffected.
   */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
}

export interface AiCompletionResult {
  content:   string;
  model:     string;
  usage?: {
    inputTokens:  number;
    outputTokens: number;
  };
  durationMs: number;
}

// Optimization history record (stored in recommendation_alerts_history)
export interface OptimizationRecord {
  id:            number;
  campaignId?:   string;
  campaignName?: string;
  marketplaceId: string;
  type:          string;
  message:       string;
  meta?:         Record<string, unknown>;
  createdAt:     string;
}

// AI optimization context passed to prompt builder
export interface OptimizationContext {
  dateRange: { start: string; end: string };
  campaigns: Array<{
    campaignId:   string;
    campaignName: string;
    adType?:      string;
    metrics:      KpiSnapshot;
    score?:       number;
    anomalies?:   Anomaly[];
  }>;
  accountMetrics?: KpiSnapshot;
}
