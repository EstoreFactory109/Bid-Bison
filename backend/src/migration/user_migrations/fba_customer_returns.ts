import { bigint, date, index, int, mysqlTable, uniqueIndex, varchar } from 'drizzle-orm/mysql-core';

/**
 * FBA customer returns (SP-API GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA), one row per returned
 * line. Columns follow the report's own header (hyphens to underscores) so the generic TSV saver
 * fills them. `customer_comments` is deliberately NOT a column: free text a buyer typed is not
 * stored. `return_date_n` is the return's day in the marketplace's own time zone (set by the saver).
 * The unique key makes a re-fetched day replace itself (the saver inserts with INSERT IGNORE).
 */
export const fbaCustomerReturns = mysqlTable(
  'fba_customer_returns',
  {
    id:                      int('id').primaryKey().autoincrement(),
    system_event_process_id: int('system_event_process_id'),
    marketplace_id:          varchar('marketplace_id', { length: 100 }),
    region:                  varchar('region', { length: 50 }),
    return_date:             varchar('return_date', { length: 40 }),
    return_date_n:           date('return_date_n', { mode: 'string' }),
    order_id:                varchar('order_id', { length: 40 }),
    sku:                     varchar('sku', { length: 100 }),
    asin:                    varchar('asin', { length: 20 }),
    fnsku:                   varchar('fnsku', { length: 20 }),
    product_name:            varchar('product_name', { length: 500 }),
    quantity:                int('quantity').default(0),
    fulfillment_center_id:   varchar('fulfillment_center_id', { length: 20 }),
    detailed_disposition:    varchar('detailed_disposition', { length: 60 }),
    reason:                  varchar('reason', { length: 80 }),
    status:                  varchar('status', { length: 80 }),
    license_plate_number:    varchar('license_plate_number', { length: 40 }),
    created_at:              bigint('created_at', { mode: 'number' }),
    updated_at:              bigint('updated_at', { mode: 'number' }),
  },
  (t) => [
    uniqueIndex('uq_fba_returns_line').on(t.marketplace_id, t.order_id, t.sku, t.return_date, t.license_plate_number),
    index('idx_fba_returns_mp_date').on(t.marketplace_id, t.return_date_n),
    index('idx_fba_returns_mp_asin').on(t.marketplace_id, t.asin),
  ],
);
