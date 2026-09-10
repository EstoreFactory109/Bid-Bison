import {
  bigint,
  char,
  date,
  index,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const systemEventProcesses = mysqlTable(
  'system_event_processes',
  {
    id: int('id').primaryKey().autoincrement(),
    user_data_scheduler_id: int('user_data_scheduler_id'),
    event_date: date('event_date', { mode: 'string' }),
    event_name: varchar('event_name', { length: 255 }),
    event_type: varchar('event_type', { length: 255 }),
    event_status: varchar('event_status', { length: 255 }),
    event_details: text('event_details'),
    priority: int('priority'),
    retry_count: int('retry_count').default(0),
    is_dependent: int('is_dependent'),
    execution_time: varchar('execution_time', { length: 50 }),
    request_time: bigint('request_time', { mode: 'number' }),
    download_time: bigint('download_time', { mode: 'number' }),
    is_day_parting: int('is_day_parting').default(0),
    marketplace_type: varchar('marketplace_type', { length: 50 }),
    marketplace: varchar('marketplace', { length: 100 }),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    region: varchar('region', { length: 100 }),
    profile_id: varchar('profile_id', { length: 255 }),
    status: int('status').default(0),
    note: text('note'),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    index('idx-system_event_processes-event_date').on(table.event_date),
    index('idx-system_event_processes-event_type').on(table.event_type),
    index('idx-system_event_processes-event_name').on(table.event_name),
    /**
     * The pipeline's hot query, run every cycle for each tenant and event type:
     *
     *   WHERE event_status = 'PENDING' AND event_type = ? AND status = 1
     *     AND retry_count < 3   ORDER BY priority, id LIMIT 10
     *
     * event_type alone has about two distinct values, so the existing index made
     * it a ref lookup over half the table: measured on a live tenant, 10,020 rows
     * examined (filtered 0.33%) to return the 7 rows actually PENDING. Nothing
     * prunes this table, the largest tenant already holds 73k rows, and the cost
     * grows with total history rather than with the work outstanding.
     *
     * event_status leads because it is the most selective by far — DONE rows
     * outnumber PENDING ones by three orders of magnitude and can be skipped
     * entirely. Widening the refresh windows roughly doubles the rate this table
     * grows, which is what makes the existing shape worth fixing now.
     */
    index('idx-system_event_processes-status_type')
      .on(table.event_status, table.event_type, table.status, table.retry_count),
  ],
);
