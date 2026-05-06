import {
  bigint,
  char,
  date,
  float,
  index,
  int,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';

export const advPerformanceReduced = mysqlTable(
  'adv_performance_reduced',
  {
    id: int('id').primaryKey().autoincrement(),
    date: date('date', { mode: 'string' }),
    advertising_type: varchar('advertising_type', { length: 50 }),
    previous_start_date: date('previous_start_date', { mode: 'string' }),
    previous_end_date: date('previous_end_date', { mode: 'string' }),
    previous_sales: float('previous_sales').default(0),
    current_start_date: date('current_start_date', { mode: 'string' }),
    current_end_date: date('current_end_date', { mode: 'string' }),
    current_sales: float('current_sales').default(0),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    marketplace: varchar('marketplace', { length: 100 }),
    region: varchar('region', { length: 100 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    status: int('status').default(0),
  },
  (table) => [
    index('idx-advertising_type').on(table.advertising_type),
    index('idx-previous_sales').on(table.previous_sales),
    index('idx-current_sales').on(table.current_sales),
    index('idx-marketplace_id').on(table.marketplace_id),
  ],
);
