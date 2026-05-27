import {
  bigint,
  char,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const paymentBillingNotifications = mysqlTable(
  'payment_billing_notifications',
  {
    id: int('id').primaryKey().autoincrement(),
    severity: varchar('severity', { length: 255 }),
    payment_due_date: varchar('payment_due_date', { length: 255 }),
    suspension_date: varchar('suspension_date', { length: 255 }),
    impact: varchar('impact', { length: 255 }),
    description: text('description'),
    priority: int('priority'),
    title: int('title'),
    notification_name: varchar('notification_name', { length: 255 }),
    marketplace_id: varchar('marketplace_id', { length: 50 }),
    advertiser_type: varchar('advertiser_type', { length: 255 }),
    advertiser_id: varchar('advertiser_id', { length: 255 }),
    billing_status_code: varchar('billing_status_code', { length: 255 }),
    status: int('status').default(0),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
);
