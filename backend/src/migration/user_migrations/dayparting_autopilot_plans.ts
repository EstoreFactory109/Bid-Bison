import { bigint, index, int, mediumtext, mysqlTable, text, varchar } from 'drizzle-orm/mysql-core';

/**
 * Every day-parting plan the autopilot produced, and what became of it. Kept separate from
 * autopilot_plans so the strategy planner's latest-plan / supersede logic never sees these.
 *
 *   pending    → generated; nothing written (also the record of "looked, nothing to do")
 *   staged     → autopilot-owned day_parting_data rows exist with status 0 (not executing)
 *   applied    → those schedules are ON
 *   discarded  → seller rejected a staged plan; its schedules were deleted
 *   reverted   → an applied plan was undone; schedules deleted and bids restored
 *   superseded → replaced by a newer plan
 *   failed     → circuit breaker tripped, or staging failed
 */
export const daypartingAutopilotPlans = mysqlTable(
  'dayparting_autopilot_plans',
  {
    id:             int('id').primaryKey().autoincrement(),
    marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),
    status:         varchar('status', { length: 16 }).notNull(),
    // 'ai' | 'rule_based'
    source:         varchar('source', { length: 16 }),
    // 'weekly' | 'manual' | 'enabled'
    trigger:        varchar('trigger', { length: 16 }),
    // JSON: { campaigns: [{ campaignId, campaignName, preset, reason, grid, previousGrid, stats }] }
    plan:           mediumtext('plan'),
    rejections:     text('rejections'),
    // JSON array of day_parting_data ids this plan created.
    schedule_ids:   text('schedule_ids'),
    model:          varchar('model', { length: 64 }),
    input_tokens:   int('input_tokens'),
    output_tokens:  int('output_tokens'),
    error:          text('error'),
    created_at:     bigint('created_at', { mode: 'number' }),
    staged_at:      bigint('staged_at', { mode: 'number' }),
    applied_at:     bigint('applied_at', { mode: 'number' }),
  },
  (t) => [
    index('idx-dp_autopilot_plans-mkt_status').on(t.marketplace_id, t.status),
  ],
);
