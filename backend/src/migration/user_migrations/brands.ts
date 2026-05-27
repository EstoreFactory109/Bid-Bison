import {
  bigint,
  char,
  index,
  int,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';

export const brands = mysqlTable(
  'brands',
  {
    id: int('id').primaryKey().autoincrement(),
    name: varchar('name', { length: 100 }).notNull(),
    slug: varchar('slug', { length: 100 }),
    marketplace: varchar('marketplace', { length: 100 }),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    region: varchar('region', { length: 100 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    created_by: int('created_by'),
    updated_by: int('updated_by'),
    status: int('status').default(0),
  },
  (table) => [
    index('name').on(table.name),
    index('slug').on(table.slug),
  ],
);
