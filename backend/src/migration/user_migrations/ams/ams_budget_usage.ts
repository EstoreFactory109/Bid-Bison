import { bigint, datetime, decimal, index, int, mysqlTable, uniqueIndex, varchar } from 'drizzle-orm/mysql-core';

/**
 * Amazon Marketing Stream `budget-usage`: the LATEST budget-consumption reading per campaign or
 * portfolio. One row per scope, overwritten only by a newer reading — day-parting's pacing guard
 * only ever needs "how much of today's budget is gone right now".
 */
export const amsBudgetUsage = mysqlTable(
  'ams_budget_usage',
  {
    id:                       int('id').primaryKey().autoincrement(),
    marketplace_id:           varchar('marketplace_id', { length: 50 }),
    // CAMPAIGN | PORTFOLIO
    budget_scope_type:        varchar('budget_scope_type', { length: 20 }).notNull(),
    budget_scope_id:          varchar('budget_scope_id', { length: 50 }).notNull(),
    advertising_product_type: varchar('advertising_product_type', { length: 10 }),
    budget:                   decimal('budget', { precision: 14, scale: 4 }),
    budget_usage_percentage:  decimal('budget_usage_percentage', { precision: 8, scale: 4 }),
    usage_updated_at:         datetime('usage_updated_at', { mode: 'string' }).notNull(),
    received_at:              bigint('received_at', { mode: 'number' }),
  },
  (t) => [
    uniqueIndex('udx-ams_budget_usage-scope').on(t.budget_scope_type, t.budget_scope_id),
    index('idx-ams_budget_usage-updated').on(t.usage_updated_at),
  ],
);
