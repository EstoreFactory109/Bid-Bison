import {
  bigint,
  char,
  int,
  mysqlTable,
  smallint,
  varchar,
} from 'drizzle-orm/mysql-core';

export const salesChannels = mysqlTable(
  'sales_channels',
  {
    id: int('id').primaryKey().autoincrement(),
    name: varchar('name', { length: 100 }),
    currency_code: varchar('currency_code', { length: 10 }),
    currency_symbol: varchar('currency_symbol', { length: 10 }),
    region: varchar('region', { length: 50 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    status: smallint('status').default(0),
  },
);
