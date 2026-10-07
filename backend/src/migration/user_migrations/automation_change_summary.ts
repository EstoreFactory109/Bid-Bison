import {
  bigint,
  date,
  float,
  index,
  int,
  mysqlTable,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

/**
 * One row per week, per feature, per rule: what automation did, kept after the logs that
 * prove it are gone.
 *
 * `adv_applied_rule_logs` is purged at sixty days and `day_parting_history_logs` grows into
 * the millions, so neither can answer "what has this tool done for me" beyond two months.
 * That question is the entire point of the history screen — a seller deciding whether to
 * keep paying is asking about the quarter, not the fortnight. The counts here are small,
 * fixed-width, and never deleted.
 *
 * Deliberately NOT one row per week: a seller running three bid strategies wants to see
 * them separately, because "847 changes" across all of them says nothing about whether any
 * one of them is worth keeping. `scope_id` holds the master rule id (bid, harvesting,
 * stock) or the day-parting schedule id, and `scope_id = 0` is reserved for changes that
 * genuinely have no owning rule rather than used as an "all" bucket.
 *
 * Rebuilt, not accumulated. `rollupWeek()` recomputes a week from whatever logs still
 * exist and REPLACEs the row, so a late-arriving log row or a corrected status is picked up
 * on the next nightly pass. Once the logs behind a week expire the row simply stops
 * changing — which is the intended end state, not a failure.
 *
 * `week_start` is a Monday, in UTC, matching the `date` column the logs are grouped by.
 */
export const automationChangeSummary = mysqlTable(
  'automation_change_summary',
  {
    id:             int('id').primaryKey().autoincrement(),
    marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),
    /** `bid` | `dayparting` | `harvesting` | `stock`. */
    feature:        varchar('feature', { length: 24 }).notNull(),
    /** Monday of the week, UTC. */
    week_start:     date('week_start', { mode: 'string' }).notNull(),
    /** Master rule id, day-parting schedule id, or 0 when nothing owns the change. */
    scope_id:       int('scope_id').notNull().default(0),
    scope_name:     varchar('scope_name', { length: 255 }),

    changes_applied:  int('changes_applied').default(0),
    changes_failed:   int('changes_failed').default(0),
    entities_touched: int('entities_touched').default(0),

    // Bid movement, split by direction. A week of 400 decreases reads very differently
    // from 200 each way, and an average alone hides that completely.
    bid_increases:     int('bid_increases').default(0),
    bid_decreases:     int('bid_decreases').default(0),
    avg_bid_change_pct: float('avg_bid_change_pct'),
    budget_changes:    int('budget_changes').default(0),

    keywords_added:    int('keywords_added').default(0),
    keywords_negated:  int('keywords_negated').default(0),
    entities_paused:   int('entities_paused').default(0),
    entities_enabled:  int('entities_enabled').default(0),

    first_change_at: bigint('first_change_at', { mode: 'number' }),
    last_change_at:  bigint('last_change_at',  { mode: 'number' }),

    /** Set when the seller undoes this week; the row stays, so the history stays honest. */
    undone_at:       bigint('undone_at', { mode: 'number' }),
    undone_entities: int('undone_entities').default(0),

    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    // What makes the rollup idempotent: re-running a week updates its rows instead of
    // appending a second copy of them.
    uniqueIndex('udx_automation_change_summary_week')
      .on(table.marketplace_id, table.feature, table.week_start, table.scope_id),
    // The history screen reads one feature newest-week-first and pages backwards.
    index('idx-automation_change_summary-mkt_feature_week')
      .on(table.marketplace_id, table.feature, table.week_start),
  ],
);
