import { mysqlTable, varchar, int, text, bigint, boolean, decimal, index, uniqueIndex, mediumtext } from 'drizzle-orm/mysql-core';

/** Main `users` table — aligned with live MySQL (legacy Yii app). */
export const users = mysqlTable('users', {
  id: int('id').primaryKey().autoincrement(),
  stripe_id: varchar('stripe_id', { length: 100 }),
  rds_credential_id: int('rds_credential_id'),
  server_credential_id: int('server_credential_id'),
  parent: int('parent').default(0),
  name: varchar('name', { length: 255 }).notNull(),
  seller_name: varchar('seller_name', { length: 255 }),
  user_type: int('user_type').notNull(),
  email: varchar('email', { length: 255 }).notNull(),
  password: varchar('password', { length: 255 }).notNull(),
  photo: varchar('photo', { length: 255 }),
  db_name: varchar('db_name', { length: 255 }),
  contact_no: varchar('contact_no', { length: 50 }),
  country_code: varchar('country_code', { length: 10 }),
  first_name: varchar('first_name', { length: 255 }),
  last_name: varchar('last_name', { length: 255 }),
  country: varchar('country', { length: 50 }),
  state: varchar('state', { length: 50 }),
  city: varchar('city', { length: 50 }),
  zip_code: varchar('zip_code', { length: 50 }),
  address: varchar('address', { length: 255 }),
  verification_code: int('verification_code'),
  email_verify: int('email_verify'),
  // 0 = pending, 1 = full tenant schema applied, 2 = failed after all retries.
  // Backend bookkeeping only: findActiveWithDb() and the email pollers treat 1 as
  // "every tenant table exists", which is what lets the scheduler register report
  // jobs. Do NOT gate the UI on this — see core_migration_status.
  migration_status: int('migration_status').notNull().default(1),
  // 0 = pending, 1 = the tables onboarding needs exist, 2 = failed.
  // This is the user-facing gate: it flips within about a second of signup, while
  // migration_status is still 0 and the remaining ~87 report tables are being
  // created in the background. Splitting the two is what removes the multi-minute
  // setup screen without letting the scheduler loose on a half-built tenant.
  // Defaults to 1 so every pre-existing user stays valid with no backfill.
  core_migration_status: int('core_migration_status').notNull().default(1),
  company_registration_number: varchar('company_registration_number', { length: 255 }),
  company_name: varchar('company_name', { length: 255 }),
  status: int('status').default(0),
  pending_reports: int('pending_reports').default(0),
  // ── admin Manage Users "Sales (30d)" column ──────────────────────────────
  //
  // Precomputed by the sales-snapshot sweep (sales-snapshot.service.ts) so the admin
  // list never has to query a tenant DB. For a seller on several marketplaces these
  // describe ONE marketplace: the one with the highest 30-day sales (compared in USD),
  // and its product count. Never touches updated_at — the list sorts on that.
  // Null = not computed yet (new account, or the sweep has not reached it).
  sales_30d: decimal('sales_30d', { precision: 14, scale: 2 }),           // in that marketplace's currency
  sales_30d_usd: decimal('sales_30d_usd', { precision: 14, scale: 2 }),   // sort key only
  sales_30d_marketplace_id: varchar('sales_30d_marketplace_id', { length: 32 }),
  products_count: int('products_count'),
  sales_snapshot_at: bigint('sales_snapshot_at', { mode: 'number' }),
  // Every connected Amazon brand / account name of the account (tenant user_credentials
  // credential_details.seller_name, Advertising and SP-API, distinct, " | " joined), so the
  // Manage Users search finds an account by brand without querying tenant DBs. Written by
  // the sales-snapshot sweep, its boot pass and on connect; never touches updated_at.
  brand_names: varchar('brand_names', { length: 1000 }),
  user_status: int('user_status').default(0),
  // Unix seconds when the "first analysis ready" email was sent (null = not yet).
  // Written once by the first-analysis-email poller (claim-then-send). Existing users
  // are back-filled to a non-null value at rollout so only new onboardings qualify.
  first_analysis_email_sent_at: bigint('first_analysis_email_sent_at', { mode: 'number' }),
  // Unix seconds when the "integration complete" email was RESOLVED for this user:
  // either sent (a large account whose backfill finished after the data-arrived
  // email) or deliberately skipped (a small account already complete at that
  // point, or a first fetch that failed). Non-null means no integration email is
  // owed. Existing users are back-filled to a non-null value once at rollout, so
  // only new onboardings can qualify — see integration-complete-email.service.ts.
  integration_complete_email_sent_at: bigint('integration_complete_email_sent_at', { mode: 'number' }),
  // Unix seconds when background data fetching was cut off for this seller (no
  // card 30 days after signup); null = fetching normally. Cleared, with a gap
  // backfill, once a card-backed subscription goes live — see data-fetch-gate.service.ts.
  data_fetch_paused_at: bigint('data_fetch_paused_at', { mode: 'number' }),
  // Unix seconds a customer-requested pause ends (Stripe `pause_collection.resumes_at`).
  // Paused only while this is in the future, so a missed webhook cannot pause anyone
  // forever. Deliberately separate from stripe_status: 'paused' there means "trial
  // ended without a card" and locks the account.
  subscription_paused_until: bigint('subscription_paused_until', { mode: 'number' }),
  // Unix seconds an admin put this account on the ESF-managed Pro plan (paid to
  // eStore Factory outside Stripe); null = billed through Stripe as usual. While set,
  // the account runs on the same synthetic unlimited plan agency clients get, its
  // Stripe subscription has been cancelled, and every Stripe webhook for its customer
  // is ignored so nothing from Stripe can overwrite the plan — see grantManagedPlan.
  managed_plan_at: bigint('managed_plan_at', { mode: 'number' }),
  // Real payment state from Stripe, for the admin Manage Users "Paid" count (which never
  // calls Stripe per row). card_on_file_at = Stripe has a card it could charge (null =
  // none); first_paid_at = the first invoice that took money; payment_checked_at = last
  // time Stripe was asked. Written without touching updated_at by paymentStatusService.
  card_on_file_at: bigint('card_on_file_at', { mode: 'number' }),
  first_paid_at: bigint('first_paid_at', { mode: 'number' }),
  payment_checked_at: bigint('payment_checked_at', { mode: 'number' }),
  // Autopilot, mirrored from the tenant's autopilot_settings for the admin Manage Users list
  // (which never queries tenant DBs): 'auto' | 'suggest' (on) | 'paused' | NULL (never set up
  // or switched off). autopilot_on_at = when it was switched on. Written without touching
  // updated_at, by autopilotService.syncAdminFlag and the sales-snapshot sweep.
  autopilot_status: varchar('autopilot_status', { length: 16 }),
  autopilot_on_at: bigint('autopilot_on_at', { mode: 'number' }),
  // ── automation onboarding ────────────────────────────────────────────────
  //
  // Set when the seller answers the "run this yourself, or let Autopilot run it?"
  // step. NULL means they have never been asked, which is what the one-time prompt
  // for existing accounts keys off — a seller who has already said "manual" must
  // not be asked again every time they log in.
  automation_choice: varchar('automation_choice', { length: 16 }),      // 'auto' | 'manual'
  // When they answered. Separate from the choice so "asked and declined" stays
  // distinguishable from "never asked" even if the choice column is later cleared.
  automation_prompted_at: bigint('automation_prompted_at', { mode: 'number' }),
  // When they ticked the beta disclaimer, and which wording they ticked. The
  // version matters: consent to "AI can make mistakes" is consent to the text that
  // was on screen, and that text will change.
  automation_consent_at: bigint('automation_consent_at', { mode: 'number' }),
  automation_consent_version: varchar('automation_consent_version', { length: 32 }),
  // Set when the prompt is dismissed WITHOUT an answer. Distinct from
  // automation_prompted_at, which means "answered, never ask again" — a seller
  // who closed the dialog has not decided anything, so the question still owes
  // them an asking, just not on the next page they open.
  automation_prompt_snoozed_at: bigint('automation_prompt_snoozed_at', { mode: 'number' }),
  default_marketplace: varchar('default_marketplace', { length: 25 }),
  campaign_filter: text('campaign_filter'),
  amazon_advertising_client_id: varchar('amazon_advertising_client_id', { length: 255 }),
  amazon_advertising_client_secret: varchar('amazon_advertising_client_secret', { length: 255 }),
  amazon_advertising_return_url: varchar('amazon_advertising_return_url', { length: 255 }),
  amazon_advertising_response: text('amazon_advertising_response'),
  amazon_advertising_access_token: text('amazon_advertising_access_token'),
  amazon_advertising_refresh_token: text('amazon_advertising_refresh_token'),
  amazon_advertising_access_token_expiry: varchar('amazon_advertising_access_token_expiry', { length: 255 }),
  amazon_advertising_token_type: varchar('amazon_advertising_token_type', { length: 255 }),
  created_at: bigint('created_at', { mode: 'number' }),
  updated_at: bigint('updated_at', { mode: 'number' }),
  deleted_at: bigint('deleted_at', { mode: 'number' }),
  deleted_by: int('deleted_by'),
  stripe_status: varchar('stripe_status', { length: 50 }),
  stripe_renewal_date: bigint('stripe_renewal_date', { mode: 'number' }),
  // 1 = subscribed (default), 0 = user clicked unsubscribe link in email
  email_subscribed: int('email_subscribed').notNull().default(1),
  // The weekly performance report's own opt-out (1 = gets it). Separate from
  // email_subscribed on purpose: the lifecycle spec files the weekly report as an
  // account update, so a marketing unsubscribe must not stop it.
  weekly_report_subscribed: int('weekly_report_subscribed').notNull().default(1),
  // Unix seconds of the first time both SP-API and Advertising-API credentials were
  // connected. Set once (claim-then-set) by notifyAccountConnected(); anchors the
  // Stage 5/6 lifecycle-email timers independently of signup time.
  connected_at: bigint('connected_at', { mode: 'number' }),
  // Unix seconds of the user's most recent successful login. Stamped at login only
  // (not per-request) — used as the activity signal for the "connected but inactive" email.
  last_active_at: bigint('last_active_at', { mode: 'number' }),
  // Unix seconds of the first click on any tracked lifecycle-email CTA link.
  first_click_at: bigint('first_click_at', { mode: 'number' }),
  // Unix seconds of the first click specifically on the "explore with sample data" link.
  sample_data_clicked_at: bigint('sample_data_clicked_at', { mode: 'number' }),
  // ── Acquisition (where the user came from) ──────────────────────────────────
  // Captured at the sign-up request from the URL params and the bidbison.com
  // `bb_attr` cookie. `acquisition` keeps the raw first/last-touch JSON; the
  // acq_* columns are last-touch, flattened so the admin list can filter on them.
  acquisition: text('acquisition'),
  acq_source: varchar('acq_source', { length: 255 }),
  acq_medium: varchar('acq_medium', { length: 255 }),
  acq_campaign: varchar('acq_campaign', { length: 255 }),
  gclid: varchar('gclid', { length: 255 }),
  fbclid: varchar('fbclid', { length: 255 }),
  // Meta browser ids (_fbp / _fbc cookies), sent with server-side events so Meta
  // can match them to the browser that clicked the ad.
  fbp: varchar('fbp', { length: 255 }),
  fbc: varchar('fbc', { length: 512 }),
  signup_ip: varchar('signup_ip', { length: 64 }),
  signup_user_agent: varchar('signup_user_agent', { length: 512 }),
  // ── Conversion events reported to the ad platforms (Unix seconds) ──────────
  // Claim-then-send latches: each business event is reported at most once.
  tracked_signup_at: bigint('tracked_signup_at', { mode: 'number' }),
  tracked_trial_at: bigint('tracked_trial_at', { mode: 'number' }),
  tracked_card_at: bigint('tracked_card_at', { mode: 'number' }),
  tracked_paid_at: bigint('tracked_paid_at', { mode: 'number' }),
  // eStore Factory platform (internal.routes.ts). sf_user_id = the person's eStore Factory user id (set by the account
  // push). billing_owner 'esf' = eStore Factory runs this account's Stripe subscription: Bid Bison's own checkout,
  // plan changes and webhook writes leave it alone. esf_billing_seq = highest billing message applied (older ones ignored).
  sf_user_id: varchar('sf_user_id', { length: 36 }),
  billing_owner: varchar('billing_owner', { length: 16 }),
  esf_billing_seq: bigint('esf_billing_seq', { mode: 'number' }),
  // eStore Factory's central fetch: 1 = held only so Bid Bison fetches this person's Ads data for eStore Factory. Fetched
  // like a customer, but not one: no e-mails, no Amazon changes, no sign-in, not listed. Cleared (and the time kept in
  // data_only_converted_at) when a live plan arrives for them.
  data_only: int('data_only').notNull().default(0),
  data_only_converted_at: bigint('data_only_converted_at', { mode: 'number' }),
  // eStore Factory serves this linked account (Unix seconds, null = not served): its SellerQI user is Pro with a working
  // Ads connection, so SellerQI reads its Ads from Bid Bison and its reports are fetched whatever its Bid Bison plan says.
  // Set and cleared by POST /internal/v1/accounts/served (one-time cleanup of existing accounts, Dec 2026).
  esf_served_at: bigint('esf_served_at', { mode: 'number' }),
}, (t) => ({
  // Covers the most common admin-list query: WHERE deleted_at IS NULL ORDER BY updated_at
  idxDeletedUpdated: index('idx_users_deleted_updated').on(t.deleted_at, t.updated_at),
  // Covers user_type filters and the agency-count query
  idxDeletedType:    index('idx_users_deleted_type').on(t.deleted_at, t.user_type),
  // Covers stripe_status filter and GROUP BY stripe_status stats query
  idxDeletedStripe:  index('idx_users_deleted_stripe').on(t.deleted_at, t.stripe_status),
}));

