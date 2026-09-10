import {
  bigint,
  float,
  index,
  int,
  mysqlTable,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

// Negative keywords that exist on Amazon for this tenant.
//
// Amazon is the source of truth: negative-sync.worker.ts pulls the live set (with the
// Amazon-issued keyword_id, which is the only thing a delete can be addressed by) and
// upserts it here. `level` separates the two Amazon resources that both land in this
// table — ad-group negatives (/sp/negativeKeywords) and campaign negatives
// (/sp/campaignNegativeKeywords) — because deleting one uses a different endpoint
// than the other.
//
// Deletes are soft: `deleted_at` is stamped only after Amazon confirms the removal, so a
// row that is gone here is genuinely gone there. `last_synced_at` carries the timestamp of
// the sync run that last saw the row, which is how the worker detects negatives removed
// outside Bid-Bison (Seller Central) and soft-deletes them too.
export const advertisingNegativeKeywords = mysqlTable(
  'advertising_negative_keywords',
  {
    id: int('id').primaryKey().autoincrement(),
    advertising_type: varchar('advertising_type', { length: 100 }),
    // 'AD_GROUP' | 'CAMPAIGN' — which Amazon resource this row came from.
    level: varchar('level', { length: 20 }),
    campaign_id: varchar('campaign_id', { length: 100 }),
    ad_group_id: varchar('ad_group_id', { length: 100 }),
    target_id: varchar('target_id', { length: 100 }),
    keyword_id: varchar('keyword_id', { length: 100 }),
    keyword_text: varchar('keyword_text', { length: 200 }),
    keyword_index: varchar('keyword_index', { length: 50 }),
    match_type: varchar('match_type', { length: 50 }),
    bid: float('bid'),
    native_language_locate: varchar('native_language_locate', { length: 50 }),
    native_language_keyword_text: varchar('native_language_keyword_text', { length: 200 }),
    search_term_impression_rank: float('search_term_impression_rank'),
    search_term_impression_share: float('search_term_impression_share'),
    state: varchar('state', { length: 50 }),
    targeting_type: varchar('targeting_type', { length: 50 }),
    campaigns_table_id: int('campaigns_table_id'),
    ad_group_table_id: int('ad_group_table_id'),
    marketplace_id: varchar('marketplace_id', { length: 50 }),
    marketplace_name: varchar('marketplace_name', { length: 50 }),
    profile_id: varchar('profile_id', { length: 50 }),
    status: int('status').default(0),
    last_synced_at: bigint('last_synced_at', { mode: 'number' }),
    deleted_at: bigint('deleted_at', { mode: 'number' }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    // The identity the sync upsert matches on. Without it the INSERT ... ON DUPLICATE KEY
    // UPDATE degrades to a plain INSERT and every sync run would duplicate the whole table.
    uniqueIndex('uq_neg_keyword_identity').on(table.marketplace_id, table.keyword_id),
    index('idx-neg_kw_campaign_id').on(table.campaign_id),
    index('idx-neg_kw_ad_group_id').on(table.ad_group_id),
    index('idx-neg_kw_deleted_at').on(table.deleted_at),
    index('idx-neg_kw_marketplace_id').on(table.marketplace_id),
  ],
);
