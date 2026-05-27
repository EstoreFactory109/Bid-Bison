import {
  bigint,
  char,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const advertisingProductAds = mysqlTable(
  'advertising_product_ads',
  {
    id: int('id').primaryKey().autoincrement(),
    advertising_type: varchar('advertising_type', { length: 50 }),
    campaign_id: varchar('campaign_id', { length: 100 }),
    ad_group_id: varchar('ad_group_id', { length: 100 }),
    product_ad_id: varchar('product_ad_id', { length: 100 }),
    product_ads_state: varchar('product_ads_state', { length: 50 }),
    sku: varchar('sku', { length: 150 }),
    asin: varchar('asin', { length: 50 }),
    product_title: text('product_title'),
    marketplace_name: varchar('marketplace_name', { length: 50 }),
    ad_group_table_id: bigint('ad_group_table_id', { mode: 'number' }),
    campaigns_table_id: bigint('campaigns_table_id', { mode: 'number' }),
    marketplace_id: varchar('marketplace_id', { length: 50 }),
    status: int('status').default(0),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
);