/**
 * Audit trail behind the users.first_click_at / sample_data_clicked_at rollup flags.
 * Populated by the public email-click redirect endpoint; not read on any hot path.
 */
export const emailClickEvents = mysqlTable(
  'email_click_events',
  {
    id: int('id').primaryKey().autoincrement(),
    user_id: int('user_id').notNull(),
    // 'connect' | 'sample_data' | 'call_booking'
    link_type: varchar('link_type', { length: 30 }).notNull(),
    // 'email1' .. 'email4' — which lifecycle email the click came from
    source_email: varchar('source_email', { length: 40 }).notNull(),
    clicked_at: bigint('clicked_at', { mode: 'number' }).notNull(),
    created_at: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('idx-email_click_events-user_id').on(table.user_id),
    index('idx-email_click_events-user_id-link_type').on(table.user_id, table.link_type),
  ],
);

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
  agency_id:  int('agency_id'),
  seller_id:  int('seller_id'),
  status:     int('status').default(1),
  created_at: bigint('created_at', { mode: 'number' }),
  updated_at: bigint('updated_at', { mode: 'number' }),
  deleted_at: bigint('deleted_at', { mode: 'number' }),
}, (t) => ({
  // Both indexes already exist on the live DB with these exact names
  idxAgencyId: index('idx-agency_seller_mapping-agency_id').on(t.agency_id),
  idxSellerId: index('idx-agency_seller_mapping-seller_id').on(t.seller_id),
}));

