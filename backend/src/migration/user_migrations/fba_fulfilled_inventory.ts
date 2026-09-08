import { bigint, float, index, int, mysqlTable, varchar } from 'drizzle-orm/mysql-core';

export const fbaFulfilledInventory = mysqlTable(
  'fba_fulfilled_inventory',
  {
    id:                             int('id').primaryKey().autoincrement(),
    system_event_process_id:        int('system_event_process_id'),
    snapshot_date:                  varchar('snapshot_date',  { length: 50 }),
    sku:                            varchar('sku',            { length: 100 }),
    fnsku:                          varchar('fnsku',          { length: 100 }),
    asin:                           varchar('asin',           { length: 50 }),
    product_name:                   varchar('product_name',   { length: 500 }),
    condition:                      varchar('condition',      { length: 50 }),
    your_price:                     float('your_price').default(0),
    mfn_listing_exists:             varchar('mfn_listing_exists',  { length: 10 }),
    afn_listing_exists:             varchar('afn_listing_exists',  { length: 10 }),
    afn_warehouse_quantity:         int('afn_warehouse_quantity').default(0),
    afn_fulfillable_quantity:       int('afn_fulfillable_quantity').default(0),
    afn_unsellable_quantity:        int('afn_unsellable_quantity').default(0),
    afn_reserved_quantity:          int('afn_reserved_quantity').default(0),
    afn_total_quantity:             int('afn_total_quantity').default(0),
    per_unit_volume:                float('per_unit_volume').default(0),
    afn_inbound_working_quantity:   int('afn_inbound_working_quantity').default(0),
    afn_inbound_shipped_quantity:   int('afn_inbound_shipped_quantity').default(0),
    afn_inbound_receiving_quantity: int('afn_inbound_receiving_quantity').default(0),
    marketplace_id:                 varchar('marketplace_id', { length: 100 }),
    region:                         varchar('region',         { length: 50  }),
    created_at:                     bigint('created_at', { mode: 'number' }),
    updated_at:                     bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    index('idx_afn_inv_sku').on(table.sku),
    index('idx_afn_inv_mp').on(table.marketplace_id),
    index('idx_afn_inv_event').on(table.system_event_process_id),
    // The inventory guard reads this table by (marketplace, ASIN): once for current
    // stock and once for the out-of-stock day history. Nothing deletes from it — the
    // generic TSV saver only prunes by date columns this table does not have — so it
    // grows by one row per SKU per day and an ASIN lookup without this index degrades
    // into a marketplace-wide scan that gets slower every day.
    index('idx_afn_inv_mp_asin').on(table.marketplace_id, table.asin),
  ],
);
