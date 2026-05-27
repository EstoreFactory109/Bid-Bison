import {
  bigint,
  char,
  float,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const keywordUpdateLog = mysqlTable(
  'keyword_update_log',
  {
    id: int('id').primaryKey().autoincrement(),
    advertising_type: varchar('advertising_type', { length: 100 }),
    campaign_id: varchar('campaign_id', { length: 255 }),
    ad_group_id: varchar('ad_group_id', { length: 255 }),
    keyword: varchar('keyword', { length: 255 }),
    keyword_id: varchar('keyword_id', { length: 255 }),
    keyword_bid: float('keyword_bid').default(0),
    keyword_status: varchar('keyword_status', { length: 255 }),
    note: text('note'),
    marketplace: varchar('marketplace', { length: 100 }),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    status: int('status').default(0),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
);