/**
 * Last-known outcome of applying one agency broadcast (rule / AI strategy / day-parting)
 * to one client. Written every time `agency-broadcast.service.ts` computes a per-client
 * outcome, so the "why wasn't this applied" view can show the exact original error for a
 * genuine failure (a live campaign-availability probe covers the far more common
 * no-matching-campaigns case without needing this table at all).
 * One row per (agency_id, broadcast_type, broadcast_key, client_id) — old rows for that
 * tuple are deleted before the new one is inserted, so only the latest outcome survives.
 */
export const agencyBroadcastStatus = mysqlTable('agency_broadcast_status', {
  id:             int('id').primaryKey().autoincrement(),
  agency_id:      int('agency_id').notNull(),
  // 'rule' | 'ai_strategy' | 'day_parting'
  broadcast_type: varchar('broadcast_type', { length: 20 }).notNull(),
  // rule name, AI strategy preset_key, or day-parting name
  broadcast_key:  varchar('broadcast_key', { length: 255 }).notNull(),
  client_id:      int('client_id').notNull(),
  // 'applied' | 'no_campaigns' | 'failed'
  status:         varchar('status', { length: 20 }).notNull(),
  error_message:  text('error_message'),
  campaigns:      int('campaigns'),
  updated_at:     bigint('updated_at', { mode: 'number' }).notNull(),
}, (t) => ({
  idxLookup: index('idx-agency_broadcast_status-lookup').on(t.agency_id, t.broadcast_type, t.broadcast_key, t.client_id),
  idxClient: index('idx-agency_broadcast_status-client_id').on(t.client_id),
}));

/**
 * One row per subscription cancellation, written by subscriptionService.cancelSubscription.
 *
 * The reason the customer picks in the cancel dialog is not persisted anywhere else —
 * not in the tenant `user_subscriptions` row, not at Stripe — so without this table it
 * survived only in the application log. Lives in the main DB rather than the tenant DB
 * so churn can be read across all accounts in one query.
 *
 * Append-only: never updated, never deleted. A user who cancels twice gets two rows.
 */
