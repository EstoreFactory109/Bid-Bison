import {
  bigint,
  int,
  mysqlTable,
  primaryKey,
  varchar,
} from 'drizzle-orm/mysql-core';

// Tracks the last count we emailed the user for each alert_type + marketplace.
// A new email is sent only when the current count exceeds last_notified_count.
export const recommendationAlertState = mysqlTable(
  'recommendation_alert_state',
  {
    alert_type:          varchar('alert_type',    { length: 100 }).notNull(),
    marketplace_id:      varchar('marketplace_id',{ length: 100 }).notNull(),
    last_notified_count: int('last_notified_count').default(0).notNull(),
    updated_at:          bigint('updated_at', { mode: 'number' }),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.alert_type, t.marketplace_id] }),
  }),
);
