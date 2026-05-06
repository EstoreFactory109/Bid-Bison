import {
  bigint,
  char,
  index,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const userSystemEventLog = mysqlTable(
  'user_system_event_log',
  {
    id: int('id').primaryKey().autoincrement(),
    system_event_process_id: int('system_event_process_id'),
    event_name: varchar('event_name', { length: 255 }),
    event_type: varchar('event_type', { length: 255 }),
    error_code: varchar('error_code', { length: 50 }),
    error_message: text('error_message'),
    error_data: text('error_data'),
    ip_address: varchar('ip_address', { length: 20 }),
    url: varchar('url', { length: 255 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    index('idx-user_system_event_log-system_event_process_id').on(table.system_event_process_id),
  ],
);
