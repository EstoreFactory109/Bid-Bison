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
 * What a thing was worth BEFORE any automation of ours touched it.
 *
 * Undo is the reason this table exists, and it is the reason it cannot be derived from
 * `adv_applied_rule_logs`. The seller's ask is "put it back to how it was", meaning the
 * value from before the very first automated change — not one step back. The logs hold
 * exactly that in the oldest row's `old_bid`, and that row is deleted after sixty days
 * (log-retention.service.ts). An account automated for three months would therefore undo
 * to a bid that automation itself had already written, and call it the original.
 *
 * `day_parting_bid_state.original_bid` is the same idea, arrived at the same way, and that
 * table stays the baseline for day-parting — this one covers everything else, so the two
 * never disagree about one entity.
 *
 * WRITE-ONCE. Every writer uses `INSERT IGNORE` against the unique key below, so the first
 * row for an entity is the only row it ever has. Nothing in the codebase UPDATEs these
 * columns, and nothing should: the second write is always a value automation produced.
 *
 * Only real, accepted changes are recorded — a dry-run preview changed nothing, so it has
 * no baseline to capture, and recording one would pin "original" to a bid the seller never
 * actually had replaced.
 *
 * UNITS: original_bid / original_budget are the MARKETPLACE'S currency, never converted.
 */
export const automationBaseline = mysqlTable(
  'automation_baseline',
  {
    id:             int('id').primaryKey().autoincrement(),
    marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),
    /**
     * What kind of thing this is, which decides how it gets restored:
     * `keyword` / `target` → bid APIs · `campaign_budget` / `portfolio_budget` → budget APIs
     * · `campaign_state` / `product_ad_state` → state APIs.
     */
    entity_type:    varchar('entity_type', { length: 24 }).notNull(),
    /** Amazon's id for it — keyword id, target id, campaign id, portfolio id, ad id. */
    entity_id:      varchar('entity_id', { length: 64 }).notNull(),

    original_bid:    float('original_bid'),
    original_budget: float('original_budget'),
    original_state:  varchar('original_state', { length: 20 }),

    // Context, so an undo confirmation can name what it is about to change without
    // joining back to tables whose rows may since have been deleted.
    campaign_id:   varchar('campaign_id',   { length: 50 }),
    campaign_name: varchar('campaign_name', { length: 255 }),
    ad_group_id:   varchar('ad_group_id',   { length: 50 }),
    entity_text:   varchar('entity_text',   { length: 200 }),
    match_type:    varchar('match_type',    { length: 50 }),
    advertising_type: varchar('advertising_type', { length: 30 }),

    /** Which automation got here first: `bid` | `harvesting` | `stock` | `dayparting`. */
    feature:       varchar('feature', { length: 24 }),
    /** The log row that produced this baseline, for tracing a value back to its change. */
    first_log_id:  int('first_log_id'),
    first_seen_at: bigint('first_seen_at', { mode: 'number' }),
  },
  (table) => [
    // The write-once guarantee. INSERT IGNORE against this key is what makes a second
    // touch of the same entity a no-op rather than an overwrite.
    uniqueIndex('udx_automation_baseline_entity')
      .on(table.marketplace_id, table.entity_type, table.entity_id),
    // Undo resolves a week's worth of entity ids at once; this serves the IN (...) lookup.
    index('idx-automation_baseline-mkt_campaign').on(table.marketplace_id, table.campaign_id),
  ],
);
