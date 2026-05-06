import {
  bigint,
  char,
  int,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';

export const advertisingNegativeProductTargeting = mysqlTable(
  'advertising_negative_product_targeting',
  {
    id: int('id').primaryKey().autoincrement(),
    advertising_type: varchar('advertising_type', { length: 50 }),
    campaign_id: varchar('campaign_id', { length: 100 }),
    ad_group_id: varchar('ad_group_id', { length: 100 }),
    target_id: varchar('target_id', { length: 100 }),
    expression_type: varchar('expression_type', { length: 100 }),
    expression_value: varchar('expression_value', { length: 100 }),
    resolved_expression_type: varchar('resolved_expression_type', { length: 100 }),
    resolved_expression_value: varchar('resolved_expression_value', { length: 100 }),
    state: varchar('state', { length: 50 }),
    marketplace_name: varchar('marketplace_name', { length: 50 }),
    ad_group_table_id: bigint('ad_group_table_id', { mode: 'number' }),
    campaigns_table_id: bigint('campaigns_table_id', { mode: 'number' }),
    marketplace_id: varchar('marketplace_id', { length: 50 }),
    status: int('status').default(0),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
);