export const subscriptionCancellations = mysqlTable('subscription_cancellations', {
  id:         int('id').primaryKey().autoincrement(),
  user_id:    int('user_id').notNull(),
  // Denormalised on purpose: the point is to keep a readable record even after
  // the user row is soft-deleted or the email is changed.
  name:       varchar('name', { length: 255 }),
  email:      varchar('email', { length: 255 }),
  contact_no: varchar('contact_no', { length: 50 }),
  user_type:  int('user_type'),
  // Plan display name as it stood at cancellation time.
  plan:       varchar('plan', { length: 255 }),
  // Recurring price in the smallest currency unit, as Stripe reports unit_amount
  // (7900 = $79.00). Stored as an integer so there is no decimal ambiguity.
  amount_cents: int('amount_cents'),
  currency:   varchar('currency', { length: 10 }),
  billing_interval: varchar('billing_interval', { length: 20 }),
  stripe_subscription_id: varchar('stripe_subscription_id', { length: 100 }),
  // What the customer picked in the cancel dialog. NULL when the API was called
  // without one (the UI always sends one).
  reason:     varchar('reason', { length: 255 }),
  // True when the subscription was still in trial — i.e. never billed.
  was_trialing: boolean('was_trialing').notNull().default(false),
  // False when access was revoked immediately instead of at period end.
  cancel_at_period_end: boolean('cancel_at_period_end').notNull().default(false),
  // When access actually stops (Unix seconds); equals canceled_at for immediate cancels.
  access_ends_at: bigint('access_ends_at', { mode: 'number' }),
  // users.created_at — copied so churn-by-cohort needs no join.
  joined_at:  bigint('joined_at', { mode: 'number' }),
  canceled_at: bigint('canceled_at', { mode: 'number' }).notNull(),
}, (t) => [
  // Array form, not the object form. getTableIndexes() in user-db-migration.service.ts
  // bails with `if (!Array.isArray(indexes)) return []`, so an object here is silently
  // dropped and the table ships with only its PRIMARY key — which is exactly what
  // happened to agency_broadcast_status on the live DB.
  index('idx-subscription_cancellations-user_id').on(t.user_id),
  index('idx-subscription_cancellations-canceled_at').on(t.canceled_at),
]);

/**
 * One row per customer-requested pause (offered in place of cancelling).
 * Drives the "3 pauses per rolling 365 days" limit and is the audit trail.
 */
export const subscriptionPauses = mysqlTable('subscription_pauses', {
  id:            int('id').primaryKey().autoincrement(),
  user_id:       int('user_id').notNull(),
  stripe_subscription_id: varchar('stripe_subscription_id', { length: 100 }),
  duration_days: int('duration_days').notNull(),
  // The cancel reason the customer had picked when they chose to pause instead.
  reason:        varchar('reason', { length: 255 }),
  paused_at:     bigint('paused_at', { mode: 'number' }).notNull(),
  resumes_at:    bigint('resumes_at', { mode: 'number' }).notNull(),
  // Set when the customer resumed before resumes_at; null when it ran its course.
  resumed_early_at: bigint('resumed_early_at', { mode: 'number' }),
  created_at:    bigint('created_at', { mode: 'number' }).notNull(),
}, (t) => [
  index('idx-subscription_pauses-user_paused').on(t.user_id, t.paused_at),
]);

// ─── Lifecycle email flows (see config/lifecycle-flows.ts) ────────────────────

/**
 * Which lifecycle flow (1-4) each user is in. One row per user: the spec allows
 * at most one of flows 1-4 at a time, and entering a new flow overwrites the
 * row, which is what ends the previous one. `entered_at` is the clock every
 * delay in the flow is counted from.
 */
export const lifecycleFlowState = mysqlTable('lifecycle_flow_state', {
  user_id:     int('user_id').primaryKey(),
  flow:        int('flow').notNull(),
  // The event that started the flow, e.g. 'signed_up'.
  entry_event: varchar('entry_event', { length: 40 }).notNull(),
  entered_at:  bigint('entered_at', { mode: 'number' }).notNull(),
  // NULL while the flow is running. Set when the user exits (did what the flow
  // asks), finishes every email, or leaves for another flow.
  ended_at:    bigint('ended_at', { mode: 'number' }),
  end_reason:  varchar('end_reason', { length: 60 }),
  // JSON the flow carries for its whole run — flow 2 stores the audit taken at
  // audit_ready here, so all seven of its emails quote the same numbers.
  data:        text('data'),
  created_at:  bigint('created_at', { mode: 'number' }).notNull(),
  updated_at:  bigint('updated_at', { mode: 'number' }).notNull(),
}, (t) => [
  index('idx-lifecycle_flow_state-ended_at-flow').on(t.ended_at, t.flow),
]);

/** Append-only record of the lifecycle events the app emits (spec section 3). */
export const lifecycleEvents = mysqlTable('lifecycle_events', {
  id:          int('id').primaryKey().autoincrement(),
  user_id:     int('user_id').notNull(),
  event:       varchar('event', { length: 40 }).notNull(),
  // JSON-encoded; NULL when the event carries nothing.
  payload:     text('payload'),
  occurred_at: bigint('occurred_at', { mode: 'number' }).notNull(),
}, (t) => [
  index('idx-lifecycle_events-user_id-event').on(t.user_id, t.event),
]);

/**
 * One row per lifecycle email per flow run, whatever happened to it: sent, held
 * (a merge field was missing), skipped (condition not met, unsubscribed,
 * superseded) or failed (SMTP error, retried). The unique key is what makes a
 * send exactly-once — a sweep claims the row before it sends.
 */
