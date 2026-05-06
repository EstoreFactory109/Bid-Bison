import {
  bigint,
  char,
  date,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const merchantsListingsFypReport = mysqlTable(
  'merchants_listings_fyp_report',
  {
    id: int('id').primaryKey().autoincrement(),
    system_event_process_id: int('system_event_process_id'),
    brand_id: int('brand_id'),
    log_date: date('log_date', { mode: 'string' }),
    status_text: varchar('status_text', { length: 255 }),
    reason: text('reason'),
    sku: varchar('sku', { length: 255 }),
    asin: varchar('asin', { length: 100 }),
    product_name: varchar('product_name', { length: 255 }),
    condition: varchar('condition', { length: 255 }),
    status_change_date: varchar('status_change_date', { length: 255 }),
    issue_description: text('issue_description'),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    marketplace: varchar('marketplace', { length: 100 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    status: int('status').default(0),
  },
);
