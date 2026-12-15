import {
  bigint,
  char,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const masterRuleData = mysqlTable(
  'master_rule_data',
  {
    id: int('id').primaryKey().autoincrement(),
    name: varchar('name', { length: 100 }),
    description: text('description'),
    campaign_list: text('campaign_list'),
    asin_included: text('asin_included'),
    rule_type: varchar('rule_type', { length: 50 }),
    rule_status: varchar('rule_status', { length: 50 }),
    rule_mode: varchar('rule_mode', { length: 30 }),
    schedule_type: varchar('schedule_type', { length: 30 }),
    schedule_day: int('schedule_day').default(0),
    schedule_day_name: varchar('schedule_day_name', { length: 10 }),
    schedule_week_days: text('schedule_week_days'),
    schedule_week_day_index: int('schedule_week_day_index'),
    next_execution_time: bigint('next_execution_time', { mode: 'number' }),
    // The SCHEDULING anchor: when the scheduled sweep last ran this rule, and what an
    // "every N days" schedule counts forward from. Only the sweep writes it — an
    // on-demand "Run now" deliberately leaves it alone, because moving the anchor would
    // silently push the next scheduled run back by however long the gap was.
    previous_execution_time: bigint('previous_execution_time', { mode: 'number' }),
    // When the rule last actually ran, by any route — scheduled or "Run now", live or
    // preview. This is what the UI's "Last Run" shows.
    //
    // Separate from previous_execution_time because the two answer different questions.
    // A manual-mode rule is never touched by the sweep, so its anchor stays null
    // forever: one such rule had run 863 times and still displayed "Not run yet". Using
    // the anchor for display was reading a scheduling detail as a fact about the rule.
    last_run_at: bigint('last_run_at', { mode: 'number' }),
    // What the last run did, as JSON (utils/rule-run-summary.util.ts): how many things it checked,
    // changed and could not change, and why it had nothing to check. A run that changed nothing
    // writes no log row, so this is the only trace it leaves. Written by the rule-evaluation worker.
    last_run_summary: text('last_run_summary'),
    marketplace_name: varchar('marketplace_name', { length: 50 }),
    marketplace_id: varchar('marketplace_id', { length: 30 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    deleted_at: bigint('deleted_at', { mode: 'number' }),
    status: int('status').default(0),
  },
);
