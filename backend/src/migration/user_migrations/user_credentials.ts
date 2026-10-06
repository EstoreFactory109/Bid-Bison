import {
  bigint,
  char,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const userCredentials = mysqlTable(
  'user_credentials',
  {
    id: int('id').primaryKey().autoincrement(),
    app_id: int('app_id'),
    app_type: varchar('app_type', { length: 100 }),
    credential_type: varchar('credential_type', { length: 100 }),
    seller_id: varchar('seller_id', { length: 100 }),
    seller_name: varchar('seller_name', { length: 255 }),
    seller_type: varchar('seller_type', { length: 50 }),
    credential_details: text('credential_details'),
    marketplace: varchar('marketplace', { length: 100 }),
    marketplace_id: varchar('marketplace_id', { length: 100 }),
    region: varchar('region', { length: 100 }),
    status: int('status').default(0),
    is_cogs_consider: int('is_cogs_consider').default(0),
    /**
     * Set when Amazon refuses the refresh token — the seller revoked the app's access, or
     * Amazon invalidated the grant. Null means the credential is believed good.
     *
     * A separate column rather than flipping `status` to 0: almost every query filters on
     * status = 1, so zeroing it would make the account vanish from the Settings page
     * entirely, exactly when the seller needs to see it there and press Reconnect.
     */
    reconnect_required_at: bigint('reconnect_required_at', { mode: 'number' }),
    profile_id: varchar('profile_id', { length: 255 }),
    last_used_datetime: bigint('last_used_datetime', { mode: 'number' }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    deleted_at: bigint('deleted_at', { mode: 'number' }),
    deleted_by: int('deleted_by'),
  },
);
