import {
  bigint,
  char,
  decimal,
  float,
  int,
  mysqlTable,
  text,
  tinyint,
  varchar,
} from 'drizzle-orm/mysql-core';

export const advertisingCampaignAdGroups = mysqlTable(
  'advertising_campaign_ad_groups',
  {
    id: int('id').primaryKey().autoincrement(),
    advertising_type: varchar('advertising_type', { length: 50 }),
    campaign_id: varchar('campaign_id', { length: 100 }),
    ad_group_name: varchar('ad_group_name', { length: 150 }),
    ad_group_id: varchar('ad_group_id', { length: 100 }),
    ad_group_state: varchar('ad_group_state', { length: 50 }),
    default_bid: float('default_bid').default(0),
    targeting_type: varchar('targeting_type', { length: 50 }),
    marketplace_name: varchar('marketplace_name', { length: 50 }),
    campaigns_table_id: bigint('campaigns_table_id', { mode: 'number' }),
    marketplace_id: varchar('marketplace_id', { length: 50 }),
    note: text('note'),
    status: int('status').default(0),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    // SD only: the ad group has an Amazon optimization rule (cost control) on, so Amazon sets
    // its targets' bids and refuses any bid update (utils/sd-bid-control.util.ts).
    amazon_controls_bid: tinyint('amazon_controls_bid').default(0),
    goal_cpc: decimal('goal_cpc', { precision: 10, scale: 4 }),
    bid_control_checked_at: int('bid_control_checked_at'),
  },
);
