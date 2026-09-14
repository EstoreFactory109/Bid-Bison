import {
  bigint,
  int,
  mysqlTable,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

/**
 * Per-marketplace timezone for a tenant, written once when a marketplace is first
 * connected (user-setting.service.ts → saveSpCredential) and read back to avoid
 * re-inserting on reconnect.
 *
 * This table was referenced by user-setting.repository.ts (findTimezone /
 * insertTimezone) long before it had a migration, so it never actually existed in
 * any tenant DB — both calls are wrapped in try/catch and were silently failing
 * for every user. Defining it here creates it for new tenants; existing tenants
 * pick it up through the startup backfill.
 */
export const userTimezone = mysqlTable(
  'user_timezone',
  {
    id: int('id').primaryKey().autoincrement(),
    user_id: varchar('user_id', { length: 50 }),
    time_zone: varchar('time_zone', { length: 100 }),
    marketplace: varchar('marketplace', { length: 100 }),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    region: varchar('region', { length: 100 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    // insertTimezone uses INSERT IGNORE to make reconnects a no-op — that only
    // dedupes if the identity it keys on is actually unique at the DB level.
    uniqueIndex('uq_user_timezone_marketplace').on(table.user_id, table.marketplace_id),
  ],
);
