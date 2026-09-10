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

export const spTargetingReport = mysqlTable(
  'sp_targeting_report',
  {
    id: int('id').primaryKey().autoincrement(),
    system_event_process_id: int('system_event_process_id'),
    brand_id: int('brand_id'),
    report_date: date('report_date', { mode: 'string' }),
    impressions: int('impressions'),
    clicks: int('clicks'),
    cost_per_click: float('cost_per_click').default(0),
    click_through_rate: float('click_through_rate').default(0),
    cost: float('cost').default(0),
    purchases1d: float('purchases1d').default(0),
    purchases7d: float('purchases7d').default(0),
    purchases14d: float('purchases14d').default(0),
    purchases30d: float('purchases30d').default(0),
    purchases_same_sku1d: float('purchases_same_sku1d').default(0),
    purchases_same_sku7d: float('purchases_same_sku7d').default(0),
    purchases_same_sku14d: float('purchases_same_sku14d').default(0),
    purchases_same_sku30d: float('purchases_same_sku30d').default(0),
    units_sold_clicks1d: float('units_sold_clicks1d').default(0),
    units_sold_clicks7d: float('units_sold_clicks7d').default(0),
    units_sold_clicks14d: float('units_sold_clicks14d').default(0),
    units_sold_clicks30d: float('units_sold_clicks30d').default(0),
    sales1d: float('sales1d').default(0),
    sales7d: float('sales7d').default(0),
    sales14d: float('sales14d').default(0),
    sales30d: float('sales30d').default(0),
    attributed_sales_same_sku1d: float('attributed_sales_same_sku1d').default(0),
    attributed_sales_same_sku7d: float('attributed_sales_same_sku7d').default(0),
    attributed_sales_same_sku14d: float('attributed_sales_same_sku14d').default(0),
    attributed_sales_same_sku30d: float('attributed_sales_same_sku30d').default(0),
    units_sold_same_sku1d: float('units_sold_same_sku1d').default(0),
    units_sold_same_sku7d: float('units_sold_same_sku7d').default(0),
    units_sold_same_sku14d: float('units_sold_same_sku14d').default(0),
    units_sold_same_sku30d: float('units_sold_same_sku30d').default(0),
    kindle_edition_normalized_pages_read14d: float('kindle_edition_normalized_pages_read14d').default(0),
    kindle_edition_normalized_pages_royalties_14d: float('kindle_edition_normalized_pages_royalties_14d').default(0),
    sales_other_sku7d: float('sales_other_sku7d').default(0),
    units_sold_other_sku7d: float('units_sold_other_sku7d').default(0),
    acos_clicks7d: float('acos_clicks7d').default(0),
    acos_clicks14d: float('acos_clicks14d').default(0),
    roas_clicks7d: float('roas_clicks7d').default(0),
    roas_clicks14d: float('roas_clicks14d').default(0),
    keyword_id: varchar('keyword_id', { length: 255 }),
    keyword: varchar('keyword', { length: 255 }),
    ad_keyword_status: varchar('ad_keyword_status', { length: 100 }),
    campaign_budget_currency_code: varchar('campaign_budget_currency_code', { length: 50 }),
    portfolio_id: varchar('portfolio_id', { length: 255 }),
    campaign_name: varchar('campaign_name', { length: 255 }),
    campaign_id: varchar('campaign_id', { length: 255 }),
    campaign_status: varchar('campaign_status', { length: 50 }),
    campaign_budget_amount: float('campaign_budget_amount').default(0),
    campaign_budget_type: varchar('campaign_budget_type', { length: 50 }),
    keyword_bid: float('keyword_bid').default(0),
    ad_group_name: varchar('ad_group_name', { length: 255 }),
    ad_group_id: varchar('ad_group_id', { length: 255 }),
    keyword_type: varchar('keyword_type', { length: 100 }),
    match_type: varchar('match_type', { length: 100 }),
    targeting: varchar('targeting', { length: 100 }),
    sip_medium: varchar('sip_medium', { length: 255 }),
    sip_targeting_type: varchar('sip_targeting_type', { length: 255 }),
    top_of_search_impression_share: varchar('top_of_search_impression_share', { length: 255 }),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    marketplace: varchar('marketplace', { length: 100 }),
    region: varchar('region', { length: 100 }),
    profile_id: varchar('profile_id', { length: 255 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    /**
     * The table had no index but its primary key on any of the 194 live tenants,
     * and it is the largest report table (185k rows / 99 MB on the biggest).
     *
     * The column order follows the WRITE path, which is what this index is for.
     * advSaver deletes by (report_date, marketplace_id, profile_id) before every
     * insert, and measured on a live tenant that delete went from a full scan of
     * 18,701 rows (cost 2078) to a 182-row ref lookup (cost 49) — 42x cheaper,
     * and the gap widens with the table. It matters more than it used to:
     * widening the attribution window to 15 days means each report date is now
     * replaced roughly twice as often as before, so this is the one path the
     * change makes busier.
     *
     * The dashboard's read path does NOT use it, and should not: summing a
     * 30-day window means touching about a quarter of the rows, and MySQL
     * correctly prefers a sequential scan (cost 2078) over 9,000 random row
     * lookups through the index (cost 4208). Making that read cheaper would need
     * a covering index over every summed metric, which is a different trade.
     */
    index('idx-sp_targeting_report-marketplace_report_date')
      .on(table.marketplace_id, table.report_date, table.profile_id),
  ],
);