export const lifecycleEmailLog = mysqlTable('lifecycle_email_log', {
  id:                int('id').primaryKey().autoincrement(),
  user_id:           int('user_id').notNull(),
  flow:              int('flow').notNull(),
  // lifecycle_flow_state.entered_at of the run this belongs to, so a user who
  // re-enters a flow later gets that flow's emails again.
  flow_entered_at:   bigint('flow_entered_at', { mode: 'number' }).notNull(),
  // e.g. 'flow1_email02' — also the utm_campaign value.
  email_key:         varchar('email_key', { length: 40 }).notNull(),
  // 'sending' | 'sent' | 'held' | 'skipped' | 'failed'
  status:            varchar('status', { length: 20 }).notNull(),
  reason:            varchar('reason', { length: 255 }),
  // 'marketing' | 'account' | 'transactional'
  category:          varchar('category', { length: 20 }).notNull(),
  // Stored rather than looked up, so changing the catalogue later never
  // re-counts history against the one-per-day limit.
  counts_toward_cap: boolean('counts_toward_cap').notNull().default(true),
  due_at:            bigint('due_at', { mode: 'number' }),
  attempts:          int('attempts').notNull().default(0),
  last_attempt_at:   bigint('last_attempt_at', { mode: 'number' }),
  sent_at:           bigint('sent_at', { mode: 'number' }),
  message_id:        varchar('message_id', { length: 255 }),
  created_at:        bigint('created_at', { mode: 'number' }).notNull(),
  updated_at:        bigint('updated_at', { mode: 'number' }).notNull(),
}, (t) => [
  uniqueIndex('udx-lifecycle_email_log-user-email-run').on(t.user_id, t.email_key, t.flow_entered_at),
  index('idx-lifecycle_email_log-user_id-sent_at').on(t.user_id, t.sent_at),
]);

/**
 * One row per Amazon Marketing Stream subscription (user × ad profile × dataset).
 *
 * Lives in the MAIN DB because the SQS poller sees every tenant's messages on shared queues
 * and needs a global lookup to route them. A message carries Amazon's numeric advertiser_id,
 * which nothing else in the system stores — so `advertiser_id` starts NULL and is learned by
 * the ingest worker the first time it matches one of the message's campaigns to this tenant.
 */
export const amsSubscriptions = mysqlTable('ams_subscriptions', {
  id:              int('id').primaryKey().autoincrement(),
  user_id:         int('user_id').notNull(),
  db_name:         varchar('db_name', { length: 100 }).notNull(),
  marketplace_id:  varchar('marketplace_id', { length: 50 }).notNull(),
  profile_id:      varchar('profile_id', { length: 50 }).notNull(),
  advertiser_id:   varchar('advertiser_id', { length: 50 }),
  // Ads API region: na | eu | fe
  region:          varchar('region', { length: 8 }).notNull(),
  dataset_id:      varchar('dataset_id', { length: 50 }).notNull(),
  subscription_id: varchar('subscription_id', { length: 255 }),
  destination_arn: varchar('destination_arn', { length: 512 }),
  // PENDING | ACTIVE | ARCHIVED | FAILED (mirrors Amazon's status where known)
  status:          varchar('status', { length: 32 }).notNull(),
  last_message_at: bigint('last_message_at', { mode: 'number' }),
  last_error:      text('last_error'),
  created_at:      bigint('created_at', { mode: 'number' }).notNull(),
  updated_at:      bigint('updated_at', { mode: 'number' }).notNull(),
}, (t) => [
  uniqueIndex('udx-ams_subscriptions-user-profile-dataset').on(t.user_id, t.profile_id, t.dataset_id),
  index('idx-ams_subscriptions-advertiser-mkt').on(t.advertiser_id, t.marketplace_id),
  index('idx-ams_subscriptions-mkt-status').on(t.marketplace_id, t.status),
]);

/**
 * Every email sent to a user (team notifications are not logged), for the admin
 * Email Logs page: 'sent' once SES accepts the message, 'failed' when the SMTP
 * call throws. Rows are deleted after EMAIL_LOG_RETENTION_DAYS (email-log.service.ts).
 */
export const emailLogs = mysqlTable('email_logs', {
  id:         int('id').primaryKey().autoincrement(),
  // Resolved from the recipient address at send time; NULL when no account has it.
  user_id:    int('user_id'),
  recipient:  varchar('recipient', { length: 255 }).notNull(),
  // Which email this was, e.g. 'OTP verification', 'Flow 2 · Email 01'.
  email_name: varchar('email_name', { length: 100 }).notNull(),
  subject:    varchar('subject', { length: 255 }),
  // 'sent' | 'failed'
  status:     varchar('status', { length: 20 }).notNull(),
  // The SMTP error, for a failed send.
  detail:     varchar('detail', { length: 255 }),
  // What the user received, for the page's View button: the From line, the exact HTML
  // (a text-only email is stored as escaped <pre>), and attachment file names (not contents).
  from_address:     varchar('from_address', { length: 255 }),
  body_html:        mediumtext('body_html'),
  attachment_names: varchar('attachment_names', { length: 500 }),
  sent_at:    bigint('sent_at', { mode: 'number' }).notNull(),
}, (t) => [
  index('idx-email_logs-sent_at').on(t.sent_at),
  index('idx-email_logs-user_id').on(t.user_id),
]);

/**
 * Activity monitoring (admin "User Activity" page): one row per page visit by a customer
 * (seller, organization, agency). Created when the page opens and kept alive by the browser's
 * heartbeat while someone is really there (tab visible, recent input): time on page =
 * last_seen_at - started_at (Unix seconds). Visits by Bid Bison staff (admin "Login as user",
 * account manager) and by an agency inside its client are kept too, marked by `actor_kind`,
 * but never count as the customer being active. Deleted after USER_ACTIVITY_RETENTION_DAYS
 * (90) by the nightly log-retention job. See services/user-activity.service.ts.
 */
