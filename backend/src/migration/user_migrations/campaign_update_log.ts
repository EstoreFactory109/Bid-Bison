import {
  bigint,
  char,
  float,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const campaignUpdateLog = mysqlTable(
  'campaign_update_log',
  {
    id: int('id').primaryKey().autoincrement(),
    campaign_id: varchar('campaign_id', { length: 200 }),
    campaign_name: varchar('campaign_name', { length: 255 }),
    ad_group_id: varchar('ad_group_id', { length: 50 }),
    ad_group_name: varchar('ad_group_name', { length: 100 }),
    old_bid: varchar('old_bid', { length: 100 }),
    new_bid: varchar('new_bid', { length: 100 }),
    update_type: varchar('update_type', { length: 100 }),
    advertising_type: varchar('advertising_type', { length: 100 }),
    old_budget: float('old_budget').default(0),
    new_budget: float('new_budget').default(0),
    message: text('message'),
    remark: text('remark'),
    marketplace: varchar('marketplace', { length: 100 }),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    status: int('status').default(0),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
);
