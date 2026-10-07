import {
  bigint,
  char,
  date,
  float,
  index,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const dayPartingHistoryLogs = mysqlTable(
  'day_parting_history_logs',
  {
    id: int('id').primaryKey().autoincrement(),
    system_event_process_id: int('system_event_process_id'),
    date: date('date', { mode: 'string' }),
    day_parting_id: int('day_parting_id'),
    advertising_type: varchar('advertising_type', { length: 30 }),
    campaign_id: varchar('campaign_id', { length: 50 }),
    campaign_name: varchar('campaign_name', { length: 255 }),
    ad_group_id: varchar('ad_group_id', { length: 50 }),
    ad_group_name: varchar('ad_group_name', { length: 255 }),
    target_id: varchar('target_id', { length: 50 }),
    target_text: varchar('target_text', { length: 200 }),
    targeting_expression_type: varchar('targeting_expression_type', { length: 50 }),
    targeting_expression_value: varchar('targeting_expression_value', { length: 50 }),
    keyword_id: varchar('keyword_id', { length: 50 }),
    keyword_text: varchar('keyword_text', { length: 200 }),
    match_type: varchar('match_type', { length: 50 }),
    old_bid: float('old_bid'),
    new_bid: float('new_bid'),
    remark: text('remark'),
    marketplace_id: varchar('marketplace_id', { length: 50 }),
    marketplace_name: varchar('marketplace_name', { length: 50 }),
    profile_id: varchar('profile_id', { length: 30 }),
    status: int('status').default(0),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    time: varchar('time', { length: 10 }),
  },
  (table) => [
    index('idx-date').on(table.date),
    // The change-history rollup reads one marketplace's rows for one week and groups them
    // by schedule. Without this it falls back to idx-date, which on the largest table a
    // tenant owns (1.4M rows on one account) means reading every schedule's rows for those
    // seven days and discarding most of them.
    index('idx-dphl-mkt_date_schedule').on(table.marketplace_id, table.date, table.day_parting_id),
    index('idx-day_parting_id').on(table.day_parting_id),
    index('idx-time').on(table.time),
    index('idx-campaign_name').on(table.campaign_name),
  ],
);