export const userPageViews = mysqlTable('user_page_views', {
  id:           bigint('id', { mode: 'number' }).primaryKey().autoincrement(),
  user_id:      int('user_id').notNull(),
  // One page visit (browser generated).
  visit_id:     varchar('visit_id', { length: 64 }).notNull(),
  // Groups the visits made in one sitting (browser generated, 30 minutes without a ping = new).
  activity_id:  varchar('activity_id', { length: 64 }).notNull(),
  path:         varchar('path', { length: 200 }).notNull(),
  label:        varchar('label', { length: 100 }),
  started_at:   bigint('started_at', { mode: 'number' }).notNull(),
  last_seen_at: bigint('last_seen_at', { mode: 'number' }).notNull(),
  // 'owner' | 'admin' | 'account_manager' | 'agency'
  actor_kind:   varchar('actor_kind', { length: 20 }).notNull(),
  // The staff member's / agency's user id; NULL for the owner.
  actor_id:     int('actor_id'),
}, (t) => [
  uniqueIndex('udx-user_page_views-user-visit').on(t.user_id, t.visit_id),
  index('idx-user_page_views-user-started').on(t.user_id, t.started_at),
  index('idx-user_page_views-started').on(t.started_at),
]);

/**
 * The customer's own latest activity, one row per account (owner visits only), so the
 * overview never scans page visits. Kept apart from users.last_active_at, which is the
 * login stamp the lifecycle emails read. Written at most once a minute per account, plus on
 * every page open.
 */
export const userActivityStatus = mysqlTable('user_activity_status', {
  user_id:        int('user_id').primaryKey(),
  last_seen_at:   bigint('last_seen_at', { mode: 'number' }).notNull(),
  last_seen_path: varchar('last_seen_path', { length: 200 }),
}, (t) => [
  index('idx-user_activity_status-last_seen').on(t.last_seen_at),
]);

/**
 * B Mate: the admin-only AI assistant that reads a seller's account and, after the admin
 * confirms, makes changes on it. One conversation is about ONE seller account.
 */
export const bmateConversations = mysqlTable('bmate_conversations', {
  id:             int('id').primaryKey().autoincrement(),
  admin_id:       int('admin_id').notNull(),
  // The seller account this conversation is about.
  user_id:        int('user_id').notNull(),
  marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),
  title:          varchar('title', { length: 255 }),
  created_at:     bigint('created_at', { mode: 'number' }).notNull(),
  updated_at:     bigint('updated_at', { mode: 'number' }).notNull(),
  // Set when the admin deletes the chat from the list. The rows stay for audit.
  deleted_at:     bigint('deleted_at', { mode: 'number' }),
  // JSON list of change tool calls a reply could not propose (the card limit); "continue"
  // proposes them. NULL when nothing is left.
  pending_parts:  text('pending_parts'),
}, (t) => [
  index('idx-bmate_conversations-user').on(t.user_id, t.updated_at),
]);

/** Per-admin B Mate preferences. `confirm_small_changes` 1: small changes also wait for Confirm. */
export const bmateAdminSettings = mysqlTable('bmate_admin_settings', {
  admin_id:              int('admin_id').primaryKey(),
  confirm_small_changes: int('confirm_small_changes').notNull().default(0),
  updated_at:            bigint('updated_at', { mode: 'number' }).notNull(),
});

/**
 * Every turn, kept for audit: admins act on customer accounts here. `role` is the chat role
 * (user / assistant / tool); assistant turns that called tools keep the calls in `tool_calls`.
 */
export const bmateMessages = mysqlTable('bmate_messages', {
  id:              int('id').primaryKey().autoincrement(),
  conversation_id: int('conversation_id').notNull(),
  role:            varchar('role', { length: 16 }).notNull(),
  content:         text('content'),
  tool_calls:      text('tool_calls'),
  tool_call_id:    varchar('tool_call_id', { length: 100 }),
  created_at:      bigint('created_at', { mode: 'number' }).notNull(),
  // On the admin's message: how that turn went (the usage line under the chat box).
  turn_ms:         int('turn_ms'),
  input_tokens:    int('input_tokens'),
  output_tokens:   int('output_tokens'),
  /** Prompt size of the turn's last model call: how full the model's context was. */
  context_tokens:  int('context_tokens'),
  model:           varchar('model', { length: 64 }),
  ai_calls:        int('ai_calls'),
}, (t) => [
  index('idx-bmate_messages-conversation').on(t.conversation_id, t.id),
]);

/**
 * A change B Mate proposed. Nothing reaches Amazon until the admin presses Confirm: the
 * model can only create a `pending` row, and only the confirm endpoint executes it.
 */
export const bmateActions = mysqlTable('bmate_actions', {
  id:              int('id').primaryKey().autoincrement(),
  conversation_id: int('conversation_id').notNull(),
  admin_id:        int('admin_id').notNull(),
  user_id:         int('user_id').notNull(),
  marketplace_id:  varchar('marketplace_id', { length: 50 }).notNull(),
  tool:            varchar('tool', { length: 64 }).notNull(),
  args:            text('args').notNull(),
  // What will happen, in plain words, shown on the confirm card.
  summary:         text('summary').notNull(),
  // 'pending' | 'running' | 'done' | 'failed' | 'uncertain' | 'cancelled' (and 'question' /
  // 'answered' for ask_admin and pick_products). 'uncertain': Amazon gave no clear answer or
  // the run was interrupted; it is never run again on its own.
  status:          varchar('status', { length: 16 }).notNull(),
  result:          text('result'),
  created_at:      bigint('created_at', { mode: 'number' }).notNull(),
  decided_at:      bigint('decided_at', { mode: 'number' }),
}, (t) => [
  index('idx-bmate_actions-conversation').on(t.conversation_id),
]);

/**
 * A B Mate task: a job of several ordered steps that is persisted before anything runs, so it
 * outlives one HTTP request and a restart (services/bmate-task.service.ts). One task is about
 * ONE seller account and marketplace, started by one admin from one chat.
 *
 * status: 'planned' | 'running' | 'waiting' (a step needs the admin) | 'done' | 'failed' |
 * 'cancelled'.
 */
