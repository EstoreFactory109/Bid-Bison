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
    /**
     * Why the reconnect flag is set: 'invalid_grant' (the token refresh was refused) or
     * 'profile_access' (the login lost access to the ad profile; set by ts_pipeline). The
     * hourly token refresh lifts only the first kind: a profile-access flag stays while the
     * token itself keeps refreshing fine. NULL on flags set before this column.
     */
    reconnect_reason: varchar('reconnect_reason', { length: 32 }),
    /**
     * SP-API rows only. JSON map of the report types Amazon refuses (401/403) for this
     * connection, written by ts_pipeline's report requester; NULL when none is refused.
     * Keyed by upper-case report type, e.g.
     *   { "GET_SALES_AND_TRAFFIC_REPORT": { "status": 403, "role": "Brand Analytics",
     *     "first_denied_at": <unix s>, "last_denied_at": <unix s>, "next_check_at": <unix s>,
     *     "denials": 3, "token_fp": "<12 hex>", "amazon": "<Amazon's body, 300 chars>" } }
     * Usually means the developer app lacks the role the report needs, or the seller
     * authorized before it was added and must reconnect SP-API. The pipeline clears an
     * entry itself once Amazon accepts that report again. Shape and lifecycle:
     * ts_pipeline/src/utils/spReportAccess.ts. Reaches existing tenants through
     * credentialConstraintService (applyTable on every boot).
     */
    report_access_denied: text('report_access_denied'),
    profile_id: varchar('profile_id', { length: 255 }),
    last_used_datetime: bigint('last_used_datetime', { mode: 'number' }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
    deleted_at: bigint('deleted_at', { mode: 'number' }),
    deleted_by: int('deleted_by'),
  },
);
