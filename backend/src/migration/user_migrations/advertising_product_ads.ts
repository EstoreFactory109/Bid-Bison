import {
  bigint,
  char,
  index,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

// One advertised product — a single SKU/ASIN inside a single ad group.
//
// `product_ads_state` is the local mirror of that ad's live state on Amazon. It is
// written by two paths, both in advertising.service.ts:
//   - the product-ads list hydrates missing/stale rows from Amazon on read, and
//   - updateProductAdState writes through after Amazon confirms a pause/enable.
// Amazon stays the source of truth; this table exists so the list can render a state
// per row without an API call, and so a toggle shows up immediately instead of waiting
// for the next report sync.
//
// NOTE the identity index below is deliberately NOT unique. The legacy PHP app wrote
// to this table on the same tenant databases, so rows predating Bid-Bison may already
// contain duplicates, and a UNIQUE index would fail to build on those tenants — which
// in applyTable() throws and aborts the rest of that tenant's migration. The upsert is
// therefore written as UPDATE-then-INSERT rather than ON DUPLICATE KEY UPDATE, and
// readers collapse rows through a Map, so duplicates are harmless either way.
export const advertisingProductAds = mysqlTable(
  'advertising_product_ads',
  {
    id: int('id').primaryKey().autoincrement(),
    advertising_type: varchar('advertising_type', { length: 50 }),
    campaign_id: varchar('campaign_id', { length: 100 }),
    ad_group_id: varchar('ad_group_id', { length: 100 }),
    product_ad_id: varchar('product_ad_id', { length: 100 }),
    product_ads_state: varchar('product_ads_state', { length: 50 }),
    // What last set product_ads_state: 'manual' (this one row's own toggle),
    // 'sku_bulk' (a whole-SKU action), or null (hydrated from Amazon, nobody here
    // changed it).
    //
    // It exists so re-enabling a SKU does not undo deliberate per-ad decisions: an ad
    // a user paused on its own stays paused when the SKU is switched back on, while
    // the ones the SKU action itself paused come back. Without it "enable this SKU"
    // would silently revive every ad the user had switched off one at a time, and
    // nothing in the UI would show what was lost.
    state_source: varchar('state_source', { length: 20 }),
    sku: varchar('sku', { length: 150 }),
    asin: varchar('asin', { length: 50 }),
    product_title: text('product_title'),
    marketplace_name: varchar('marketplace_name', { length: 50 }),
    ad_group_table_id: bigint('ad_group_table_id', { mode: 'number' }),
    campaigns_table_id: bigint('campaigns_table_id', { mode: 'number' }),
    marketplace_id: varchar('marketplace_id', { length: 50 }),
    status: int('status').default(0),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    // The identity every state read and write addresses a row by. Without it both the
    // per-page state lookup and the write-through UPDATE are full scans of a table that
    // grows to one row per advertised product per tenant.
    index('idx-product_ads-marketplace_ad').on(table.marketplace_id, table.product_ad_id),
  ],
);
