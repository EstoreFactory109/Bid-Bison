import {
  bigint,
  char,
  index,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const dayPartingCampaign = mysqlTable(
  'day_parting_campaign',
  {
    id: int('id').primaryKey().autoincrement(),
    day_parting_id: int('day_parting_id').default(0),
    campaign_type: varchar('campaign_type', { length: 100 }),
    campaign_name: varchar('campaign_name', { length: 255 }),
    campaign_id: varchar('campaign_id', { length: 100 }),
    ad_group_id: text('ad_group_id'),
    keyword_type: text('keyword_type'),
    keyword: text('keyword'),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    marketplace: varchar('marketplace', { length: 100 }),
    region: varchar('region', { length: 100 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    status: int('status').default(0),
  },
  (table) => [
    index('idx-day_parting_campaign-day_parting_id').on(table.day_parting_id),
    index('idx-day_parting_campaign-campaign_id').on(table.campaign_id),
    index('idx-day_parting_campaign-marketplace_id').on(table.marketplace_id),
  ],
);