export const bmateTasks = mysqlTable('bmate_tasks', {
  id:              int('id').primaryKey().autoincrement(),
  conversation_id: int('conversation_id').notNull(),
  admin_id:        int('admin_id').notNull(),
  user_id:         int('user_id').notNull(),
  marketplace_id:  varchar('marketplace_id', { length: 50 }).notNull(),
  intent:          varchar('intent', { length: 64 }).notNull(),
  title:           varchar('title', { length: 255 }),
  status:          varchar('status', { length: 16 }).notNull(),
  steps_total:     int('steps_total').notNull().default(0),
  steps_done:      int('steps_done').notNull().default(0),
  summary:         text('summary'),
  error:           text('error'),
  created_at:      bigint('created_at', { mode: 'number' }).notNull(),
  updated_at:      bigint('updated_at', { mode: 'number' }).notNull(),
  finished_at:     bigint('finished_at', { mode: 'number' }),
}, (t) => [
  index('idx-bmate_tasks-user').on(t.user_id, t.status),
  index('idx-bmate_tasks-conversation').on(t.conversation_id),
]);

/**
 * One step of a task, run in `seq` order. A 'read' step calls a B Mate read tool. An 'action'
 * step points at a bmate_actions card (`action_id`): it runs only after the admin confirmed
 * that card, through the same runAction as Confirm, so a task never bypasses approval.
 *
 * status: 'pending' | 'running' | 'done' | 'failed' | 'uncertain' (a change that may have
 * reached Amazon; never re-run on its own) | 'skipped' | 'cancelled'.
 * failure: 'retryable' | 'permanent' | 'ambiguous'.
 */
export const bmateTaskSteps = mysqlTable('bmate_task_steps', {
  id:          int('id').primaryKey().autoincrement(),
  task_id:     int('task_id').notNull(),
  seq:         int('seq').notNull(),
  kind:        varchar('kind', { length: 16 }).notNull(),
  tool:        varchar('tool', { length: 64 }).notNull(),
  args:        text('args'),
  action_id:   int('action_id'),
  status:      varchar('status', { length: 16 }).notNull(),
  attempts:    int('attempts').notNull().default(0),
  failure:     varchar('failure', { length: 16 }),
  result:      text('result'),
  started_at:  bigint('started_at', { mode: 'number' }),
  finished_at: bigint('finished_at', { mode: 'number' }),
  // A read that failed for a passing reason may run again only from this time (backoff).
  not_before:  bigint('not_before', { mode: 'number' }),
}, (t) => [
  uniqueIndex('udx-bmate_task_steps-task-seq').on(t.task_id, t.seq),
]);

/**
 * Google Keyword Planner search volume, shared by every account (Google's figures do not
 * depend on the seller). One row per keyword, country (geo target) and language; refreshed
 * after 30 days (services/google-keyword.service.ts). `volume` NULL = Google had no figure.
 */
export const keywordVolumeCache = mysqlTable('keyword_volume_cache', {
  id:          int('id').primaryKey().autoincrement(),
  keyword:     varchar('keyword', { length: 191 }).notNull(),
  geo:         int('geo').notNull(),
  lang:        int('lang').notNull(),
  volume:      int('volume'),
  trend_pct:   decimal('trend_pct', { precision: 8, scale: 1 }),
  competition: varchar('competition', { length: 16 }),
  fetched_at:  bigint('fetched_at', { mode: 'number' }).notNull(),
}, (t) => [
  uniqueIndex('udx-keyword_volume_cache-kgl').on(t.geo, t.lang, t.keyword),
]);

/**
 * One-off messages for one account, shown once as a popup the next time the seller opens
 * Bid Bison (services/account-notice.service.ts). Written by the team (for example: "your AI
 * strategies were paused because several ran on the same campaigns"). `seen_at` is set only
 * by the seller's own session, never by an admin looking in through "Login as user".
 */
export const accountNotices = mysqlTable('account_notices', {
  id:         int('id').primaryKey().autoincrement(),
  user_id:    int('user_id').notNull(),
  kind:       varchar('kind', { length: 64 }).notNull(),
  title:      varchar('title', { length: 200 }).notNull(),
  body:       text('body').notNull(),
  cta_label:  varchar('cta_label', { length: 80 }),
  cta_path:   varchar('cta_path', { length: 200 }),
  created_at: bigint('created_at', { mode: 'number' }).notNull(),
  seen_at:    bigint('seen_at', { mode: 'number' }),
}, (t) => [
  index('idx-account_notices-user').on(t.user_id, t.seen_at),
]);

/**
 * Which seller accounts each account manager (users.user_type = 5) may open. Set by the
 * super admin on the Account Managers page; removing a row cuts the manager's access on
 * their next request (authMiddleware checks it, cached for a minute).
 */
export const accountManagerAccounts = mysqlTable('account_manager_accounts', {
  id:         int('id').primaryKey().autoincrement(),
  manager_id: int('manager_id').notNull(),
  seller_id:  int('seller_id').notNull(),
  created_by: int('created_by'),
  created_at: bigint('created_at', { mode: 'number' }).notNull(),
}, (t) => [
  uniqueIndex('uq-account_manager_accounts-pair').on(t.manager_id, t.seller_id),
  index('idx-account_manager_accounts-seller').on(t.seller_id),
]);

/**
 * Account manager invitations. Only the sha256 of the emailed token is stored; a token
 * works once (`accepted_at`) and until `expires_at`. Sending a new invite expires the
 * older ones for that manager.
 */
