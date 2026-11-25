import {
  bigint,
  float,
  int,
  mysqlTable,
  tinyint,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

/**
 * The seller's hard maximum bid per ad type, per marketplace. Every bid Bid Bison sends to
 * Amazon (manual edits, bulk edits, rules, AI strategies, Autopilot, day-parting, undo,
 * B Mate, new keywords and targets) is held at or under it; see utils/max-bid.util.ts and
 * repositories/max-bid.repository.ts.
 *
 * UNITS: `max_bid` is the MARKETPLACE'S currency (0.25 = 25p on amazon.co.uk), a CPC bid.
 * vCPM campaigns (SB/SD) are never capped: their bids are per thousand impressions.
 *
 * `lower_existing` = 1: bids already above the max (set before it existed, or in the
 * Amazon console) are lowered to it on save and after every daily bid sync.
 *
 * One row per marketplace and ad type. No row, or `max_bid` NULL, means no limit.
 */
export const accountMaxBids = mysqlTable(
  'account_max_bids',
  {
    id:             int('id').primaryKey().autoincrement(),
    marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),
    // SP | SB | SD
    ad_type:        varchar('ad_type', { length: 4 }).notNull(),
    max_bid:        float('max_bid'),
    // Further account limits, same row: the highest placement increase (%, SP only) and the
    // highest daily campaign budget (marketplace currency). NULL = no limit.
    max_placement_pct: float('max_placement_pct'),
    max_daily_budget:  float('max_daily_budget'),
    lower_existing: tinyint('lower_existing').default(0),
    // 1 = with lower_existing, a keyword above the max that sells at or under its target ACoS
    // keeps its bid (ad expert, Nov 2026); unprofitable ones come down 10% a day towards the max.
    keep_winners:   tinyint('keep_winners').default(0),
    updated_by:     bigint('updated_by', { mode: 'number' }),
    updated_at:     bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    uniqueIndex('udx_account_max_bids_mkt_type').on(table.marketplace_id, table.ad_type),
  ],
);
