import { datetime, float, index, int, mysqlTable, text, varchar } from 'drizzle-orm/mysql-core';

export const advDayParting = mysqlTable(
  'adv_day_parting',
  {
    id:             int('id').primaryKey().autoincrement(),
    marketplace_id: varchar('marketplace_id', { length: 100 }).notNull(),
    campaign_id:    varchar('campaign_id',    { length: 100 }).notNull(),
    campaign_name:  varchar('campaign_name',  { length: 255 }),
    timezone:       varchar('timezone',       { length: 100 }).notNull().default('UTC'),
    status:         varchar('status',         { length: 20  }).notNull().default('ACTIVE'),
    schedule_data:  text('schedule_data'),
    // Max bid for boosted hours; set only on Autopilot-owned schedules. NULL = uncapped.
    bid_ceiling:    float('bid_ceiling'),
    // Lowest bid for cut hours; set only on Autopilot-owned schedules. NULL = Amazon's minimum.
    bid_floor:      float('bid_floor'),
    created_at:     datetime('created_at'),
    updated_at:     datetime('updated_at'),
    deleted_at:     datetime('deleted_at'),
  },
  (table) => [
    index('idx_adv_dp_marketplace').on(table.marketplace_id),
    index('idx_adv_dp_campaign').on(table.campaign_id),
    index('idx_adv_dp_status').on(table.status),
  ],
);
