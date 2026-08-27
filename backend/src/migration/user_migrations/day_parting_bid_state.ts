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
 * Per-keyword day-parting baseline. The one authoritative record of what a keyword's bid was
 * BEFORE day-parting ever touched it.
 *
 * Why this table exists: the executor used to derive the "original" bid from
 * day_parting_history_logs — the trailing 70 minutes of rows — which broke in two ways.
 *
 *  1. Compounding. When no recent history existed the "window start" branch multiplied the
 *     CURRENT (already-reduced) bid, so a keyword decayed geometrically: 0.08 -> 0.04 -> 0.02.
 *     45% of one tenant's 687k writes landed on the $0.02 floor.
 *  2. Ping-pong. Revert rows were written old_bid=boosted / new_bid=original, so the next
 *     cycle read them back inverted and "restored" the bid to the reduced value — flipping
 *     every hour, with a real Amazon call each time.
 *
 * With `original_bid` pinned here, every cycle is the same single expression —
 * `target = original_bid * multiplier` — and reverting is just multiplier 1.0. There is no
 * separate revert path to get backwards, and no way to compound, because the current bid is
 * never an input to the next target.
 *
 * `original_bid` is written ONCE, on first touch, and never updated afterwards.
 * `last_run_date` + `last_run_hour` make a cycle idempotent: a second run in the same hour at
 * the same multiplier is a no-op, which neutralises duplicate schedulers.
 */
export const dayPartingBidState = mysqlTable(
  'day_parting_bid_state',
  {
    id:                 int('id').primaryKey().autoincrement(),
    day_parting_id:     int('day_parting_id').notNull(),
    marketplace_id:     varchar('marketplace_id', { length: 50 }).notNull(),
    campaign_id:        varchar('campaign_id',    { length: 50 }),
    keyword_id:         varchar('keyword_id',     { length: 50 }).notNull(),
    // The pre-day-parting bid. Set on first touch, then immutable.
    original_bid:       float('original_bid').notNull(),
    // What we most recently pushed to Amazon, and the multiplier that produced it.
    applied_bid:        float('applied_bid'),
    applied_multiplier: float('applied_multiplier').default(1),
    // Idempotency stamp for the cycle that last wrote this row.
    last_run_date:      date('last_run_date', { mode: 'string' }),
    last_run_hour:      varchar('last_run_hour', { length: 10 }),
    created_at:         bigint('created_at', { mode: 'number' }),
    updated_at:         bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    uniqueIndex('udx_dpbs_schedule_keyword')
      .on(table.day_parting_id, table.marketplace_id, table.keyword_id),
    index('idx-dpbs-day_parting_id').on(table.day_parting_id),
    index('idx-dpbs-campaign_id').on(table.campaign_id),
  ],
);
