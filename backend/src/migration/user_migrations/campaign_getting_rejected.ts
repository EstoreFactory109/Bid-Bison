import {
  bigint,
  char,
  index,
  int,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';

export const campaignGettingRejected = mysqlTable(
  'campaign_getting_rejected',
  {
    id: int('id').primaryKey().autoincrement(),
    advertising_type: varchar('advertising_type', { length: 50 }),
    campaign_id: varchar('campaign_id', { length: 50 }),
    campaign_name: varchar('campaign_name', { length: 255 }),
    ad_group_id: varchar('ad_group_id', { length: 50 }),
    serving_status: varchar('serving_status', { length: 50 }),
    state: varchar('state', { length: 50 }),
    creation_date: bigint('creation_date', { mode: 'number' }),
    last_updated_date: bigint('last_updated_date', { mode: 'number' }),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    marketplace: varchar('marketplace', { length: 100 }),
    region: varchar('region', { length: 100 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    status: int('status').default(0),
  },
  (table) => [
    index('idx-advertising_type').on(table.advertising_type),
    index('idx-campaign_id').on(table.campaign_id),
    index('idx-campaign_name').on(table.campaign_name),
    index('idx-ad_group_id').on(table.ad_group_id),
    index('idx-serving_status').on(table.serving_status),
    index('idx-marketplace_id').on(table.marketplace_id),
  ],
);
