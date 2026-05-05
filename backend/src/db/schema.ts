import { mysqlTable, varchar, boolean, int } from 'drizzle-orm/mysql-core';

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
});
