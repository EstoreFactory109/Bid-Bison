import {
  bigint,
  char,
  date,
  float,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const allCampaignList = mysqlTable(
  'all_campaign_list',
  {
    id: int('id').primaryKey().autoincrement(),
    ad_type: varchar('ad_type', { length: 100 }),
    campaign_id: varchar('campaign_id', { length: 100 }),
    portfolio_id: varchar('portfolio_id', { length: 100 }),
    campaign_name: varchar('campaign_name', { length: 150 }),
    start_date: date('start_date', { mode: 'string' }),
    end_date: date('end_date', { mode: 'string' }),
    state: varchar('state', { length: 30 }),
    delivery_status: varchar('delivery_status', { length: 30 }),
    bid_strategy: varchar('bid_strategy', { length: 100 }),
    placement_bid_adjustments: text('placement_bid_adjustments'),
    recurrence_time_period: varchar('recurrence_time_period', { length: 50 }),
    budget_type: varchar('budget_type', { length: 50 }),
    budget_amount: float('budget_amount'),
    budget_currency: varchar('budget_currency', { length: 20 }),
    targeting_settings: varchar('targeting_settings', { length: 50 }),
    // SB / SD: Amazon's costType (cpc / vcpm), from campaign-sync. The reports never carry it.
    cost_type: varchar('cost_type', { length: 20 }),
    top_of_search_placement: float('top_of_search_placement').default(0),
    product_pages_placement: float('product_pages_placement').default(0),
    rest_of_search_placement: float('rest_of_search_placement').default(0),
    // When campaign-sync last read the three placement percentages from Amazon (SP). The
    // columns default to 0, so before this is set a 0 means "never read", not 0%.
    placements_synced_at: bigint('placements_synced_at', { mode: 'number' }),
    // SP: Amazon's `offAmazonSettings` as campaign-sync last read it (JSON text; '{}' = Amazon's
    // default "Increase reach"). NULL = never read. See utils/off-amazon.util.ts.
    off_amazon_settings: text('off_amazon_settings'),
    bidding_strategy_type: varchar('bidding_strategy_type', { length: 100 }),
    creation_date_time: varchar('creation_date_time', { length: 50 }),
    last_updated_date_time: varchar('last_updated_date_time', { length: 50 }),
    marketplace: varchar('marketplace', { length: 100 }),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    profile_id: varchar('profile_id', { length: 100 }),
    action: varchar('action', { length: 100 }),
    action_value: varchar('action_value', { length: 100 }),
    action_extra_value: varchar('action_extra_value', { length: 100 }),
    status: int('status').default(1),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
);
