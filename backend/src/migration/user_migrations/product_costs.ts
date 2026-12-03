import { bigint, float, int, mysqlTable, uniqueIndex, varchar } from 'drizzle-orm/mysql-core';

/**
 * The seller's cost of goods per product (COGS), per marketplace, entered on the Profit page
 * (one by one or pasted as CSV). Used by the profit report (Aakaar list #56-59).
 *
 * UNITS: `unit_cost` is the MARKETPLACE'S currency, the landed cost of ONE unit (product,
 * inbound shipping, prep). Amazon's fees are not part of it.
 *
 * One row per marketplace and ASIN. No row = cost not entered (the product is listed as
 * missing COGS, never counted as costing 0).
 */
export const productCosts = mysqlTable(
  'product_costs',
  {
    id:             int('id').primaryKey().autoincrement(),
    marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),
    asin:           varchar('asin', { length: 20 }).notNull(),
    unit_cost:      float('unit_cost').notNull(),
    updated_by:     int('updated_by'),
    updated_at:     bigint('updated_at', { mode: 'number' }),
  },
  (table) => [uniqueIndex('uq-product_costs-marketplace_asin').on(table.marketplace_id, table.asin)],
);
