import {
  bigint,
  date,
  float,
  index,
  int,
  mysqlTable,
  text,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

/**
 * Per-ASIN memory for the inventory guard — the rule that pauses a product's ads
 * when its days of stock cover run low and re-enables them once it is restocked.
 *
 * Three things cannot be derived from anywhere else, which is why this table exists:
 *
 *  1. WHICH ADS WE PAUSED. `paused_ads` is the only record of it. Resume
 *     re-enables exactly these ids and nothing else, so an ad the seller paused
 *     deliberately — wrong price, bad image, a product being retired — is never
 *     switched back on by us. Deriving "should be enabled" from stock alone would
 *     override the seller's own decisions on every product that happens to be in
 *     stock.
 *
 *     It also has to be self-contained, because a paused ad serves no impressions
 *     and so stops appearing in sp_advertised_product_report altogether. An ASIN
 *     discovered only from that report would vanish from the sweep the day after
 *     it was paused and never be resumed. Each entry therefore carries the
 *     campaign and ad group names too, so the resume log reads properly without
 *     needing a report row that no longer exists.
 *
 *  2. THE STREAK. The seller sets two levels — one to pause at, a higher one to
 *     resume at — and pausing additionally requires the pause condition to match
 *     on two consecutive days, so one unusually large order cannot pull a
 *     product's ads. Yesterday's verdict has to survive somewhere between daily
 *     runs. (Resuming has no such wait — see inventory-guard.util.ts for why.)
 *
 *  3. WHICH DAYS WERE OUR FAULT. `paused_dates` lists the days this guard held
 *     the ads off. Those days sell little BECAUSE the ads were off, so counting
 *     them as demand would make the product look slower every day it stayed
 *     paused — and a slower product looks like it has MORE days of cover, which
 *     would delay the next pause. Self-reinforcing error, removed by excluding
 *     the days we caused.
 *
 * `last_eval_date` makes a run idempotent: a second evaluation on the same day
 * (a manual "Run now" after the scheduled sweep, or a duplicated repeatable) must
 * not advance the streak twice and pause a day early.
 *
 * The computed figures (`stock_qty`, `avg_daily_units`, `valid_days`,
 * `days_remaining`) are stored for diagnosis, not for the decision — every run
 * recomputes them from the reports. They are what lets someone answer "why did
 * this pause?" a week later.
 */
export const advInventoryGuardState = mysqlTable(
  'adv_inventory_guard_state',
  {
    id:                     int('id').primaryKey().autoincrement(),
    rule_id:                int('rule_id').notNull(),
    master_rule_id:         int('master_rule_id'),
    marketplace_id:         varchar('marketplace_id', { length: 50 }).notNull(),
    asin:                   varchar('asin', { length: 50 }).notNull(),
    /** Last seen SKU for this ASIN — informational, for support lookups. */
    sku:                    varchar('sku', { length: 150 }),

    /**
     * Consecutive days the seller's pause condition has matched. Only ever an input
     * to the transition INTO a pause, so while a product is paused it just tracks
     * whether that condition still holds (held at the streak length) or has cleared
     * (0, meaning the product is now waiting on the resume level).
     */
    consecutive_below_days: int('consecutive_below_days').default(0),
    /** Idempotency stamp: the last date this ASIN was evaluated. */
    last_eval_date:         date('last_eval_date', { mode: 'string' }),

    /** Inputs behind the most recent verdict. NULL days_remaining means unknown or unlimited. */
    stock_qty:              int('stock_qty'),
    avg_daily_units:        float('avg_daily_units'),
    valid_days:             int('valid_days'),
    days_remaining:         float('days_remaining'),

    /** 1 while THIS rule has the product's ads paused. */
    is_paused:              int('is_paused').default(0),
    paused_at:              bigint('paused_at', { mode: 'number' }),
    resumed_at:             bigint('resumed_at', { mode: 'number' }),
    /**
     * JSON array of the SP product ads this rule paused — the only ads resume may
     * touch. Entries are `{adId, campaignId, campaignName, adGroupId, adGroupName}`
     * so a resume can be logged in full without re-reading a report.
     */
    paused_ads:             text('paused_ads'),
    /** JSON array of YYYY-MM-DD dates this rule held the ads paused, newest last, trimmed. */
    paused_dates:           text('paused_dates'),

    created_at:             bigint('created_at', { mode: 'number' }),
    updated_at:             bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    // One row per rule per ASIN per marketplace. Makes the daily write an upsert
    // and stops a duplicated job from creating a second, divergent streak.
    uniqueIndex('udx_aigs_rule_marketplace_asin')
      .on(table.rule_id, table.marketplace_id, table.asin),
    // The daily sweep loads every row for one rule+marketplace at once.
    index('idx-aigs-rule_marketplace').on(table.rule_id, table.marketplace_id),
    // "Which products are currently paused for stock?" across rules.
    index('idx-aigs-marketplace_paused').on(table.marketplace_id, table.is_paused),
  ],
);
