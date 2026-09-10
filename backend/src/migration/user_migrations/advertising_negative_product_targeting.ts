import {
  bigint,
  index,
  int,
  mysqlTable,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

// Negative product / brand targets that exist on Amazon for this tenant.
//
// The negative-target twin of advertising_negative_keywords — same contract: Amazon is the
// source of truth, negative-sync.worker.ts upserts the live set keyed on the Amazon-issued
// target_id, `level` says whether the row came from /sp/negativeTargets (ad group) or
// /sp/campaignNegativeTargets (campaign), and `deleted_at` is stamped only after Amazon
// confirms the removal.
export const advertisingNegativeProductTargeting = mysqlTable(
  'advertising_negative_product_targeting',
  {
    id: int('id').primaryKey().autoincrement(),
    advertising_type: varchar('advertising_type', { length: 50 }),
    // 'AD_GROUP' | 'CAMPAIGN' — which Amazon resource this row came from.
    level: varchar('level', { length: 20 }),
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
    profile_id: varchar('profile_id', { length: 50 }),
    status: int('status').default(0),
    last_synced_at: bigint('last_synced_at', { mode: 'number' }),
    deleted_at: bigint('deleted_at', { mode: 'number' }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    uniqueIndex('uq_neg_target_identity').on(table.marketplace_id, table.target_id),
    index('idx-neg_tg_campaign_id').on(table.campaign_id),
    index('idx-neg_tg_ad_group_id').on(table.ad_group_id),
    index('idx-neg_tg_deleted_at').on(table.deleted_at),
    index('idx-neg_tg_marketplace_id').on(table.marketplace_id),
  ],
);
