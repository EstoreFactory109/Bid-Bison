import { bigint, datetime, decimal, index, int, mysqlTable, uniqueIndex, varchar } from 'drizzle-orm/mysql-core';

/**
 * Amazon Marketing Stream `sp-traffic`: impressions / clicks / cost per ad × keyword × placement,
 * per hour. Amazon re-sends a row with the same idempotency_id when it revises it (invalidated
 * clicks, up to ~72h later), so writes are upserts on that id and the latest version wins.
 * `time_window_start` is UTC.
 */
export const amsSpTrafficHourly = mysqlTable(
  'ams_sp_traffic_hourly',
  {
    id:                int('id').primaryKey().autoincrement(),
    idempotency_id:    varchar('idempotency_id', { length: 128 }).notNull(),
    marketplace_id:    varchar('marketplace_id', { length: 50 }),
    campaign_id:       varchar('campaign_id', { length: 50 }).notNull(),
    ad_group_id:       varchar('ad_group_id', { length: 50 }),
    ad_id:             varchar('ad_id', { length: 50 }),
    keyword_id:        varchar('keyword_id', { length: 50 }),
    keyword_text:      varchar('keyword_text', { length: 512 }),
    match_type:        varchar('match_type', { length: 50 }),
    placement:         varchar('placement', { length: 100 }),
    time_window_start: datetime('time_window_start', { mode: 'string' }).notNull(),
    impressions:       int('impressions').default(0),
    clicks:            int('clicks').default(0),
    cost:              decimal('cost', { precision: 14, scale: 4 }).default('0'),
    currency:          varchar('currency', { length: 10 }),
    received_at:       bigint('received_at', { mode: 'number' }),
  },
  (t) => [
    uniqueIndex('udx-ams_sp_traffic-idempotency').on(t.idempotency_id),
    index('idx-ams_sp_traffic-campaign-time').on(t.campaign_id, t.time_window_start),
    index('idx-ams_sp_traffic-time').on(t.time_window_start),
  ],
);
