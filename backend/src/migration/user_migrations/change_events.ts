import {
  bigint,
  index,
  int,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';

/**
 * Every change made to the seller's ads, one row per change — the History page.
 *
 * Append-only and KEPT FOREVER: log-retention.service.ts must never purge this table. That
 * is the whole point of it existing beside `adv_applied_rule_logs`, which is purged after
 * sixty days and only ever held what automation did, never what the seller did by hand.
 *
 * One row = one field of one thing changing once. An undo is not an edit of the original
 * row: it is a NEW row (values swapped, `undo_of_id` set), and the original is stamped
 * `status = 'undone'` / `undone_by_id`. So the history reads top to bottom as it happened.
 *
 * Only changes Amazon ACCEPTED are written. A preview changed nothing, and a refused change
 * did not happen — showing either would let a seller "undo" a thing that never occurred.
 *
 * UNITS: bids and budgets are the MARKETPLACE'S currency, stored as text so one column can
 * also carry a state (`ENABLED` / `PAUSED`) or a name. `created_at` is unix SECONDS.
 */
export const changeEvents = mysqlTable(
  'change_events',
  {
    id:             int('id').primaryKey().autoincrement(),
    marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),

    /** SP | SB | SD — decides which Amazon API an undo goes through. */
    ad_type:      varchar('ad_type', { length: 4 }),
    /**
     * keyword | target | negative_keyword | negative_target | campaign | ad_group |
     * portfolio | product_ad | schedule
     */
    entity_type:  varchar('entity_type', { length: 24 }).notNull(),
    /** Amazon's id for it. Empty only for old records copied from the purged-log era. */
    entity_id:    varchar('entity_id', { length: 64 }),
    /** What the seller calls it: keyword text, target expression, campaign name, ASIN. */
    entity_label: varchar('entity_label', { length: 255 }),
    match_type:   varchar('match_type', { length: 50 }),

    campaign_id:   varchar('campaign_id',   { length: 50 }),
    campaign_name: varchar('campaign_name', { length: 255 }),
    ad_group_id:   varchar('ad_group_id',   { length: 50 }),
    ad_group_name: varchar('ad_group_name', { length: 255 }),

    /** bid | budget | state | created | removed | schedule */
    field:     varchar('field', { length: 24 }).notNull(),
    old_value: varchar('old_value', { length: 255 }),
    new_value: varchar('new_value', { length: 255 }),

    /** you | rule | autopilot | stock_guard | harvest | dayparting | max_bid | old_record */
    source:      varchar('source', { length: 20 }).notNull(),
    /** The rule (master_rule_data.id) or schedule that made it, when there is one. */
    source_id:   int('source_id'),
    source_name: varchar('source_name', { length: 255 }),

    /** done | undone */
    status:       varchar('status', { length: 12 }).notNull().default('done'),
    /** On an undo row: the change it reversed. */
    undo_of_id:   int('undo_of_id'),
    /** On an undone row: the undo row that reversed it. */
    undone_by_id: int('undone_by_id'),
    undone_at:    bigint('undone_at', { mode: 'number' }),
    /** 1 = copied from the old automation log (backfillChangeEventsFromLogs), 0 = recorded live. */
    imported:     int('imported').notNull().default(0),

    created_at: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    // The page: one marketplace, newest first.
    index('idx-change_events-mkt_created').on(table.marketplace_id, table.created_at),
    // The undo safety check: "has this exact thing changed again since?"
    index('idx-change_events-entity').on(table.entity_type, table.entity_id, table.field, table.created_at),
  ],
);
