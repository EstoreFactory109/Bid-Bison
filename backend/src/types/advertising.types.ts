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
