import {
  bigint,
  char,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const dayPartingData = mysqlTable(
  'day_parting_data',
  {
    id: int('id').primaryKey().autoincrement(),
    name: varchar('name', { length: 255 }),
    campaign_type: varchar('campaign_type', { length: 100 }),
    days_data: text('days_data'),
    timing_data: text('timing_data'),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    marketplace: varchar('marketplace', { length: 100 }),
    region: varchar('region', { length: 100 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    status: int('status').default(0),
    // Set only for configs broadcast by an agency (agency-broadcast.service.ts) — lets the
    // agency later list/replay/delete exactly the configs it pushed out, the same way
    // master_rule_data.description carries this marker for rules and AI strategies.
    broadcast_by_agency_id: int('broadcast_by_agency_id'),
    // 'manual' | 'autopilot'. Autopilot rows are written and removed only by
    // dayparting-autopilot.service.ts and are read-only in the UI.
    source: varchar('source', { length: 16 }).default('manual'),
    autopilot_plan_id: int('autopilot_plan_id'),
  },
);