export const accountManagerInvites = mysqlTable('account_manager_invites', {
  id:          int('id').primaryKey().autoincrement(),
  user_id:     int('user_id').notNull(),
  token_hash:  varchar('token_hash', { length: 64 }).notNull(),
  expires_at:  bigint('expires_at', { mode: 'number' }).notNull(),
  accepted_at: bigint('accepted_at', { mode: 'number' }),
  created_by:  int('created_by'),
  created_at:  bigint('created_at', { mode: 'number' }).notNull(),
}, (t) => [
  uniqueIndex('uq-account_manager_invites-token').on(t.token_hash),
  index('idx-account_manager_invites-user').on(t.user_id),
]);

/**
 * Reports sent to an inbox on a schedule (services/scheduled-report.service.ts, list #93): the
 * PPC audit of one account and marketplace as a PDF or a slide deck, every week or month.
 * `slot_at` / `slot_attempts` / `claimed_at` make one send per slot even with two sweeps at once.
 */
export const scheduledReports = mysqlTable('scheduled_reports', {
  id:             int('id').primaryKey().autoincrement(),
  user_id:        int('user_id').notNull(),
  marketplace_id: varchar('marketplace_id', { length: 20 }).notNull(),
  name:           varchar('name', { length: 80 }).notNull().default(''),
  kind:           varchar('kind', { length: 8 }).notNull().default('pdf'),
  cadence:        varchar('cadence', { length: 8 }).notNull().default('weekly'),
  weekday:        int('weekday'),
  day_of_month:   int('day_of_month'),
  send_hour:      int('send_hour').notNull().default(8),
  timezone:       varchar('timezone', { length: 64 }).notNull().default('UTC'),
  period_days:    int('period_days').notNull().default(7),
  recipients:     text('recipients').notNull(),
  enabled:        int('enabled').notNull().default(1),
  created_by:     int('created_by'),
  created_at:     bigint('created_at', { mode: 'number' }).notNull(),
  updated_at:     bigint('updated_at', { mode: 'number' }).notNull(),
  deleted_at:     bigint('deleted_at', { mode: 'number' }),
  last_sent_at:   bigint('last_sent_at', { mode: 'number' }),
  last_status:    varchar('last_status', { length: 16 }),
  last_error:     varchar('last_error', { length: 300 }),
  slot_at:        bigint('slot_at', { mode: 'number' }),
  slot_attempts:  int('slot_attempts').notNull().default(0),
  claimed_at:     bigint('claimed_at', { mode: 'number' }),
}, (t) => [
  index('idx-scheduled_reports-user').on(t.user_id, t.deleted_at),
  index('idx-scheduled_reports-due').on(t.enabled, t.deleted_at),
]);

/**
 * An agency's look on the reports its clients receive (services/agency-branding.service.ts, list
 * #94): the name, two colours and a small logo (a PNG / JPEG data URL, at most 250 KB).
 * One row per agency; `version` changes on every save so cached reports are rebuilt.
 */
export const agencyBranding = mysqlTable('agency_branding', {
  user_id:    int('user_id').primaryKey(),
  name:       varchar('name', { length: 80 }).notNull(),
  primary:    varchar('primary_color', { length: 7 }).notNull(),
  accent:     varchar('accent_color', { length: 7 }).notNull(),
  logo:       mediumtext('logo_data'),
  version:    bigint('version', { mode: 'number' }).notNull(),
  updated_at: bigint('updated_at', { mode: 'number' }).notNull(),
});

/**
 * Reports eStore Factory (SellerQI) already fetched from Amazon and shares (POST /internal/v1/data/documents), waiting for ts_pipeline
 * (`crons/sharedDocuments.ts`), which, by BIDBISON_SHARED_ORDERS, compares them with what Bid Bison fetched or saves them instead.
 * `token` is a 3-day download token for `<ESF_BASE_URL><path>`; rows are deleted 7 days after they expire.
 */
export const esfSharedDocuments = mysqlTable('esf_shared_documents', {
  id:             int('id').primaryKey().autoincrement(),
  user_id:        int('user_id').notNull(),
  document_id:    varchar('document_id', { length: 24 }).notNull(),
  type:           varchar('type', { length: 32 }).notNull(),
  marketplace_id: varchar('marketplace_id', { length: 20 }).notNull(),
  range_from:     varchar('range_from', { length: 40 }).notNull(),
  range_to:       varchar('range_to', { length: 40 }).notNull(),
  rows_count:     int('rows_count').notNull().default(0),
  path:           varchar('path', { length: 255 }).notNull(),
  token:          text('token').notNull(),
  gzip:           boolean('gzip').notNull().default(true),
  expires_at:     bigint('expires_at', { mode: 'number' }).notNull(),
  /** pending | done | skipped | failed */
  status:         varchar('status', { length: 16 }).notNull().default('pending'),
  attempts:       int('attempts').notNull().default(0),
  note:           text('note'),
  created_at:     bigint('created_at', { mode: 'number' }).notNull(),
  processed_at:   bigint('processed_at', { mode: 'number' }),
}, (t) => [
  uniqueIndex('uq-esf_shared_documents-user-doc').on(t.user_id, t.document_id),
  index('idx-esf_shared_documents-status').on(t.status, t.created_at),
]);

/**
 * Central fetch: the last day all of a seller's data is complete for one marketplace, and the data windows, sent by eStore Factory
 * (POST /internal/v1/data/state, `services/esf-data-state.service.ts`). One row per user and marketplace; read by `getDataThrough`.
 */
export const esfDataState = mysqlTable('esf_data_state', {
  id:             int('id').primaryKey().autoincrement(),
  user_id:        int('user_id').notNull(),
  marketplace_id: varchar('marketplace_id', { length: 20 }).notNull(),
  country:        varchar('country', { length: 8 }).notNull(),
  through:        varchar('through', { length: 10 }).notNull(),
  windows:        text('windows'),
  updated_at:     bigint('updated_at', { mode: 'number' }).notNull(),
}, (t) => [
  uniqueIndex('uq-esf_data_state-user-mkt').on(t.user_id, t.marketplace_id),
]);
