import { bigint, index, int, mysqlTable, text, varchar } from 'drizzle-orm/mysql-core';

/**
 * Autopilot's own diary: every moment a seller would ask "did it start? what did it do?".
 *
 * started / stopped / paused / resumed / settings_changed — the seller's own actions;
 * waiting_for_data / planned / nothing_to_do / plan_ready / applied / discarded / failed —
 * what the planner did; budget_paced / budget_cap_reached / budget_restored — the pacer.
 *
 * Exists because a plan that found nothing to do used to leave no trace a seller could read,
 * and "did Autopilot even start?" had no answer on screen. Kept forever, like change_events.
 */
export const autopilotEvents = mysqlTable(
  'autopilot_events',
  {
    id:             int('id').primaryKey().autoincrement(),
    marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),
    kind:           varchar('kind', { length: 32 }).notNull(),
    /** One plain-words line, written for the seller. */
    message:        varchar('message', { length: 500 }),
    /** Small JSON blob with the numbers behind the message (counts, plan id, amounts). */
    detail:         text('detail'),
    plan_id:        int('plan_id'),
    created_at:     bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('idx-autopilot_events-mkt_created').on(table.marketplace_id, table.created_at),
  ],
);
