import {
  bigint,
  char,
  date,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const recommendationAlertsHistory = mysqlTable(
  'recommendation_alerts_history',
  {
    id: int('id').primaryKey().autoincrement(),
    history_date: date('history_date', { mode: 'string' }),
    alert_type: varchar('alert_type', { length: 255 }),
    column_name: varchar('column_name', { length: 255 }),
    previous_value: varchar('previous_value', { length: 255 }),
    new_value: varchar('new_value', { length: 255 }),
    json_data: text('json_data'),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    is_send: int('is_send').default(0),
    is_read: int('is_read').default(0),
    status: int('status').default(0),
  },
);
