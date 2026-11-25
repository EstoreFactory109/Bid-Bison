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
 * The per-keyword caps a stock rule's PERCENT bands ("75% of the bid", utils/stock-rule.util.ts)
 * put on the Sponsored Products keywords and targets advertising a low-stock product. Amount
 * bands stay per ad group in `stock_bid_caps`; a percent of the bid differs per keyword, so it
 * is kept per keyword here.
 *
 * The amount is LOCKED when the product enters the band (`lockPctCap`) and kept, with the bid
 * it was taken of (`base_bid`), until the product leaves it: the guard re-writes the same row
 * every run, so the cap never steps down. Moving to another percent band locks a new amount from
 * the same `base_bid`. Out of every band (or into an amount band) the rows are removed.
 *
 * Read beside `stock_bid_caps` by every bid sender (capBidsForAmazon, maxBidResolver with a
 * keyword id) and lowered to by maxBidService.enforceStockCaps. A row counts only while fresh
 * (STOCK_CAP_FRESH_DAYS), like stock_bid_caps; an older row still keeps its lock for the guard.
 *
 * UNITS: bids in the MARKETPLACE'S currency. `bid_pct` 1 to 100. `days_of_cover` NULL =
 * unlimited cover. `locked_at` / `updated_at` unix SECONDS.
 */
export const stockBidPctCaps = mysqlTable(
  'stock_bid_pct_caps',
  {
    id:             int('id').primaryKey().autoincrement(),
    marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),
    /** master_rule_data.id of the stock rule. */
    rule_id:        int('rule_id').notNull(),
    asin:           varchar('asin', { length: 20 }).notNull(),
    campaign_id:    varchar('campaign_id', { length: 50 }),
    ad_group_id:    varchar('ad_group_id', { length: 50 }).notNull(),
    /** all_targeting_list.keyword_id (keyword or target). */
    keyword_id:     varchar('keyword_id', { length: 50 }).notNull(),
    /** The band the amount was locked in: where it starts, and its percent. */
    band_min_days:  float('band_min_days').notNull(),
    bid_pct:        float('bid_pct').notNull(),
    base_bid:       float('base_bid').notNull(),
    max_bid:        float('max_bid').notNull(),
    days_of_cover:  float('days_of_cover'),
    locked_at:      bigint('locked_at', { mode: 'number' }).notNull(),
    updated_at:     bigint('updated_at', { mode: 'number' }).notNull(),
    /**
     * Set when the product left its percent band: the row caps nothing any more, but keeps
     * `base_bid`, so entering a band again takes the percent of the bid before the first cut,
     * not of the already lowered bid (cover hovering on a band edge used to step the bid down
     * on every re-entry). Removed STOCK_PCT_BASE_KEEP_DAYS after it was lifted.
     */
    lifted_at:      bigint('lifted_at', { mode: 'number' }),
  },
  (table) => [
    uniqueIndex('udx_stock_bid_pct_caps_rule_asin_kw').on(table.marketplace_id, table.rule_id, table.asin, table.keyword_id),
    index('idx_stock_bid_pct_caps_mkt_kw').on(table.marketplace_id, table.keyword_id),
  ],
);
