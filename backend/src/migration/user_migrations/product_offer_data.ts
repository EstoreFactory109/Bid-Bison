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

export const productOfferData = mysqlTable(
  'product_offer_data',
  {
    id: int('id').primaryKey().autoincrement(),
    sku: varchar('sku', { length: 100 }),
    asin: varchar('asin', { length: 100 }),
    seller_id: varchar('seller_id', { length: 100 }),
    buy_box_price: float('buy_box_price').default(0),
    buy_box_status: varchar('buy_box_status', { length: 50 }),
    reflected_date: date('reflected_date', { mode: 'string' }),
    update_date: date('update_date', { mode: 'string' }),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    marketplace: varchar('marketplace', { length: 100 }),
    region: varchar('region', { length: 100 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    status: int('status').default(0),
  },
  (table) => [
    index('idx-sku').on(table.sku),
    index('idx-asin').on(table.asin),
    index('idx-buy_box_status').on(table.buy_box_status),
    index('idx-reflected_date').on(table.reflected_date),
    index('idx-marketplace_id').on(table.marketplace_id),
  ],
);
