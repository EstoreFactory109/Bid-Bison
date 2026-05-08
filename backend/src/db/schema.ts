import { mysqlTable, varchar, boolean, int, text, decimal } from 'drizzle-orm/mysql-core';

export const users = mysqlTable('users', {
  id:                  varchar('id', { length: 36 }).primaryKey(),
  name:                varchar('name', { length: 255 }).notNull(),
  email:               varchar('email', { length: 255 }).notNull().unique(),
  contact_no:          varchar('contact_no', { length: 50 }),
  password:            varchar('password', { length: 255 }).notNull(),
  is_verified:         boolean('is_verified').notNull().default(false),
  otp_hash:            varchar('otp_hash', { length: 255 }),
  otp_expiry:          int('otp_expiry'),
  reset_token:         varchar('reset_token', { length: 255 }),
  reset_token_expiry:  int('reset_token_expiry'),
  db_name:             varchar('db_name', { length: 100 }),
  migration_status:    int('migration_status').notNull().default(0),
  created_at:          int('created_at').notNull(),
  updated_at:          int('updated_at').notNull(),
  // Extended user profile fields
  user_type:           varchar('user_type', { length: 50 }).default('seller'),
  status:              int('status').notNull().default(1),
  deleted_at:          int('deleted_at'),
  seller_name:         varchar('seller_name', { length: 255 }),
  company_name:        varchar('company_name', { length: 255 }),
  photo:               varchar('photo', { length: 500 }),
  default_marketplace: varchar('default_marketplace', { length: 100 }),
  pending_reports:                    int('pending_reports').default(0),
  // Amazon Advertising OAuth fields
  amazon_advertising_client_id:       varchar('amazon_advertising_client_id', { length: 255 }),
  amazon_advertising_client_secret:   varchar('amazon_advertising_client_secret', { length: 255 }),
  amazon_advertising_return_url:      varchar('amazon_advertising_return_url', { length: 500 }),
  amazon_advertising_response:        text('amazon_advertising_response'),
  amazon_advertising_access_token:    text('amazon_advertising_access_token'),
  amazon_advertising_refresh_token:   varchar('amazon_advertising_refresh_token', { length: 500 }),
  amazon_advertising_token_type:      varchar('amazon_advertising_token_type', { length: 50 }),
  amazon_advertising_access_token_expiry: int('amazon_advertising_access_token_expiry'),
  // Stripe billing fields
  stripe_id:       varchar('stripe_id', { length: 100 }),
  stripe_status:   varchar('stripe_status', { length: 50 }),
  // User preference fields
  campaign_filter: text('campaign_filter'),
});

export const subscriptionPlans = mysqlTable('subscription_plans', {
  id:               int('id').primaryKey().autoincrement(),
  name:             varchar('name', { length: 255 }).notNull(),
  stripe_price_id:  varchar('stripe_price_id', { length: 100 }),
  stripe_product_id: varchar('stripe_product_id', { length: 100 }),
  description:      text('description'),
  price_monthly:    decimal('price_monthly', { precision: 10, scale: 2 }),
  price_yearly:     decimal('price_yearly', { precision: 10, scale: 2 }),
  currency:         varchar('currency', { length: 3 }).default('USD'),
  billing_interval: varchar('billing_interval', { length: 20 }),
  trial_period_days: int('trial_period_days').default(0),
  features:         text('features'),
  max_users:        int('max_users').default(1),
  max_projects:     int('max_projects').default(10),
  is_active:        boolean('is_active').notNull().default(true),
  sort_order:       int('sort_order').default(0),
  created_at:       int('created_at').notNull(),
  updated_at:       int('updated_at').notNull(),
});

export const agencySellerMapping = mysqlTable('agency_seller_mapping', {
  id:         int('id').primaryKey().autoincrement(),
  agency_id:  varchar('agency_id', { length: 36 }).notNull(),
  seller_id:  varchar('seller_id', { length: 36 }).notNull(),
  created_at: int('created_at').notNull(),
  updated_at: int('updated_at').notNull(),
});
