import {
  bigint,
  float,
  index,
  int,
  mysqlTable,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

/**
 * The bid caps a stock rule's "max bid by days of stock" bands put on the Sponsored Products
 * ad groups advertising a product (utils/stock-rule.util.ts). Written by the inventory guard
 * on every live run: a product inside a band gets one row per SP ad group that advertises it,
 * a product out of every band has its rows removed (the cap lifts; bids are not raised back).
 *
 * Read by every bid sender (repositories/stock-bid-cap.repository.ts, through
 * capBidsForAmazon and maxBidResolver), so no path sends a bid above it. A row counts only
 * while it is fresh (STOCK_CAP_FRESH_DAYS): a rule switched off or deleted stops capping by
 * itself after that, with no clean-up needed.
 *
 * UNITS: `max_bid` is the MARKETPLACE'S currency. `days_of_cover` NULL = unlimited cover.
 * `updated_at` is unix SECONDS.
 */
export const stockBidCaps = mysqlTable(
  'stock_bid_caps',
  {
    id:             int('id').primaryKey().autoincrement(),
    marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),
    /** master_rule_data.id of the stock rule. */
    rule_id:        int('rule_id').notNull(),
    asin:           varchar('asin', { length: 20 }).notNull(),
    campaign_id:    varchar('campaign_id', { length: 50 }),
    ad_group_id:    varchar('ad_group_id', { length: 50 }).notNull(),
    max_bid:        float('max_bid').notNull(),
    days_of_cover:  float('days_of_cover'),
    updated_at:     bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('udx_stock_bid_caps_rule_asin_group').on(table.marketplace_id, table.rule_id, table.asin, table.ad_group_id),
    index('idx_stock_bid_caps_mkt_group').on(table.marketplace_id, table.ad_group_id),
  ],
);
