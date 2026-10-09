import { bigint, datetime, decimal, index, int, mysqlTable, uniqueIndex, varchar } from 'drizzle-orm/mysql-core';

/**
 * Amazon Marketing Stream `sp-conversion`: attributed orders / units / sales, keyed to the hour
 * of the ad CLICK (not the purchase). Conversions keep attributing for days after the click, so
 * Amazon re-sends a row under the same idempotency_id as it grows — upsert, latest wins.
 * `time_window_start` is UTC.
 */
export const amsSpConversionHourly = mysqlTable(
  'ams_sp_conversion_hourly',
  {
    id:                         int('id').primaryKey().autoincrement(),
    idempotency_id:             varchar('idempotency_id', { length: 128 }).notNull(),
    marketplace_id:             varchar('marketplace_id', { length: 50 }),
    campaign_id:                varchar('campaign_id', { length: 50 }).notNull(),
    ad_group_id:                varchar('ad_group_id', { length: 50 }),
    ad_id:                      varchar('ad_id', { length: 50 }),
    keyword_id:                 varchar('keyword_id', { length: 50 }),
    keyword_text:               varchar('keyword_text', { length: 512 }),
    match_type:                 varchar('match_type', { length: 50 }),
    placement:                  varchar('placement', { length: 100 }),
    time_window_start:          datetime('time_window_start', { mode: 'string' }).notNull(),
    attributed_conversions_1d:  int('attributed_conversions_1d').default(0),
    attributed_conversions_7d:  int('attributed_conversions_7d').default(0),
    attributed_conversions_14d: int('attributed_conversions_14d').default(0),
    attributed_units_ordered_7d: int('attributed_units_ordered_7d').default(0),
    attributed_sales_1d:        decimal('attributed_sales_1d', { precision: 14, scale: 4 }).default('0'),
    attributed_sales_7d:        decimal('attributed_sales_7d', { precision: 14, scale: 4 }).default('0'),
    attributed_sales_14d:       decimal('attributed_sales_14d', { precision: 14, scale: 4 }).default('0'),
    currency:                   varchar('currency', { length: 10 }),
    received_at:                bigint('received_at', { mode: 'number' }),
  },
  (t) => [
    uniqueIndex('udx-ams_sp_conversion-idempotency').on(t.idempotency_id),
    index('idx-ams_sp_conversion-campaign-time').on(t.campaign_id, t.time_window_start),
    index('idx-ams_sp_conversion-time').on(t.time_window_start),
  ],
);
