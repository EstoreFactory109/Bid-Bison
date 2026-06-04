import { bigint, date, float, index, int, mysqlTable, varchar } from 'drizzle-orm/mysql-core';

export const fbaSalesAndTrafficReport = mysqlTable(
  'fba_sales_and_traffic_report',
  {
    id:                       int('id').primaryKey().autoincrement(),
    system_event_process_id:  int('system_event_process_id'),
    marketplace_id:           varchar('marketplace_id', { length: 100 }),
    date:                     date('date', { mode: 'string' }),
    parent_asin:              varchar('parent_asin',  { length: 50 }),
    child_asin:               varchar('child_asin',   { length: 50 }),
    title:                    varchar('title',         { length: 500 }),
    listing_sku:              varchar('listing_sku',   { length: 100 }),
    sessions:                 int('sessions').default(0),
    session_percentage:       float('session_percentage').default(0),
    page_views:               int('page_views').default(0),
    page_view_percentage:     float('page_view_percentage').default(0),
    buy_box_percentage:       float('buy_box_percentage').default(0),
    units_ordered:            int('units_ordered').default(0),
    units_ordered_b2b:        int('units_ordered_b2b').default(0),
    unit_session_percentage:  float('unit_session_percentage').default(0),
    ordered_product_sales:    float('ordered_product_sales').default(0),
    total_order_items:        int('total_order_items').default(0),
    browser_sessions:         int('browser_sessions').default(0),
    mobile_app_sessions:      int('mobile_app_sessions').default(0),
    created_at:               bigint('created_at', { mode: 'number' }),
    updated_at:               bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    index('idx_sat_date').on(table.date),
    index('idx_sat_mp').on(table.marketplace_id),
    index('idx_sat_event').on(table.system_event_process_id),
  ],
);
