import { bigint, float, int, mysqlTable, tinyint, uniqueIndex, varchar } from 'drizzle-orm/mysql-core';

/**
 * The budget pacer's memory, one row per campaign it has touched.
 *
 * `original_budget` is the campaign's daily budget before the pacer first changed it, so the
 * pacer can hand it back when the cap is removed or a new month starts. `paused_by_pacer`
 * marks campaigns the pacer paused at the cap — only those are switched back on, never a
 * campaign the seller paused themselves.
 */
export const autopilotBudgetState = mysqlTable(
  'autopilot_budget_state',
  {
    id:              int('id').primaryKey().autoincrement(),
    marketplace_id:  varchar('marketplace_id', { length: 50 }).notNull(),
    campaign_id:     varchar('campaign_id', { length: 50 }).notNull(),
    ad_type:         varchar('ad_type', { length: 30 }),
    original_budget: float('original_budget'),
    last_budget:     float('last_budget'),
    paused_by_pacer: tinyint('paused_by_pacer').default(0),
    /** YYYY-MM the pause belongs to; a new month releases it. */
    paused_month:    varchar('paused_month', { length: 7 }),
    updated_at:      bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    uniqueIndex('udx_autopilot_budget_state').on(table.marketplace_id, table.campaign_id),
  ],
);
