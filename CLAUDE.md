# Bid-Bison — Codebase Reference

## Project Overview

Bid-Bison is a SaaS Amazon Advertising intelligence platform. It automates bid optimization, rule evaluation, campaign analytics, report syncing, and lifecycle email sequences for Amazon Sellers and Agencies.

**Active application — 3 components only:**
- `backend/` — Node.js/Express/TypeScript REST API
- `client/` — React SPA (Vite + TypeScript)
- `ts_pipeline/` — TypeScript report-sync daemon (no HTTP server, pure background worker)

**IGNORE ENTIRELY:**
- `server/` — legacy PHP/Yii2 app, not used anywhere in the active application
- `scripts/` — legacy Python Lambda scripts, not used anywhere in the active application

---

## Root Level

| File / Dir | Purpose |
|---|---|
| `docker-compose.yml` | Dev compose: client, backend, nginx, redis, MySQL, ts-pipeline |
| `docker-compose.prod.yml` | Production compose variant |
| `nginx/` | Nginx config for API reverse proxy |
| `caddy/` | Caddy server config (alternative to nginx) |
| `deploy/` | EC2/Docker deployment scripts |
| `CICD.md` | CI/CD documentation |
| `DEPLOY_EC2_DOCKER.md` | EC2 deployment guide |
| `SETUP-GUIDE.md` | Local setup guide |

---

## 1. Backend

**Root:** `backend/`
**Runtime:** Node.js ESM, TypeScript via `tsx` in dev and `tsc` for prod build.
**Package manager:** `pnpm@10.10.0`
**Key deps:** express 5, drizzle-orm, mysql2, bullmq 5, ioredis, jsonwebtoken, zod, bcrypt, nodemailer, stripe, multer, pdfmake, xlsx, helmet

**Scripts:**
```
dev    → tsx watch src/server.ts
build  → tsc
start  → node dist/server.js
db:*   → drizzle-kit commands
```

### 1.1 Entry Point — `backend/src/server.ts`

- Validates required env vars at startup (`JWT_SECRET`, `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `REDIS_HOST`); exits if any missing.
- Registers all BullMQ workers by side-effect imports.
- Starts `app.listen(PORT)`, then on first request fires:
  - `mainDbMigrationService.syncSchema()` — idempotent main-DB schema sync
  - `schedulerService.start()` — schedules all recurring BullMQ jobs for active users
  - `credentialConstraintService.enforceForAllTenants()` — backfills credential constraints
  - `schemaIndexBackfillService.ensureForAllTenants()` and `aiStrategyReportBackfillService.ensureForAllTenants()`
- Graceful shutdown: drains in-flight requests, force-exits after 10s on SIGTERM/SIGINT.

### 1.2 App Setup — `backend/src/app/app.ts`

Express middleware stack (order matters):

1. `helmet()` — security headers (CSP disabled; API-only)
2. `trust proxy 1` — correct IP behind Nginx
3. CORS — allows `https://members.bidbison.com`, `https://api.bidbison.com`, `CORS_ALLOWED_ORIGINS` env, localhost in dev
4. **Stripe raw body parser** — `POST /stripe/webhook` and `POST /api/v1/subscription/webhook` registered BEFORE `express.json()`
5. `express.json({ limit: '16mb' })` + `express.urlencoded`
6. `correlationMiddleware` — attaches `X-Correlation-ID` header
7. `apiLimiter` — 300 req/min per IP on `/api/v1`
8. All route groups mounted at `/api/v1`
9. `errorMiddleware` — global 4-arg error handler (registered last)

`agencyGuard = [authMiddleware, agencyStatusMiddleware]` is applied to all data routes (advertising, rules, AI, reports, targeting, day-parting, report-export, agency-broadcast).

### 1.3 Configuration — `backend/src/config/`

| File | Purpose |
|---|---|
| `db.ts` | mysql2 pool for main DB (`esf`). Exports `pool` (raw) and `db` (drizzle ORM). Pool size from `DB_POOL_LIMIT` (default 10, max 100). TINYINT(1) auto-cast to boolean. |
| `jwt.config.ts` | JWT config: secret from `JWT_SECRET`, issuer `bidbison`, audience `bidbison-app`, jwtId `bidbison-jwt`, 7-day expiry. Hard-fails in production if secret missing. |
| `rule-presets.ts` | "AI Strategies" preset catalog — pre-built bid strategies (Scale Winners, Harvest Keywords, Liquidate, etc.) that expand into master rule + ordered sub-rules. Conditions use multiples of target ACoS. |

### 1.4 Main Database Schema — `backend/src/db/schema.ts`

Drizzle ORM table definitions for the shared (`esf`) main database:

**`users`** — core user accounts:
- `id`, `stripe_id`, `parent` (agency FK), `name`, `seller_name`
- `user_type`: 1=SUPER_ADMIN, 2=AGENCY, 3=SELLER, 4=ORGANIZATION
- `email`, `password` (bcrypt), `photo`
- `db_name` — tenant DB name (e.g. `esf_db_a1b2c3d4e5_john_smith`)
- `migration_status`: 0=pending, 1=done, 2=failed
- `status`, `user_status`
- Amazon credentials: `amazon_advertising_client_id/secret/return_url/response/access_token/refresh_token/access_token_expiry/token_type`
- `stripe_status`: trialing/active/canceling/canceled/past_due/inactive
- `stripe_renewal_date` (Unix seconds)
- `email_subscribed`: 1=subscribed, 0=unsubscribed
- `country_code` — ISO country code derived from phone number
- Lifecycle timestamps (Unix seconds): `connected_at`, `last_active_at`, `first_click_at`, `sample_data_clicked_at`, `first_analysis_email_sent_at`, `integration_complete_email_sent_at`, `created_at`, `updated_at`, `deleted_at`
- `integration_complete_email_sent_at` — latch meaning "no integration email is owed": set when the "fully integrated" email is sent, and also set *without* sending for accounts that were already complete when the data-arrived email fired
- `data_fetch_paused_at` — set when a no-card seller's background fetching is cut off (30 days after signup); cleared, with a gap backfill, when a card-backed subscription goes live
- `sales_30d` / `sales_30d_usd` / `sales_30d_marketplace_id` / `products_count` / `sales_snapshot_at` — the admin Manage Users "Sales (30d)" column, precomputed by the `sales-snapshot` sweep so the list never queries tenant DBs. Multi-marketplace sellers show their highest-selling marketplace (compared in USD) and that marketplace's product count. Written without touching `updated_at`
- `brand_names` — every connected Amazon brand / account name of the account (tenant `user_credentials.credential_details.seller_name`, Advertising and SP-API, distinct, " | " joined, up to 1000 characters), so the Manage Users search finds an account by brand without reading tenant DBs. Written by `salesSnapshotService.syncBrandNames` (sales-snapshot sweep and its boot pass `syncAutopilotFlags`) and on SP / Ads connect and credential delete (`refreshBrandNames` in `user-setting.service.ts`); never touches `updated_at`. The search (`searchCondition` in `user-management.repository.ts`, also the export and the agency client list) matches the whole typed phrase in name, email, phone, campaign, seller_name, company_name and brand_names, and again with spaces, hyphens and underscores ignored on both sides ("sleep mate" finds "Sleep-Mate"); LIKE wildcards escaped (`utils/search-text.util.ts` `likeContains`, shared with the email logs search)
- `managed_plan_at` — set when an admin converts a self-serve seller to the **ESF Pro plan** (paid to eStore Factory outside Stripe); see "ESF Pro plan" in 4.4
- `autopilot_status` (`auto` / `suggest` = on, `paused`, NULL = never set up or off) / `autopilot_on_at` — the tenant's Autopilot state mirrored for Manage Users (row badge, "Autopilot" pill = `plan_status=autopilot`; "ESF client" pill = `plan_status=esf` = `managed_plan_at` set). Written by `autopilotService.syncAdminFlag` on save / pause / resume / circuit breaker / onboarding, and refreshed by the sales-snapshot sweep; status from `autopilotAdminStatus`
- `subscription_paused_until` — Unix seconds a customer-requested pause ends (mirrors Stripe `pause_collection.resumes_at`); paused only while in the future. Unrelated to `stripe_status = 'paused'`

**`emailClickEvents`** — lifecycle email CTA click audit trail:
- `id`, `user_id`, `link_type` (connect/sample_data/call_booking), `source_email` (email1..email4), `clicked_at`, `created_at`

**`subscriptionPlans`** — Stripe plan mirror:
- `id`, `name`, `stripe_price_id`, `stripe_product_id`, `price_monthly`, `price_yearly`, `billing_interval`, `trial_period_days`, `features` (JSON), `max_users`, `max_projects`, `is_active`

**`agencySellerMapping`** — agency↔seller many-to-many:
- `id`, `agency_id`, `seller_id`, `status`, `created_at`, `updated_at`, `deleted_at`

**`emailLogs`** (`email_logs`) — every email sent to a user, for the admin Email Logs page (team notifications are not logged):
- `user_id` (resolved from the recipient), `recipient`, `email_name`, `subject`, `status` (`sent` = SES accepted it / `failed` = SMTP error), `detail` (the error), `sent_at`
- `from_address`, `body_html` (the exact HTML sent; a text-only email as escaped `<pre>`), `attachment_names`: shown by the page's View button (`GET /admin/email-logs/:id`, sandboxed iframe, links switched off so the preview never counts as the user's click). Logs from before these columns have no body.
- Deleted after 30 days (`EMAIL_LOG_RETENTION_DAYS`) by the nightly `log-retention` job

**`account_manager_accounts`** — which seller accounts each account manager may open: `manager_id`, `seller_id`, `created_by`, `created_at`; UNIQUE (`manager_id`, `seller_id`). See 4.10.

**`account_manager_invites`** — invite links: `user_id`, `token_hash` (sha256 of the emailed token; the token itself is never stored), `expires_at` (7 days), `accepted_at`, `created_by`, `created_at`. A new invite expires the older ones.

### 1.5 Middleware — `backend/src/middleware/`

| File | Purpose |
|---|---|
| `auth.middleware.ts` | Verifies `Authorization: Bearer <JWT>`. Sets `req.user = { id, email }`. Sets `req.impersonated = true` for tokens with `imp` claim (admin "Switch Account"). Returns 401 on missing/invalid token. |
| `admin.middleware.ts` | Runs after authMiddleware. Loads user from DB, returns 403 if `user_type !== 1`. |
| `agency-status.middleware.ts` | Runs after authMiddleware. Calls `agencyAccessService.resolveAccessStateById`. Returns `403 AGENCY_INACTIVE` if user's agency is suspended. Bypassed for impersonated sessions. Fails open on DB errors. |
| `error.middleware.ts` | 4-arg global error handler (registered last). Hides 5xx details in prod. |
| `rate-limit.middleware.ts` | Three limiters: `authLimiter` (10 req/15 min), `apiLimiter` (300 req/min), `exportLimiter` (20 req/5 min). |
| `validate.middleware.ts` | Zod-based request validation factory. Validates body/query/params. Returns `400 { success: false, errors }`. Exports: `PaginationSchema`, `MarketplaceParamSchema`, `DateRangeSchema`, `IdParamSchema`. |

### 1.6 Controllers — `backend/src/controllers/`

| File | Handles |
|---|---|
| `auth.controller.ts` | signup, sendOtp, verifyOtp, login, forgotPassword, resetPassword, userToken, filterData, checkMigrationStatusById, getCountries |
| `advertising.controller.ts` | Campaigns, portfolios, ad groups, dashboard analytics, rules, report listings, product ads, bid suggestions, campaign creation |
| `user.controller.ts` | User CRUD (list, create, update, delete), agency management, export, country-stats pie chart |
| `user-setting.controller.ts` | Amazon credentials (SP-API, Advertising-API) — generate tokens, save profiles, delete |
| `subscription.controller.ts` | Plans, checkout, billing portal, status, usage, capabilities, cancel, reactivate, change plan, invoices, webhooks |
| `admin.controller.ts` | Queue health, failed jobs, job replay, queue pause/resume/drain, sync triggers, tenant diagnostics, metrics, circuit breakers, worker status, payment settings toggle |
| `ai.controller.ts` | Campaign health scoring, recommendations, anomaly detection, simulation, structural insights, optimization history, trend prediction |
| `agency-broadcast.controller.ts` | Broadcast AI strategy / rule / day-parting config to all agency clients |
| `marketplace.controller.ts` | Get marketplaces by credential / by region |
| `system-log.controller.ts` | Application and system event logs |
| `rule-preset.controller.ts` | AI strategy preset CRUD |
| `email-preference.controller.ts` | Unsubscribe via token |
| `email-track.controller.ts` | Click-tracking redirect for lifecycle email CTAs |

### 1.7 Services — `backend/src/services/`

| File | Purpose |
|---|---|
| `auth.service.ts` | Signup (OTP flow), login, JWT generation, password reset. On signup completion: provisions tenant DB, registers BullMQ jobs, starts launch trial. `toPublic()` sanitizer. |
| `db-provisioner.service.ts` | Creates per-user MySQL DB (`esf_db_<10hex>_<slug>`), updates `users.db_name`, enqueues `user-db-migration` BullMQ job. DB name safety: `^[a-z0-9_]+$` enforced. |
| `user-db-migration.service.ts` | Applies all tenant-DB table migrations from `migration/user_migrations/`. Also handles main-DB schema sync, credential constraints, index backfills. Idempotent. |
| `scheduler.service.ts` | At startup: fetches all active users, schedules all BullMQ recurring jobs with deterministic jitter (userId+marketplaceId hash → 0-59 min spread). |
| `mail.service.ts` | All email via nodemailer + AWS SES SMTP. Auto-generates plain-text from HTML. Adds RFC 8058 List-Unsubscribe headers for marketing emails. Sends: OTP, welcome, lifecycle emails 1-6, data-arrived, integration-complete, reconnect-required, weekly-performance, alerts, and the team notifications (new user, no-card alert, cancellation, daily digest). OTP/connected emails use `"Bid Bison" <${fromEmail}>` display name. |
| `subscription.service.ts` | Stripe integration: checkout, billing portal, status/details/cancel/reactivate/change, launch trial (no-card offer), webhook handling, usage metering. `mapUserStripeStatus()` maps raw Stripe status to internal values. `provisionManagedProPlan()` — agency-created clients get synthetic active subscription (no Stripe, synthetic IDs `managed_pro_<userId>`). |
| `advertising.service.ts` | Core campaign/keyword/targeting data queries from tenant DB. Also `getRuleDropDownData()` — returns STATIC hardcoded list of rule attributes and operators. |
| `agency-access.service.ts` | Resolves access state (active/inactive) for a user based on their or their agency's `stripe_status`. |
| `agency-broadcast.service.ts` | Applies AI strategy / rule / day-parting config across all clients in `agency_seller_mapping`. |
| `ai-optimization.service.ts` | Campaign health scoring, recommendations, anomaly detection, simulation. |
| `user-management.service.ts` | Admin user management (list, create, update, soft-delete, agency↔seller mappings, country stats). |
| `user-setting.service.ts` | Amazon credential management (SP-API OAuth exchange, Advertising-API OAuth, profile selection, storage in tenant DB). |
| `event-seeder.service.ts` | Seeds `system_event_processes` from `user_data_scheduler`. Runs at startup and hourly via `seederQueue`. |
| `first-analysis-email.service.ts` | Polls and sends "first analysis ready" email once new user's first data fetch settles. Also closes the integration-complete latch for accounts that owe no follow-up. |
| `integration-complete-email.service.ts` | Sweep (rides the first-analysis sweep): sends the "we have finished integrating everything" email once a large account's onboarding backlog drains. Owns the one-time rollout backfill of the latch. |
| `email-log.service.ts` | Admin Email Logs: `record()` (called by `mail.service` `send()` for every email given a `logAs` name — set on user emails only), `list()`, `purgeExpired()` (30 days). |
| `ops-digest.service.ts` | Builds the end-of-day team digest: recent signups with no Amazon connection and/or no card on file. |
| `report-export.service.ts` | Generates downloadable PDF/Excel reports from tenant DB data. |
| `structural-insight.service.ts` | Computes live structural insight for Email 5 (connected-insight email). |
| `system-log.service.ts` | Reads/queries application and system event logs. |
| `weekly-report-pdf.service.ts` | Generates weekly performance report PDFs. |
| `marketplace.service.ts` | Marketplace lookup utilities. |

### 1.8 Routes — `backend/src/routes/`

All routes prefixed `/api/v1` (health routes at root `/`).

| File | Key Endpoints |
|---|---|
| `auth.routes.ts` | `POST /sign-up`, `POST /send-otp`, `POST /verify-otp`, `POST /login`, `POST /forgot-password`, `PUT /reset-password`, `POST /check-migration-status`, `GET /countries`, `POST /user-token` |
| `user.routes.ts` | `GET /user/country-stats` (before `GET /user/:id` to avoid route shadowing), `GET /user/export`, `GET /user/`, `POST /user/`, `POST /user/:id`, `DELETE /user/:id`, plus agency routes and self-service profile routes |
| `advertising.routes.ts` | `/advertising/*` — campaigns, portfolios, ad groups, dashboard KPIs/trends, search terms, keywords, product ads, campaign management, placements, bid suggestions |
| `rule.routes.ts` | `/rule-management/*` — list, get, create, update, delete, toggle, run, get-logs, get-target-list, get-budget-events, **`GET /rule-management/get-create-rule-dd-values`** (static attribute/operator list for rule form) |
| `rule-preset.routes.ts` | AI strategy preset CRUD |
| `recommendation.routes.ts` | `/recommendations/*` |
| `ai.routes.ts` | `/ai/campaigns/health`, `/ai/recommendations`, `/ai/anomalies`, `/ai/simulate`, `/ai/insights`, `/ai/history`, `/ai/trends/:campaignId/:metric` |
| `subscription.routes.ts` | `/subscription/plans` (public), checkout, billing-portal, status, usage, capabilities, cancel, reactivate, details, upcoming-invoice, change-plan, invoices, update-payment-method, add-plan, webhook |
| `user-setting.routes.ts` | `/user-credentials`, credential generate/update/delete endpoints |
| `account-manager.routes.ts` | Admin: `GET/POST /admin/account-managers[/invite]`, `/:id/resend-invite`, `GET/PUT /:id/accounts`, `/:id/status`, `DELETE /:id`, `/assignable-accounts`. Public (auth-limited): `GET /account-manager/invite?token=`, `POST /account-manager/invite/accept`. Manager: `GET /account-manager/accounts`, `GET /account-manager/accounts/:id/switch`. Guards per route; mounted right after auth routes |
| `admin.routes.ts` | Queue health/management, sync triggers, tenant diagnostics, metrics, circuit breakers, worker status, payment settings toggle, `GET /admin/email-logs` (search, from/to unix seconds, status, paging) |
| `agency-broadcast.routes.ts` | `GET /agency/broadcast/marketplaces`, `POST /agency/broadcast/ai-strategy`, `POST /agency/broadcast/rule`, `POST /agency/broadcast/day-parting` |
| `email-preference.routes.ts` | `GET /unsubscribe?token=` (public, registered before auth) |
| `email-track.routes.ts` | `GET /email-track/click?token=` (public click-tracking redirect) |
| `report.routes.ts` | `/report/product-list`, `/advertisement-report-type` |
| `targeting.routes.ts` | Targeting data endpoints |
| `day-parting.routes.ts` | Day-parting configuration and execution |
| `report-export.routes.ts` | Report download endpoints (export rate-limited: 20/5 min) |
| `onboarding.routes.ts` | `GET /onboarding/status` — SP-API + Advertising-API connection state |
| `marketplace.routes.ts` | Marketplace lookup by credential / by region |
| `system-log.routes.ts` | Log query endpoints |
| `support.routes.ts` | `POST /support` — send support email |
| `health.routes.ts` | `GET /health`, `/health/queues`, `/health/workers`, `/health/tenants`, `/health/integrations`, `/health/liveness`, `/health/readiness` |

### 1.9 Repositories — `backend/src/repositories/`

| File | Queries |
|---|---|
| `user.repository.ts` | Main-DB `users`: findById, findByEmail, findActiveWithDb, upsertPendingSignup, verifyUserEmail, saveUserDb, updateMigrationStatus, setVerificationCode, etc. |
| `user-management.repository.ts` | Admin user queries: list with filters/pagination, softDelete (sets `status=0, deleted_at=now`), `getCountryStats()` (GROUP BY `COALESCE(NULLIF(country_code,''),'Unknown')`), agency mappings |
| `advertising.repository.ts` | Tenant-DB advertising table queries |
| `subscription.repository.ts` | Main-DB `subscription_plans` and `users.stripe_*`. Also manages tenant-DB `user_subscriptions` table via `ensureTenantTables()`. |
| `app-settings.repository.ts` | `app_settings` table: `payment_collection` toggle for no-card launch offer (`setStripeCollectCard()`). |
| `email-click-event.repository.ts` | Main-DB `email_click_events` |
| `event-seeder.repository.ts` | Tenant-DB `system_event_processes` / `user_data_scheduler` |
| `system-log.repository.ts` | Tenant-DB log tables |
| `user-setting.repository.ts` | Tenant-DB `user_credentials` |

### 1.10 Lib — `backend/src/lib/`

| File | Purpose |
|---|---|
| `tenant-db.ts` | `getTenantPool(dbName)` — creates/caches per-tenant mysql2 pool (default 5 conns, max 50). `evictTenantPool(dbName)` destroys stale pool. Validates db names: `^[a-z0-9_]+$` only. |
| `queue.ts` | All BullMQ queue instances + `QUEUE_NAMES` constants. 13 named queues (see section 5.5). |
| `amazon-advertising.client.ts` | `AmazonAdvertisingClient` — wraps Amazon Advertising API. LWA token refresh (including 403 force-refresh), chunked bulk updates and product-ad creation (100/batch), SP/SB/SD/TV CRUD, keyword/target bid updates, portfolio management, bid suggestions. Regions: na/eu/fe. |
| `stripe.client.ts` | `StripeClient` — Stripe SDK wrapper. Customers, checkout, subscriptions, billing portal, invoices, prices, products, webhook verification, `createTrialSubscription`. API version `2026-04-22.dahlia`. |
| `stripe-plans.ts` | The four-package registry (Starter / Growth / Scale / Unlimited), each with a monthly and optional yearly price, all env-driven. `TRIAL_PERIOD_DAYS` (14, card collected) / `YEARLY_TRIAL_PERIOD_DAYS` (60, yearly, card collected) / `NO_CARD_TRIAL_DAYS` (90, no card) / `effectiveTrialDays()`. `getFormattedPlans()` — builds the plan list from Stripe with a 10-min cache, falling back to DB rows. `ensureDbPlans()` — mirrors the registry into `subscription_plans` and deactivates retired rows. `resolvePlanKeyByPriceId()` — authoritative tier resolver. `invalidatePlanCache()` — drops the cache + seed latch. |
| `ai-provider.ts` | `AiProvider` — Anthropic Claude via `@anthropic-ai/sdk` (`claude-sonnet-5-5` default, override via `CLAUDE_MODEL`). Uses `CLAUDE_API_KEY`. Disabled gracefully if key absent. `complete()` returns token `usage` (cache reads and writes counted as input); `completeJson()` discards it — anything recording cost per call must use `complete()`. `opts.jsonSchema` becomes `output_config.format` (enforced structured output); `opts.effort` (`low` default, Autopilot planners `medium`); `opts.temperature` is ignored (Sonnet 5.5 rejects sampling params). `chatWithTools` takes and returns OpenAI-shaped messages (`tool_calls`, `role: 'tool'`) and converts them (`toClaudeMessages`); it runs `thinking: between_tools` and caches system + tools. Forced tool choice is a 400 on Sonnet 5.5, so `forceTool` / `requireTool` narrow the tools and ask in the system prompt with `tool_choice: auto`. A refusal (`stop_reason: refusal`) throws. The SDK retries 408/409/429/5xx twice. |
| `redis.ts` (`queues/redis.ts`) | Singleton IORedis with 5s-capped reconnect, throttled error logging (1 log/30s). `REDIS_TLS` env (default true). |

### 1.11 Utils — `backend/src/utils/`

Key utility files:
- `logger.ts` — chalk-colored structured logger, `LOG_LEVEL` env
- `amazon-oauth.ts` — LWA OAuth code exchange, advertising profile listing, region detection
- `marketplace.data.ts` — `MARKETPLACE_LIST`: 22 Amazon marketplaces with IDs, regions, currency codes
- `rule-engine.util.ts` — `evaluateRule`, `computeNewBid`, `computeNewBudget`, `computeNewPortfolioBudget`
- `condition-evaluator.util.ts` — evaluates rule conditions (ACoS, ROAS, clicks, etc.)
- `plan-access.util.ts` — `normalizePlanName()` (→ basic/pro/enterprise), `getPlanModules`, plan limits
- `unsubscribe-token.util.ts` — HMAC-signed unsubscribe token generation/verification
- `click-track-token.util.ts` — HMAC-signed click-tracking token. `ClickLinkType`: connect/sample_data/call_booking
- `job-id.util.ts` — `makeDailyJobId`, `makeMarketplaceJobId` for deterministic BullMQ job IDs
- `auth-token.ts` — JWT generation/verification
- `hash.ts` — bcrypt password helpers
- `otp.ts` — OTP generation, 600s TTL

### 1.12 Constants — `backend/src/constants/`

**`user-types.ts`:**
```
ROLE_SUPER_ADMIN = 1
ROLE_USER        = 2  (Agency)
ROLE_SELLER      = 3
ROLE_ORGANIZATION = 4
ROLE_ACCOUNT_MANAGER = 5  (Bid Bison staff, invite only)
```
String aliases: `user`/`agency` → 2, `seller` → 3, `organization` → 4.
Exports `isAgencyUserType()` (type === 2), `isSellerOrOrganization()`, `isAccountManager()` and `INTERNAL_USER_TYPES` ([1, 5]: staff, left out of customer lists, stats, the sales snapshot, digests, the no-card alert and the agency/subscription gates). Type 5 is deliberately not in the body aliases: a manager is only created by the invite flow.

### 1.13 Workers — `backend/src/workers/`

Each is a BullMQ `Worker`, registered by side-effect import in `server.ts`:

| File | Queue | What it does |
|---|---|---|
| `token-refresh.worker.ts` | `token-refresh` | Hourly LWA access token refresh for each tenant credential |
| `recommendation.worker.ts` | `recommendation-generation` | Generates bid/keyword recommendations |
| `rule-evaluation.worker.ts` | `rule-evaluation` | Evaluates all active rules: fetches entities, computes 30-day KPI aggregates, runs AND conditions, computes new bid/budget, deduplicates, calls Amazon API in 100-item batches, logs to `adv_applied_rule_logs` |
| `report-sync.worker.ts` | `report-sync` | Reads raw report data from tenant DB report tables and normalizes for rule evaluation |
| `campaign-sync.worker.ts` | `campaign-sync` | Syncs campaign list from Amazon Ads API into tenant DB `all_campaign_list` |
| `targeting-sync.worker.ts` | `targeting-sync` | Syncs targeting data from Amazon Ads API into tenant DB |
| `order-sync.worker.ts` | `order-sync` | Syncs order data from SP-API into tenant DB |
| `bid-sync.worker.ts` | `bid-sync` | Syncs current live bids (SP/SB/SD) into `all_targeting_list` for rule engine |
| `dayparting-execution.worker.ts` | `dayparting-execution` | Enables/pauses campaigns based on time-of-day day-parting config |
| `keyword-harvesting.worker.ts` | `keyword-harvesting` | Harvests new keywords from search term reports, adds to campaigns |
| `campaign-execution.worker.ts` | `campaign-execution` | Executes campaign creation/modification queued from the UI |
| `event-seeder.worker.ts` | `event-seeder` | Hourly job (`EVENT_SEEDER_CRON`, default `5 * * * *`): seeds `system_event_processes` from `user_data_scheduler`. ADV dates follow the profile's local day + `ADV_REPORT_SETTLE_HOURS` (default 3); each date is (re)fetched at most once per seeding day (`seedClock`). Advertising reports re-download the last 30 days nightly (`ATTRIBUTION_WINDOW_DAYS`) and the last 59 once a week on a per-account day (`ADV_RESTATEMENT_DAYS`, `isRestatementDay`, `utils/jitter.util.ts` `jitterDay`): Amazon credits invalid clicks back weeks later and keeps campaign reports 60 days |
| `email-sequence.worker.ts` | `email-sequence` | All lifecycle and alert email dispatch (emails 1-6, data-arrived, integration-complete, reconnect, weekly, alerts) plus the team notifications (`card-not-connected`, `ops-daily-digest`) |
| `first-analysis-email.worker.ts` | `first-analysis-email` | Periodic sweep (every 15 min): sends "first analysis ready" once new user's data settles, then runs the integration-complete sweep in the same tick |
| `user-db-migration.worker.ts` | `user-db-migration` | Runs full tenant DB schema migration for newly provisioned databases |
| `sales-snapshot.worker.ts` | `sales-snapshot` | Every 6h (`SALES_SNAPSHOT_CRON`, default `20 */6 * * *`), plus once at boot if no snapshot exists: per tenant, 30-day order sales (dashboard Total Sales definition) and product count (Product List definition) per marketplace → `users.sales_30d*` / `products_count` |

### 1.14 Migrations — `backend/src/migration/`

No manual SQL files. `user-db-migration.service.ts` reads `user_migrations/*.ts` Drizzle table definitions and applies `CREATE TABLE IF NOT EXISTS` + `ADD COLUMN IF NOT EXISTS` to every tenant DB. Fully idempotent.

**Key tenant DB tables (in `user_migrations/`):**

- **Advertising reports:** `sp/sb/sd/st_targeting_report`, `sp/sb/sd/st_campaigns_report`, `sp/sb_keywords_report`, `sp/sb_search_term_report`, `sp/sb_campaign_placement_report`, `sp/sb/sd_purchased_product_report`, `sp_advertised_product_report`, `sb/sd_gross_and_invalids`, plus `_v2` variants
- **Core lists:** `all_campaign_list`, `all_search_term_list`, `all_targeting_list`, `campaigns_list`, `sb_campaigns_list`, `campaign_portfolios`
- **Advertising assets:** `advertising_campaigns`, `advertising_campaign_ad_groups`, `advertising_keyword_targeting`, `advertising_negative_keywords`, `advertising_product_targeting`, `advertising_negative_product_targeting`, `advertising_product_ads`, `advertising_brand_ads`
- **Rules/automation:** `master_rule_data`, `rule_management`, `adv_applied_rule_logs`, `adv_rule_execution_logs`
- **Day-parting:** `adv_day_parting`, `day_parting_campaign`, `day_parting_configuration`, `day_parting_data`, `day_parting_history_logs`
- **SP-API/product data:** `fba_sales_and_traffic_report`, `fba_fulfilled_inventory`, `order_report_data`, `product_report_data`, `product_offer_data`, `merchants_listings_fyp_report`, `archived_inventory`, `stranded_inventory_data`, `brands`
- **Recommendations:** `recommendation_alerts_history`, `recommendation_alert_state`
- **Credentials/scheduler:** `user_credentials`, `user_data_scheduler`, `system_event_processes`, `user_system_event_log`
- **Finance:** `payment_billing_notifications`, `finance_data`, `stripe_subscriptions` (legacy, not used by runtime)
- **Logs:** `ad_group_update_log`, `campaign_update_log`, `keyword_update_log`

### 1.15 Environment Variables

**Required (server exits if missing):** `JWT_SECRET`, `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `REDIS_HOST`

| Variable | Purpose |
|---|---|
| `PORT` | Server port (default 3000) |
| `JWT_SECRET` | JWT signing secret |
| `DB_HOST/PORT/USER/PASSWORD/NAME` | Main MySQL credentials |
| `DB_POOL_LIMIT` | Main DB pool size (default 10) |
| `TENANT_DB_POOL_LIMIT` | Per-tenant pool size (default 5, max 50) |
| `REDIS_HOST/PORT/PASSWORD/DB/TLS` | Redis connection |
| `SMTP_HOST/PORT/USER_NAME/PASSWORD` | AWS SES SMTP |
| `SUPPORT_EMAIL` | From address for emails |
| `NOTIFY_EMAILS` | Comma-separated team inboxes for every internal notification (new signup, no-card alert, cancellation, daily digest). All of them are no-ops when unset. |
| `DEMO_CALENDAR_URL` | Booking link used by the demo CTA in user emails |
| `OPS_DIGEST_CRON` | Cron pattern for the daily team digest (default `59 23 * * *`) |
| `OPS_DIGEST_TZ` | Timezone for that pattern (default `Asia/Kolkata`) |
| `OPS_DIGEST_LOOKBACK_DAYS` | How far back the digest looks for signups (default 30) |
| `AI_PROGRESS_CRON` / `AI_PROGRESS_TZ` | Weekly AI progress report (PDF) to NOTIFY_EMAILS (default `0 10 * * 1` Asia/Kolkata) |
| `AI_HOLDOUT_PCT` | Share of keywords AI bid rules never change, the comparison group (overrides the code values in `utils/ai-holdout.util.ts`: `DEFAULT_HOLDOUT_PCT` 5, `LARGE_ACCOUNT_HOLDOUT_PCT` 3 at 10,000+ keywords; max 20, 0 = off). Unset = the code values |
| `OPS_DIGEST_MAX_ROWS` | Max rows rendered per digest section; the rest are counted as "+N more" (default 75) |
| `SALES_SNAPSHOT_CRON` | Cron pattern for the admin list's Sales (30d) / Products refresh (default `20 */6 * * *`) |
| `CARD_NUDGE_DELAY_HOURS` | Delay before the one-shot no-card team alert fires after signup (default 48) |
| `APP_URL` | Frontend URL (default `https://members.bidbison.com/dashboard`) |
| `API_URL` | Backend URL (default `https://api.bidbison.com`) |
| `LWA_APPLICATION_ID/CLIENT_ID/CLIENT_SECRET/RETURN_URL/ARN` | Amazon SP-API LWA credentials |
| `ADVERTISING_CLIENT_ID/CLIENT_SECRET/RETURN_URL` | Amazon Advertising API credentials |
| `AWS_ACCESS_KEY/SECRET_KEY` | AWS credentials for SP-API role assumption |
| `STRIPE_SECRET_KEY/PUBLISHABLE_KEY/WEBHOOK_SECRET/ENDPOINT_URL` | Stripe |
| `STRIPE_STARTER_PRICE_ID/PRODUCT_ID` | Starter package — $49/mo, 1 marketplace |
| `STRIPE_GROWTH_PRICE_ID/PRODUCT_ID` | Growth package — $79/mo, 2 marketplaces |
| `STRIPE_SCALE_PRICE_ID/PRODUCT_ID` | Scale package — $129/mo, 3 marketplaces |
| `STRIPE_UNLIMITED_PRICE_ID/PRODUCT_ID` | Unlimited package — $179/mo, unlimited marketplaces |
| `STRIPE_{STARTER,GROWTH,SCALE,UNLIMITED}_YEARLY_PRICE_ID` | Yearly price on the same Product (monthly × 10, 60-day trial). Optional per tier |
| `STRIPE_LEGACY_PRICE_IDS` | Comma-separated retired price IDs; resolve to `unlimited` |
| `CLAUDE_API_KEY` | Anthropic Claude API key (optional; AI features fall back to rule-based analysis if absent, B Mate refuses) |
| `CLAUDE_MODEL` | Override the Claude model (default `claude-sonnet-5-5`) |
| `GOOGLE_KEYWORD_PLANNER_API` | Google Keyword Planner credentials as one JSON: `{ developer_token, client_id, client_secret, refresh_token, customer_id, login_customer_id?, api_version? }` (default version `v26`). Or the separate `GOOGLE_ADS_DEVELOPER_TOKEN` / `_CLIENT_ID` / `_CLIENT_SECRET` / `_REFRESH_TOKEN` / `_CUSTOMER_ID` / `_LOGIN_CUSTOMER_ID` / `_API_VERSION`. Unset = keyword ideas use Amazon data only |
| `GDRIVE_CLIENT_ID` / `GDRIVE_CLIENT_SECRET` | Google OAuth client for the weekly-email Drive copy. An admin connects the Google account from Manage Users ("Connect Google Drive"); the refresh token is saved encrypted in `app_settings` (`gdrive_refresh_token`, key from JWT_SECRET). Scope `drive.file`. Consent screen must be Internal or published, or Google expires the token after 7 days. `GDRIVE_REFRESH_TOKEN` (env) is a fallback; a panel connection wins |
| `GDRIVE_REDIRECT_URI` | Overrides the OAuth redirect URI (default: APP_URL origin + `/google-drive-callback`, i.e. `https://members.bidbison.com/google-drive-callback`). Must be listed in the OAuth client's "Authorized redirect URIs" |
| `GOOGLE_DRIVE_SERVICE_ACCOUNT` | Alternative to OAuth: service account JSON key (raw JSON or base64). Needs `GOOGLE_DRIVE_WEEKLY_FOLDER_ID` in a Shared Drive it is a Content manager of (no storage of its own) |
| `GOOGLE_DRIVE_WEEKLY_FOLDER_ID` | Root folder for the copies. Optional with OAuth: unset = the app creates "Bid Bison weekly emails" in the signed-in user's My Drive (a hand-made folder needs the full `drive` scope). None of these set = no Drive copy |
| `META_CAPI_TOKEN` | Meta Conversions API token (`lib/meta-capi.ts`). Unset = server-side conversion events are a no-op |
| `META_PIXEL_ID` | Meta dataset id (default `1512950013707209`) |
| `META_GRAPH_VERSION` | Graph API version for CAPI (default `v21.0`) |
| `META_TEST_EVENT_CODE` | Events Manager test code — set only while testing, remove for go-live |
| `CORS_ALLOWED_ORIGINS` | Extra CORS origins (comma-separated) |
| `AUTOPILOT_BUDGET_PACER_LIVE` | `true` lets the monthly budget pacer change budgets/pause campaigns on Amazon. Unset = practice mode (computes and logs only) |
| `AUTOPILOT_HARVEST_CAMPAIGNS` | `true` lets Autopilot's harvesting put winners from automatic campaigns into one exact-match "BB Harvest" campaign per parent ASIN (created on "Do it for me", suggested on "Ask me first") and block them in the automatic ad group. Unset = off: today's routing (4.7a-2). Spends real money |
| `AUTOPILOT_HARVEST_LIVE` | `false` puts Autopilot's own harvesting/blocking rule back into dry run. Unset = live (the seller's Rule Book search-term rules stay dry run on the schedule either way) |
| `AMS_ENABLED` | `true` turns on Amazon Marketing Stream (subscriptions + SQS poller). Off by default |
| `AMS_ALLOWED_USER_IDS` | Comma-separated pilot allowlist for AMS; unset = everyone (same semantics as `AUTOPILOT_ALLOWED_USER_IDS`) |
| `AMS_AWS_ACCESS_KEY_ID/SECRET_ACCESS_KEY` | IAM user that may receive/delete on the AMS SQS queues. Unset → AWS SDK default chain |
| `AMS_DESTINATIONS` | JSON `{ na\|eu\|fe: { "sp-traffic"\|"sp-conversion"\|"budget-usage": { queueUrl, queueArn } } }` |
| `SP_APP_ROLES` | Comma-separated SP-API roles our developer app has been granted (e.g. `Brand Analytics`). Decides whether a seller whose report is refused is asked to reconnect (role granted) or told it is on our side (`utils/sp-report-access.util.ts`) |
| `NODE_ENV` | `production` enables strict mode |
| `LOG_LEVEL` | Logger level (default `info`) |

---

## 2. Client

**Root:** `client/`
**Framework:** React 18 + Vite 5 + TypeScript
**UI:** Ant Design 5
**Styling:** Tailwind CSS 3 + styled-components
**Charts:** ApexCharts (`react-apexcharts`), Highcharts
**Package manager:** `pnpm@10.10.0`

### 2.1 Entry Points

- `src/main.tsx` — renders `<ErrorBoundary><App /></ErrorBoundary>` into `#root`
- `src/App.tsx` — wraps `<ThemeProvider>` → `<ConfigProvider antd theme>` → `<AntdApp>` → `<NotificationInit>` → `<GlobalCommonContextProvider>` → `<AppRoutes>`

### 2.2 Routing — `src/app-routes.tsx`

Public routes (no auth):
- `/sign-in`, `/sign-up`, `/account-setup`, `/forgot-password`, `/reset-password`, `/callback-ads`

All other routes (`/` and `*`) → `<PageIndex>` (auth guard + app shell)

### 2.3 Auth Guard — `src/modules/pages/index.tsx`

- Checks `hasAuthToken()` → redirects to `/sign-in` if missing
- Checks `migration_status` (0 or 2) → redirects to `/account-setup`
- Checks `agency_state === "inactive"` → renders `<AgencyInactive>` lockout screen
- Renders: `<Sidebar>` + `<Header>` + `<PageRouter>` + `<Footer>`
- Default landing: admin (type=1) → `/manage-user`, agency (type=2) → `/user-accounts`, seller/org → `/dashboard`

### 2.4 Route Tables — `src/router/`

Route table selected at runtime by `localStorage.getItem("user_type")`:

**Admin routes (`manage-user.tsx`, user_type=1):**
- `/manage-user` → ManageUser
- `/manage-agencies` → ManageAgencies
- `/email-logs` → EmailLogs (every email sent to a user: search, date range, status; 30-day retention)
- `/ai-health` → AiHealth (every account the AI manages, problems first, "Measure" = impact against untouched keywords)
- `/account-managers` → AccountManagers (invite, assign accounts, resend, disable, remove)

**Account manager routes (`account-manager-route.tsx`, user_type=5):**
- `/my-accounts` → MyAccounts (assigned sellers, "Open account")

Public: `/accept-invite?token=` → set password, then `/sign-in?email=`.

**Agency routes (`agency-route.tsx`, user_type=2):**
- `/user-accounts`, `/setting`, `/profile`, `/support`, `/book-a-call`, `/subscription-plan`
- `/callbacksp`, `/callbackads` (OAuth callbacks)
- `/automation/rule-book`, `/automation/day-parting`

**Seller/Org routes (`user-route.tsx`, user_type=3 or 4):**
- `/dashboard`, `/campaign`, `/portfolio`, `/product-ads-list`, `/product-list`, `/ad-groups`
- `/keyword-report`, `/keyword-search-terms-report`, `/product-audience-targeting`, `/product-target-search-term`
- `/product-details`, `/recommendation-alerts`, `/add-amazon-account`
- `/setting`, `/subscription-plan`, `/support`, `/profile`, `/book-a-call`
- `/callbackads`, `/callbacksp`
- `/application-logs/central-log`, `/application-logs/system-error-log`
- `/ai-strategies`, `/automation/rule-book`, `/automation/day-parting`
- `/keyword-management/keyword-targeting`, `/advertisement-report`, `/placement`

### 2.5 Page Components — `src/modules/pages/`

| Directory | Content |
|---|---|
| `auth/` | Login, SignUp, AccountSetup (post-signup Amazon connection wizard) |
| `reset-password/` | ForgotPassword, ResetPassword |
| `dashboard/` | Main dashboard with campaign analytics KPIs |
| `campaign-management/` | Campaign listing, CRUD, bulk actions |
| `campaign-analytics-details/` | Ad group detail, product ads detail |
| `portfolio/` | Portfolio listing and management |
| `product-analytics/` | Product-level analytics |
| `targeting-report/` | Keyword report, keyword search terms, product-audience targeting, product-target search term |
| `keyword-management/keyword-targeting/` | Keyword targeting management |
| `advertisement-report/` | Advertisement report view |
| `placement/` | Placement report |
| `ai-strategies/` | AI strategy presets UI |
| `rule-management/` | Custom rule CRUD |
| `rule-book/` | Rule book view — `rule-book.tsx` is main page, `lib/add-rule.tsx` is the modal |
| `day-parting/` | Day-parting schedule configuration |
| `master-table/` | Recommendation alerts, product details |
| `setting/` | Profile, credentials, subscription, support (all tabs). Includes `lib/subscription-success.tsx`, `lib/cancel-payment.tsx` |
| `onboarding/` | SP-API + Advertising-API connection wizard |
| `add-amazon-account/` | Add new Amazon account flow |
| `sample-preview/` | Sample data preview for unconnected users |
| `user-accounts/` | Agency client management list |
| `admin/manage-user/` | Admin user management with "Users by Country" pie chart |
| `admin/manage-agencies/` | Admin agency management |
| `application-logs/` | Central log, system error log |
| `book-a-call/` | Demo booking page |
| `agency-inactive/` | Lockout screen for suspended agency accounts |
| `client-invitation/` | OAuth callback handler for ad credential linking |

### 2.6 Core — `src/core/`

**`api/httpClient.ts`** — Axios instance with base URL from `VITE_API_URL`.
- Request interceptor: injects `Authorization: Bearer <token>` from cookie
- Response interceptor: 401 → `clearSession()` + redirect `/sign-in`; 403 AGENCY_INACTIVE → sets `user_data.agency_state = "inactive"` in localStorage + dispatches `agency-inactive` custom event

**`api/endpointConfig.ts`** — `API_BASE_URL = VITE_API_URL || "https://api.bidbison.com/api/v1/"`

**`auth/tokenStorage.ts`** — Auth tokens stored in **cookies** (not localStorage).
- `getAuthToken()` — returns sub-user token for agency (type=2), main token for others, with fallback
- `clearSession()` — removes all auth cookies, clears localStorage, clears sessionStorage onboarding cache

**`storage/storageKeys.ts`** — All `STORAGE_KEYS` constants: `user_type`, `token`, `token_type`, `sub_user_token`, `temp_user_token`, `user_data`, `isAdmin`, `primary_marketplace`, `admin_data`, `selected_sub_user`, `sub_user_list`

### 2.7 API Layer — `src/apis/make-api-call.ts`

`MakeApiCall(url, method, data, withBearer, isFormData)` — compatibility shim, delegates to `httpClient.request`.

**Response shape from `MakeApiCall`:**
- Success: `{ status: true, data: <full response body>, message: string }`
- Failure: `{ status: false, message: string }`

The backend controller sends `res.json({ data })` → Axios gets `{ data }` as the response body → `MakeApiCall` wraps it as `{ status: true, data: { data } }`. So in the frontend: `response.data.data` = the actual array/object. **New code should use `httpClient` directly.**

### 2.8 Global Context — `src/commonContext.tsx`

`GlobalContext` provides:
- `data.user_data` — JSON string of logged-in user's public data
- `data.user_type` — "1" admin / "2" agency / "3" seller / "4" org
- `data.isAdmin` — "1" when admin
- `data.primary_marketplace` — default marketplace ID
- `data.admin_data` — admin session data
- `data.selected_sub_user` — agency switch-to-client state
- `data.selected_account` — selected advertising account (profile_id, account_name, credential_type, marketplace_id)
- `updateCommonGlobalVal()` — partial update
- `user_list` / `updateCommonUserListVal()` — client list for agency users

### 2.9 Shared Utilities — `src/config/index.tsx`

- `ENDPOINT` — API base URL
- `DateFormat = "MMM DD, YYYY"`, `DefaultPerPage = 10`
- `getArrayPayload(value)` — normalizes various API response shapes to arrays
- `getUserId()` — reads from `user_data` in localStorage

### 2.10 Rule Book — Important Notes

`src/modules/pages/rule-book/rule-book.tsx` loads dropdown data for the rule creation form. **The `isAllowed` check reads `stripe_status` from localStorage `user_data`** — if user is not trialing/active/canceling, ALL API calls including `GetAllDropdownValue()` are skipped and the form will show "No data" everywhere.

`GetAllDropdownValue()` calls `GET rule-management/get-create-rule-dd-values` which returns a **static hardcoded list** of attributes and operators — no DB query. Must be called for all user types (agency and non-agency) so the Attribute/Operator dropdowns populate.

---

## 3. ts_pipeline

**Root:** `ts_pipeline/`
**Purpose:** Standalone TypeScript daemon. No HTTP server. Replaces legacy Python Lambda functions. Polls tenant DBs for pending report events, requests and downloads Amazon reports, saves parsed data to tenant DB tables, syncs product images.

**Entry: `src/index.ts`** — Three cron jobs (overlap-prevention guards):
- **Requester** (`*/10 * * * *` or `REQUESTER_CRON_SCHEDULE`) → `runReportRequester()`
- **Downloader** (`*/5 * * * *` or `DOWNLOADER_CRON_SCHEDULE`) → `runReportDownloader()`
- **Image Syncer** (`0 */4 * * *` or `IMAGE_SYNCER_CRON_SCHEDULE`) → `runImageSyncer()`

On startup: resets events stuck IN_PROGRESS from previous container crash.

### `src/crons/`

- **`reportRequester.ts`** — Fetches users with pending events, connects to each tenant DB, resets stuck IN_PROGRESS events (>30 min watchdog), iterates pending `system_event_processes` rows, calls Amazon SP-API or Advertising API to create report requests, saves `report_id` back. Concurrency: `REQUESTER_WORKERS` (default 10).
- **`reportDownloader.ts`** — Polls events with `report_id`, checks if report is ready, downloads and parses, saves into tenant DB tables via savers.
- **`imageSyncer.ts`** — Syncs product images from Amazon Catalog API.
- **`queueLoop.ts`** — `PIPELINE_MODE=loop` (root `.env`; default `cron` = the two crons above): report requests and downloads without cron cycles. Users with pending work sit in one queue (`utils/userQueue.ts` `UserQueue`: due time per user, one slot per user at a time, refreshed from the master DB every `QUEUE_REFRESH_SECONDS` (60)). `PIPELINE_WORKERS` (10) x `USERS_PER_WORKER` (5) slots run all the time; a free slot takes the due user waiting longest and in one visit (`visitUser`): checks the due in-flight reports (`getDueInFlightEvents`: checked again after half their age since `requested_at`, 60 s to 10 min; Ads status checks all at once, `CHECKS_PER_VISIT` 100) and downloads/saves the ready ones one at a time (the savers' transactions share the connection); then requests new reports, Ads filling each profile's window (`ADV_REPORTS_PER_PROFILE` 30 in flight, `countInFlightByProfile`), all at once (`ADV_PARALLEL_PER_PROFILE` 10), SP one at a time under the SP limiter (`MAX_SP_EVENTS_PER_USER_REQUESTER`); then puts the user back due in 60 s, or drops it when nothing is pending. All Amazon calls share `MAX_PARALLEL_AMAZON_CALLS` (200, `utils/semaphore.ts`). An Ads profile Amazon answers 429 waits on its own (`ProfileBackoff`: 1 min doubling to 15). Every per-event rule is the crons' own: `requestEvent` (reportRequester) and `downloadEvent` / `runAfterEvents` (reportDownloader), which the crons now call too. `saveReportId` stamps `event_details.requested_at`. A `queue_stats` log line every minute (users, busy, visits, requested, checked, throttled, and the download results from `downloadEvent`'s optional `DownloadTally`: `downloaded` = finished = `saved` + `noData`, plus `notReady` (still being built) and `downloadFailed`; it used to count every attempt as downloaded, which read as several times the real rate). Shutdown stops taking users and lets visits finish (60 s cap). At most `DOWNLOADS_PER_VISIT` (20) ready Ads reports are saved per visit; with more left the user comes back in 5 s (`MORE_READY_RETURN_MS`). `PIPELINE_USER_IDS` (comma-separated) limits the loop to those users (pilot, local trial: `src/scripts/runQueueLoopFor.ts <minutes>` refuses to run without it). `lwaAuth.getLwaToken` shares one refresh between requests sent together (120 parallel requests made 120 refreshes). Probe (`src/scripts/probeAdvLimit.ts`, account 192, Nov 2026): one Ads profile took 10 to 200 report requests at once with no 429 (about 600 in a few minutes), then answered 429 to the next burst: a refilling budget, handled by `ProfileBackoff`. Review fixes (25 Nov 2026): a failed Ads status check keeps the report pending (it used to go to the downloader and fail), except a definite 4xx (not 429), which goes to the handler: a 404 (Amazon has no such report, seen 26 Nov 2026 on reports requested minutes earlier; held as "building" it filled all 30 slots of two accounts) forgets the id and requests a new report (`requeueLostReport`, spends a retry, FAILED after 3), in cron mode too; a visit past `CRON_MAX_RUN_MINUTES` is logged and past `CRON_HUNG_EXIT_MINUTES` the process exits (same hang guard as cron mode); profile tasks use `allSettled`; `getDistinctPendingProfiles` leaves out an empty `profile_id` (it matched every profile's events, requested twice, cron mode too; NULL-profile Ads events stay unrequested in both modes, as before); the due-time math is SIGNED; a user whose pending events are all unworkable (`getWorkableCount` = 0) is looked at every 10 min (`IDLE_RECHECK_MS`); `users.pending_reports` is written only when it changes. Seen once during a burst of 29 parallel requests: a Node `MaxListenersExceededWarning` (11 error listeners on a TLS socket), source not found; watch for it in the pilot.

- **Multi-day Ads reports** (`utils/advMultiDay.ts`, behind `ADV_MULTI_DAY_REPORTS=true` and the optional allowlist `ADV_MULTI_DAY_USER_IDS`; queue-loop mode only; off = the one-report-per-day pipeline): day events stay as they are, but the pending days of one report type (event name, profile, ad type, record type) are packed by `planAdvChunks` into reports of at most `ADV_MAX_REPORT_DAYS` (32: Amazon refuses endDate - startDate > 31, probed on 192 for SP/SB/SD), the newest recent day alone (yesterday arrives first), a `single_day` day alone. `requestEvent(ctx, type, event, chunk)` requests once and stamps `report_id` + `range_start` / `range_end` on every day (`saveChunkReportId`); retention-expired days are failed out of the chunk; a refused multi-day request is split into single days (`requeueAsSingleDays`); a transient error spends a retry per day, capped per row (`bumpRetryOrFail`). The downloader handles the report once for all its days (`handleAdvRangeReport`, members from `getEventsByReportId`, narrowed by type, profile and `event_date` range): building = all PENDING; 404 = all requested again; Amazon FAILED = split; a status check / download / save that breaks = the same report once more (`markReportRetry`, `save_retry`), then split. Rows are streamed (`streamAdvReportRows` + `utils/jsonArrayStream.ts`, never the whole file in memory), staged 500 at a time in a MySQL TEMPORARY table and replaced day by day (`saveAdvRowStream`: per day one transaction, DELETE ... JOIN on the table's own delete keys, equivalent to `deleteWhere`, then INSERT ... SELECT); a day with rows = DONE, without = NO_DATA. `countInFlightByProfile` counts distinct report_ids; status checks take one row per report (`getDueInFlightEvents` `onePerReport`, `onePerReport()`). Every multi-day log line carries `tag: 'multi_day'` and a `step` (`multiDayLog`: plan, request, adopt, retention, refused, transient, check, lost, amazon_failed, retry, split, saved, save, no_creds): `docker logs ts-pipeline 2>&1 | grep multi_day`. Validated on 192 (Nov 2026): 11 report types saved as 30-day reports with every day present and per-day rows equal to the stored ones (differences only Amazon's own restatements, e.g. impressions and invalid clicks, the same in every table); memory peak +0 to +67 MB per report. Earlier: a 30-day SP targeting report matched the 30 single-day reports exactly (rows, spend, clicks per day); built in 37 min; 42k rows = 45 MB of JSON (whole-file parse +180-200 MB RSS, which the stream avoids).

### `src/api/`

- `spApi.ts` — SP-API calls (report creation, download, STS role assumption via `aws4`)
- `advApi.ts` — Advertising API calls (report creation, download). `buildAdvReportBody()` constructs request body by campaign/report type.
- `lwaAuth.ts` — LWA token refresh

### `src/savers/`

- `spApiSaver.ts` — Parses SP-API reports, upserts into tenant DB tables (`fba_sales_and_traffic_report`, `order_report_data`, `product_report_data`, etc.)
- `advSaver.ts` — Parses Advertising reports, upserts into advertising report tables

### `src/db/`

- `masterDb.ts` — Pool for main (`esf`) database
- `userDb.ts` — `connectUserDb(host, user, pass, dbName)` — connects to individual tenant DB
- `queries.ts` — All SQL: `getUsersWithPendingReports`, `getPhase1Events`, `saveReportId`, `setEventFailed`, `resetStuckEvents`, `getSpCredentials`, `getAdvCredentials`, etc.

---

## 4. Key Architectural Patterns

### 4.1 Multi-Tenant Architecture

Every user gets their own MySQL database named `esf_db_<10hex>_<slug>` (e.g. `esf_db_a1b2c3d4e5_john_smith`), stored in `users.db_name`.

- **Provisioning:** `dbProvisionerService.provisionUserDb()` runs `CREATE DATABASE IF NOT EXISTS` at signup, then enqueues `user-db-migration` BullMQ job for full schema apply.
- **Connection pools:** `getTenantPool(dbName)` in `backend/src/lib/tenant-db.ts` — Map-based cache, default 5 conns/pool. Evict bad pools with `evictTenantPool()`.
- **DB name safety:** `assertSafeDbName()` enforces `^[a-z0-9_]+$` — never use raw user input in DB names.
- **Migrations:** Idempotent `CREATE TABLE IF NOT EXISTS` + `ADD COLUMN IF NOT EXISTS` from Drizzle table defs. No manual SQL files.
- **Main DB** (`esf` / `DB_NAME`): holds `users`, `email_click_events`, `subscription_plans`, `agency_seller_mapping` only.
- **Never dropped:** There is no `DROP DATABASE` in the codebase. Deleting a user only soft-deletes (`status=0, deleted_at=now`) the `users` row. The tenant DB persists and must be manually dropped if full cleanup is needed.

### 4.2 Authentication

- **JWT tokens:** 7-day expiry, signed with `JWT_SECRET`, issuer `bidbison`, audience `bidbison-app`.
- **Backend:** `authMiddleware` verifies Bearer token, sets `req.user = { id, email }`. `imp` claim = admin impersonation (`req.impersonated = true`).
- **Frontend:** Tokens in **cookies**, not localStorage. Agency users (type=2) use `sub_user_token` cookie when switched to a client; all others use main `token` cookie.
- **Auto-logout:** 401 response → `clearSession()` + redirect `/sign-in`.
- **Amazon token refresh:** `token-refresh.worker.ts` runs hourly to refresh LWA tokens before expiry.
- **Admin impersonation:** `POST /user-token` with target user ID → JWT with `imp: true`. Bypasses agency-status check.

### 4.3 User Types

| Code | Constant | Description |
|---|---|---|
| 1 | ROLE_SUPER_ADMIN | Full admin. Sees `/manage-user`, `/manage-agencies`. Can impersonate any user. Bypasses agency check. |
| 2 | ROLE_USER (Agency) | Agency account. Manages multiple seller clients. Home `/user-accounts`. Can broadcast rules/strategies. Access gated by `stripe_status` (inactive = locked). |
| 3 | ROLE_SELLER | Individual Amazon seller. Full product app. Has own tenant DB. |
| 4 | ROLE_ORGANIZATION | Same as seller, organizational account. |
| 5 | ROLE_ACCOUNT_MANAGER | Bid Bison staff invited by the super admin. Home `/my-accounts`. Opens only the seller accounts assigned to them, with full access except account settings. No tenant DB, no Stripe. See 4.10. |

### 4.4 Subscription / Plan System

Four Stripe packages (driven by env vars, defined in `lib/stripe-plans.ts`). Every tier ships the **full platform** — they are priced purely on how many Amazon marketplaces can be connected. Trial length is set by the card-collection mode, not by the tier (see below):

| Key | Price | Marketplaces | Env vars |
|---|---|---|---|
| `starter` | $49/mo | 1 | `STRIPE_STARTER_PRICE_ID` / `_PRODUCT_ID` |
| `growth` | $79/mo | 2 | `STRIPE_GROWTH_PRICE_ID` / `_PRODUCT_ID` |
| `scale` | $129/mo | 3 | `STRIPE_SCALE_PRICE_ID` / `_PRODUCT_ID` |
| `unlimited` | $179/mo | unlimited | `STRIPE_UNLIMITED_PRICE_ID` / `_PRODUCT_ID` |

**Yearly billing.** Each tier also has a yearly Price on the **same Product**, priced at monthly × 10 in Stripe (`STRIPE_<TIER>_YEARLY_PRICE_ID`, optional per tier). The registry holds up to 8 `EnvPlan`s; both prices of a tier share its `key`, so limits never depend on interval. Card-collected trial is **60 days** for yearly (`YEARLY_TRIAL_PERIOD_DAYS`), 14 for monthly; no-card mode still gives 90 to everything, and its signup auto-trial and agency-managed clients stay on the **monthly** price (`getEnvPlanByKey(key, interval = 'month')`). `changePlan` always prorates when the interval changes (Stripe resets the billing anchor), ignoring the client's `prorate: false`. The client filters by `billing_interval` in `mergePlans(livePlans, interval)` and shows a Monthly/Yearly toggle (`pricing/interval-toggle.tsx`) only when a yearly price exists; deep links take `?plan=<key>&interval=year`.

**Link offers (`?offer=BISON50`).** A marketing link may carry `?offer=<code>` beside `?plan=` (or alone). `capturePlanFromUrl` also stores it (`pending_offer_code` in sessionStorage, carried by `withPendingPlan`; NOT consumed when checkout starts, cleared on a verified checkout). The client forwards it as `offer_code` on `POST /subscription/checkout` only. Offers are defined in code: `OFFERS` in `lib/stripe-offers.ts` (BISON50 = 50% off, 3 months, first-time customers only). `ensureOffers()` (server start) makes Stripe match: creates the Coupon (id from the terms, `couponIdFor`, e.g. `offer_bison50_p50_m3`, since Stripe never lets a coupon's terms change) and the Promotion Code when missing, and deactivates any other active promotion code with that code; `enabled: false` deactivates it. New terms = new coupon on the next deploy; customers who redeemed keep theirs. `resolveOffer` honours only a defined, enabled code whose active Promotion Code is on that exact coupon and restriction (cached 10 min); `createCheckoutSession` then sets `discounts: [{ promotion_code }]`, **monthly prices only** (both intervals share one Product, so Stripe cannot restrict it; the code does). Yearly, unknown or expired codes = full price, never an error; when Stripe refuses the code at checkout (customer not first-time) the session is created again at full price. Not applied to change-plan, the no-card auto-trial or existing subscriptions. `GET /subscription/offer?code=` (public, display only) feeds `pricing/link-offer.tsx` (`useLinkOffer`, `OfferPrice` struck-through price, `OfferNote`), shown on the onboarding billing step and billing page only while there is no subscription.

A tier whose price+product pair is missing from the env is silently dropped from the catalogue. `STRIPE_LEGACY_PRICE_IDS` (comma-separated) lists retired prices (the old Pro/Management packages) so grandfathered subscribers still resolve to `unlimited`.

**Tier resolution:** `resolvePlanKeyByPriceId()` in `stripe-plans.ts` is authoritative — a Stripe price ID identifies exactly one package. `normalizePlanName()` (matches on display name) is a fallback only, for rows whose price left the registry.

**`users.stripe_status` values:**
- `trialing` — in trial
- `active` — paid and current
- `canceling` — active but set to cancel at period end
- `paused` — trial ended with no card on file (Stripe pauses the subscription) → **locked**
- `canceled` — ended
- `past_due` — payment failed
- `inactive` — manually set by admin for agency accounts

**Collect-card toggle** (`app_settings.stripe_collect_card`, toggled from the admin panel) sets **both** the trial length and whether a card is captured:
- **ON** (default) — **14-day** trial (`TRIAL_PERIOD_DAYS`). Checkout collects a card (`payment_method_collection: 'always'`) and Stripe auto-charges at trial end.
- **OFF** — **90-day** trial (`NO_CARD_TRIAL_DAYS`). Signup auto-starts a no-card trial on the **Starter** tier via `startTrialIfNoCardMode()`. With no payment method Stripe cannot charge, so it *pauses* the subscription at trial end (`end_behavior.missing_payment_method: 'pause'`) → `stripe_status = 'paused'` → account locked until a card is added. The longer runway is the point of the no-card offer.

`effectiveTrialDays(collectCard, planTrialDays)` in `stripe-plans.ts` is the single resolver. `GET /subscription/plans` overlays the effective length onto `trial_period_days`, so **no UI copy hardcodes a trial length** — the client reads it via `trialDaysFrom()` in `client/src/modules/pages/pricing/plans-data.ts` (`DEFAULT_TRIAL_DAYS` is a loading fallback only).

**Adding a card to an existing subscription:** `POST /subscription/payment-method-session` opens a **setup-mode** Checkout (regular checkout refuses when a live subscription exists). On `checkout.session.completed` with `mode === 'setup'`, the backend attaches the card as the default and, if the subscription was paused, calls `stripeClient.resumeAndCollect()`: `subscriptions.resume` (billing anchor now) only opens a pending update and an invoice, and the subscription stays `paused` until that invoice is paid; Stripe did not charge it by itself (user 370, Nov 2026: card added, invoice open with its PaymentIntent in `requires_confirmation`, account still locked), and resume takes no `payment_behavior`. So the invoice is paid off session with the default card, the subscription is re-read, and `resumed` is true only when it is no longer paused; otherwise the log names the reason (decline code, `authentication_required`) and the hosted invoice URL the customer can pay on. An unpaid pending update expires after about 23 h. `changePlan` resumes the same way. When the account is still paused WITH a card on file (payment declined, 3D Secure, or a card added before this fix), the billing page shows "Pay and restore access" (and "Use a different card") instead of "Add payment method": `POST /subscription/pay-to-resume` (`payToResume`) retries `resumeAndCollect` with the card on file and, when the bank wants 3D Secure or it is declined, returns the hosted `invoice_url` the page opens. The locked screen says "Go to Billing" for paused and past-due accounts. `GET /subscription/details` carries `payment_card` (`stripeClient.getDefaultCard`: brand, last 4, expiry; one customer read, replacing the old `hasDefaultPaymentMethod` call there), shown as a "Payment method" tile (`CardBadge`: the brand icon in its colour, e.g. the blue Visa `fab fa-cc-visa`, then `•••• •••• •••• 2127`; no expiry) and named in the paused alert ("Visa ending 2127").

**Grandfathered subscribers (retired Pro / Management prices).** Their price IDs live in `STRIPE_LEGACY_PRICE_IDS`, so `resolvePlanKeyByPriceId` maps them to `unlimited` — no marketplace cap, full capabilities. Their subscription behaves like any other: a 90-day no-card trial pauses at trial end (`stripe_status = 'paused'`) and the account locks.

Migration path, in both the trialing and paused states:
- `getSubscriptionDetails` returns `is_legacy_plan: true` (price not in the current registry), which makes the billing page render the four packages under **"Move to a Current Plan"** alongside the existing subscription.
- `changePlan` accepts `paused`/`past_due` (`LIVE_SUBSCRIPTION_STATUSES`), not just active/trialing — otherwise a paused legacy account could only resume onto a retired price. Stripe preserves `trial_end` across a price change, so switching mid-trial keeps the original end date.
- After the price change, if a card is already on file, `changePlan` calls `resumeSubscription()` so picking a package actually clears the lockout. If there is no card, the account stays paused until `payment-method-session` supplies one — which then resumes it on the **new** price.

**Agency client plan:** `provisionManagedProPlan()` — agency-created clients get a synthetic active subscription on the **`unlimited`** tier (no real Stripe transaction, so they never hit the marketplace cap). Writes `stripe_status = 'active'` directly, creates `user_subscriptions` row with synthetic IDs (`managed_pro_<userId>`).

**ESF Pro plan (admin-granted):** Manage Users → Actions → *Convert to Pro plan* (`POST /admin/users/:id/managed-plan { enabled }`, `subscriptionService.grantManagedPlan` / `revokeManagedPlan`). For a seller/organization (not agency-managed) who paid eStore Factory directly. Grant: latches `users.managed_plan_at` first, cancels every live Stripe subscription immediately (rolls the latch back and changes nothing if Stripe refuses), then runs `provisionManagedProPlan(userId, { source: 'admin', force: true })` — same synthetic `unlimited` plan as agency clients, `stripe_status = 'active'`. While the latch is set, `handleWebhook` ignores **every** Stripe event for that customer (otherwise the `subscription.deleted` the grant itself triggers would mark the account cancelled), and the account is excluded from the no-card team alert and the daily digest. Remove: managed row → `canceled`, `stripe_status = 'canceled'`, latch cleared — the account is locked until the customer subscribes through Stripe again. The list shows a "★ Pro (ESF)" badge.

**Admin menu rule (Manage Users → Actions, sellers/orgs not agency-managed):** a customer on a live plan — `active` / `trialing` / `past_due` / `canceling`, or the ESF Pro plan — gets **Cancel subscription**; everyone else (paused, cancelled, no plan) gets **Convert to Pro plan**. A **trial** gets both (converting cancels its Stripe trial). `grantManagedPlan` refuses paying accounts (`active` / `past_due` / `canceling`) server-side too. Cancel: `POST /admin/users/:id/cancel-subscription { when: 'period_end' | 'now' }` → `adminCancelSubscription`, which runs the customer's own `cancelSubscription` (recorded, team notified, cancel emails, reason "Cancelled by admin"); an ESF Pro plan can only end `now` (`revokeManagedPlan`), and a `canceling` plan only sooner.

**SP campaign bidding (v3):** `AmazonAdvertisingClient.toV3Campaign` sends `dynamicBidding { strategy, placementBidding }` (v3 has no `bidding`; the old v2 shape was silently ignored), merged with the live values by `mergeDynamicBidding` because v3's placement list replaces the old one. `getCampaignBidding` reads via `POST /sp/campaigns/list` (the v2 GET returns 404). `portfolio_id` on `updateCampaign` now reaches Amazon.

**Campaign creation per ad type** (`advertisingService.createCampaign`, shapes in `utils/campaign-create.util.ts`, checked against Amazon's OpenAPI specs and probed live with invalid payloads):
- SP: v3 throughout. Bidding strategy and placement boosts (`campaign_data.bidding_strategy`, `placement_adjustments { top, rest, product }`, held at the account placement limit) are sent as `dynamicBidding` (`mergeDynamicBidding`); the v2 `bidding` sent before was ignored, so every campaign got Amazon's default strategy (Sleep Mate, Nov 2026, verified live on 192). A negative keyword with `level: 'campaign'` goes to the campaign. Product/category targets go to v3 `/sp/targets` (`createSpTargetingClauses`, UPPER_SNAKE types via `toSpTargetType`); the old `/v2/sp/targets` answers 404. Campaign dates are YYYY-MM-DD (`toV3Date`).
- SD: `/sd/campaigns|adGroups|productAds|targets`, plain arrays, lower-case state, YYYYMMDD dates, `tactic` (T00020 contextual from the page) and `costType` (REACH = vcpm, else cpc), ad group `bidOptimization`. Products by SKU. No target chosen = `similarProduct`. SD has no keywords.
- Sponsored TV: `/st/*` with `vnd.st*.v1` media types (`/tv/*` is not an Ads API route). Budget in `budgetSettings`, costType CPM, targets are categories/genres only. Ads need a video, which the app cannot upload: the result carries a `notes` line saying to add it in the Amazon console.
- Keywords, targets, negatives and SD product ads created with a campaign are each recorded as an audit event (`countEvent`), so a refusal shows in the result instead of only in the log. The SD/TV wizards send their picked products/targets with the ad group (`client/.../campaign-creation/with-picks.ts`).
- **Targeting pickers:** `GET new-campaign-creation/targeting-list?ad_type=SD|TV&asins=` (`getNewCampaignTargetingList`). SD: the `similarProduct` segment, then Amazon's recommended categories and products for the picked ASINs (`/sd/targets/recommendations`, v3.4). TV: the 28 content genres from the ST spec (`STV_GENRES`, no API call). Client `campaign-creation/targeting-picker.tsx` replaces the old mock-up targeting steps.
- **SD audiences (T00030):** the SD wizard's targeting step asks "Who should see the ads?" (contextual T00020, or audiences T00030; switching clears the picks). For T00030 the list leads with `sdAudienceItems`: remarketing (viewed / bought your products, viewed similar, bought related, with Amazon's lookbacks), shoppers who viewed a recommended category, and Amazon's own audiences (recommendations with typeFilter CATEGORY+AUDIENCE; adding PRODUCT is refused for T00030). Audience picks carry Amazon's whole `expression`, passed through by `with-picks.ts` and `toSdTargets`. Verified live (all four clause kinds created, then archived).
- **SP auto targeting groups:** Amazon creates the four groups (close / loose match, substitutes, complements) with an AUTO ad group and they cannot be created (SP v3 spec), so `createCampaign` lists them (`listSpTargetsInAdGroup`) and applies the wizard's per-group bid and on/off (`autoGroupChoices` / `autoGroupUpdates`). With per-group bids the ad group default is the highest switched-on group bid (`autoDefaultBid`), never the old 0.02 fallback. Verified live (paused test campaign, archived).
- **SP keyword suggestions:** `/sp/targets/keywords/recommendations` v4 (`vnd.spkeywordsrecommendation.v4+json`; v2 is 404, v3 bids BROAD only). v4 bids are MINOR currency units; `groupKeywordRecommendations` gives one row per keyword with `bid_info.BROAD|PHRASE|EXACT` in major units, falling back to the account's 30-day CPC. Verified live.
- **ASIN lists** (product targets, negative products): `check-product-targeting-by-asin` returns `{ records, invalid }` for every well-formed ASIN, ours or a competitor's (`parseAsinList`); keyword and negative keyword boxes split on commas and new lines (`client/src/utils/keyword-list.ts`).
- **SP suggestions** (product and category, SP wizard step 5) moved to v3 (`/sp/targets/products/recommendations`, `/sp/targets/categories/recommendations`; the v2 routes answer 404). Amazon gives no title, picture or bid for a suggested ASIN, so `suggested_bid` is the account's 30-day SP CPC (`accountAvgCpc`, from the DB).
- **Sponsored TV video** (`POST /advertising/st/video`, multipart `video`, disk storage, 500MB; nginx raises the body limit for this one route): checked BEFORE Amazon is called, in the browser (`tv-video-upload.tsx`: type, size, length, frame size, 16:9) and on the server (`utils/mp4-probe.util.ts` reads the MP4 boxes, no ffprobe; `utils/stv-video.util.ts` applies Amazon's Streaming TV spec: H.264/MPEG-4, AAC, 1920x1080+, 16:9, 23.976-29.97 fps constant, 8 Mbps+ (warning under Prime Video's 15), audio 192 kbps+ / 44.1-48 kHz / stereo, per-marketplace lengths). Then `/assets/upload` -> PUT (streamed) -> `/assets/register` (VIDEO, BACKGROUND_VIDEO; file name must match `[\w]+\.mp4`). Creating the campaign then adds an ST ad (landing page `SKU_DP`: sellers are refused `ASIN_DP`) and the creative (`/st/creatives`, assetId + version). Amazon reviews the video (`PENDING_REVIEW`).
- **Verified live (Oct 2026, account 192, paused test campaigns, then archived):** SP with keywords + negative + product ad, SP with ASIN and category targets, and SD (campaign, ad group, product ad, `similarProduct` target) were all created and read back from Amazon as sent. Sponsored TV: campaign and ad group create; Amazon refuses `ASIN_CATEGORY_SIMILAR_TO` ("not currently supported") although the spec lists it, so TV targets are content genres only (`CONTENT_CATEGORY_SIMILAR_TO`, verified). Amazon rules met on the way: an SP ad group takes keywords OR product targets, not both; an SD bid must be under half the daily budget; TV has a minimum budget ($1 refused, $100 accepted).
- **Sponsored Brands keywords:** `/sb/keywords` create takes lower-case match types and no `state` (both refused otherwise, verified live with a paused SB video test campaign, then archived). Adding keywords to an existing campaign (`createKeywords`) sends SB campaigns' keywords to the SB route (they went to SP and were refused); a failed harvest-log write no longer reports created keywords as failed.
- **Archiving through the API:** SP is `POST /sp/campaigns/delete` (v3 update refuses state ARCHIVED); SD is `PUT /sd/campaigns` with `state: 'archived'`; Sponsored TV cannot be archived or deleted through the API ("not supported ... on the DSP path"), only paused or given an end date.
- **Keyword/target bid and on/off edits report Amazon's answer** (`updateKeywordBids` / `updateKeywordStates`): only ids Amazon accepted are written to `all_targeting_list` and counted as applied; refusals carry Amazon's reason, and the controller returns `422` with it when nothing was applied (`sendMutationOutcome`), so pages no longer say "Updated Successfully" for a refused change. SB product/category targets (`targeting_type` TARGETING_EXPRESSION or `is_target`) go to `PUT /sb/targets` (`{ targets: [...] }`, numeric ids, Accept `vnd.updatetargetsresponse.v3`, answer keyed by `targetRequestIndex`, `normalizeSbTargetUpdate`), not to `/sb/keywords`. bid-sync now also reads SB target bids (`listAllSbTargets`, `POST /sb/targets/list`); they used to show 0.
- `createCampaign` returns `campaign_id` (it was only inside the audit payload, which the summary drops), and Amazon's reason for a refusal is read wherever it is put (`amazonReason`).

**Marketplace cap enforcement:** `subscriptionService.assertCanConnectMarketplace()` runs in `user-setting.service.ts` before inserting a *new* Advertising-API credential; over-cap connections get `403 MARKETPLACE_LIMIT_REACHED`. Reconnecting an already-counted marketplace is never blocked. `GET /subscription/capabilities` returns `limits.max_marketplaces` + `usage.marketplaces_used`.

**Access gating.** Two independent guards, both in the `dataGuard` chain (`app.ts`):
- `agencyStatusMiddleware` → `403 AGENCY_INACTIVE` (loads the user row once, into `req.accessUser`/`req.agencyAccessState`)
- `subscriptionStatusMiddleware` → `403 SUBSCRIPTION_REQUIRED` for sellers whose status isn't trialing/active/canceling. Skips admins, agencies and agency-managed clients — for those `stripe_status` is a manual admin switch, not a Stripe state.

Both fail **open** on DB errors. Un-guarded (so a locked user can still fix their account): subscription, auth, user, user-setting, onboarding, marketplace, support.

**The frontend gate:** `client/src/core/auth/subscriptionAccess.ts` — `isSubscriptionBlocked()` mirrors the middleware, `isUnlockedPath()` holds the allow-list. `PageIndex` renders `<SubscriptionLocked/>` for blocked sessions, and the axios interceptor listens for `403 SUBSCRIPTION_REQUIRED` to catch a trial expiring mid-session.

**Customer pause (30 / 60 / 90 days)** — offered inside the cancel dialog, as an alternative to cancelling. **Not** the same as `stripe_status = 'paused'` (trial ended without a card, which locks the account): a customer pause uses Stripe `pause_collection` (`behavior: 'void'`, `resumes_at`), so the subscription stays `active` and nothing in the access gates changes.
- Eligible: Stripe-billed, `active`, **monthly**, not `cancel_at_period_end`, not already paused, and fewer than **3 pauses in the trailing 365 days** (`getPauseEligibility` in `subscription.service.ts`; history in main-DB `subscription_pauses`).
- `POST /subscription/pause` `{ days, reason }` / `POST /subscription/resume` (early). State lives in `users.subscription_paused_until`; `syncSubscriptionFromStripe` mirrors it from `pause_collection` on every webhook, which is how the automatic end at `resumes_at` lands. Cancelling while paused lifts the pause first. A pause is not a cancellation: no cancel record, no cancel email flow; the team gets `sendSubscriptionPausedNotification` instead.
- While paused, `subscriptionPauseGate` (`services/subscription-pause-gate.service.ts`) skips every job that changes Amazon: rule-evaluation, keyword-harvesting, autopilot, campaign-execution. Day-parting is not skipped but runs at multiplier 1.0, which restores bids to `original_bid` and then idles. Report syncing continues. UI-triggered writes are not blocked server-side; the client covers every non-unlocked page with the non-dismissable `SubscriptionPausedModal` (rendered by `PageIndex`, gated by `shouldShowPausedPopup` in `core/auth/subscriptionAccess.ts`).

**No-card data-fetch cut-off** (`services/data-fetch-gate.service.ts`). Separate from the UI lock above. A seller/organization with no live card-backed subscription (`trialing`/`active`/`canceling`) gets **30 days** of normal background work from `users.created_at`, then all of it stops: event seeding, the ts_pipeline report fetch and image sync, and every per-user worker (syncs, rules, dayparting, harvesting, recommendations, token refresh, weekly-performance email). Admins, agencies and agency-managed clients are never gated. When a card makes the subscription live, the Stripe webhook (plus the nightly `seedAll` as a safety net) runs `eventSeederService.reconcileFetchState`: it clears `users.data_fetch_paused_at`, re-opens `previous_days` at **60** (the Sponsored Brands history limit, so every report type can serve it) and seeds immediately. Each report keeps its usual skip rule inside that window: snapshot SP reports fetch only the missed days, while advertising and orders reports re-download the whole window once (overwriting, not duplicating). The same rule lives in SQL as `FETCH_ALLOWED_SQL` in `ts_pipeline/src/db/queries.ts`; keep the two in sync.

**Tenant subscription table:** `user_subscriptions` (per-tenant DB, created by `ensureTenantTables()`). The `stripe_subscriptions` table in tenant DBs is a legacy migration artifact — not used at runtime.

### 4.5 BullMQ Job Queues

All queues share one IORedis connection. Deterministic job IDs (`makeDailyJobId`, `makeMarketplaceJobId`) prevent duplicate scheduling.

| Queue name | Retry | Backoff | Typical schedule |
|---|---|---|---|
| `token-refresh` | 3 | 10s exp | Hourly per user/marketplace |
| `recommendation-generation` | 3 | 15s exp | Daily |
| `rule-evaluation` | 3 | 15s exp | Daily |
| `report-sync` | 5 | 30s exp | Daily |
| `campaign-sync` | 3 | 20s exp | Daily |
| `targeting-sync` | 2 | 15s exp | Daily |
| `order-sync` | 2 | 15s exp | Daily |
| `dayparting-execution` | 2 | 15s exp | Hourly |
| `keyword-harvesting` | 2 | 30s exp | Daily |
| `campaign-execution` | 2 | 60s fixed | On demand |
| `event-seeder` | 2 | 60s fixed | Hourly at :05 |
| `bid-sync` | 2 | 30s exp | Daily |
| `first-analysis-email` | 2 | 60s fixed | Periodic sweep |
| `email-sequence` | 3 | 60s exp | Event-driven |
| `user-db-migration` | 5 | 5s exp | On signup |
| `ams-ingest` | 5 | 10s exp | Continuous (fed by the SQS poller) |
| `sales-snapshot` | 2 | 60s fixed | Every 6h |

### 4.6 Email System

- **Transport:** nodemailer via AWS SES SMTP
- **All sending** via `mail.service.ts` — auto-generates plain-text alternatives from HTML, adds RFC 8058 `List-Unsubscribe` headers for marketing emails
- **From address:** `"Bid Bison" <${fromEmail}>` display name on all emails
- **Lifecycle sequence (6 emails, via `email-sequence.worker.ts`):**
  1. Email 1 (immediate on signup): Connect nudge — transactional, no unsubscribe header
  2. Email 2 (24h, not connected): Trust objection — variant by whether user clicked sample data
  3. Email 3 (48-72h, showed engagement): Live call offer
  4. Email 4 (5-7 days, zero engagement): Final nudge
  5. Email 5 (on connect): Connected insight with live campaign data — transactional, no unsubscribe
  6. Email 6 (3-5 days post-connect, no login): Inactive login nudge
- **Unsubscribe:** HMAC-signed token → `GET /api/v1/unsubscribe?token=` sets `users.email_subscribed = 0`
- **Click tracking:** HMAC-signed token wraps CTA links → `GET /api/v1/email-track/click?token=` records to `email_click_events`, updates `users.first_click_at`/`sample_data_clicked_at`, redirects to destination

**Weekly report emails off (Manage Users -> Actions -> Stop weekly email):** `POST /admin/users/:id/weekly-email { enabled }` sets `users.weekly_report_subscribed` (default 1, the same switch as the seller's email preferences). At 0 the weekly-performance job (and the AI weekly summary sent with it) and the lifecycle weekly report are skipped; other emails are not affected. The menu item reads "Turn weekly email back on" while it is off.

**AI weekly summary** (`sendAiWeekly`, inside the weekly-performance job): sent to accounts with Autopilot on and not paused, per marketplace with changes that week. It runs BEFORE the lifecycle check: the lifecycle weekly report replaces only the standard report and has no AI section, so with it after, a seller who added a card never got the AI summary (Sameera, Nov 2026).

**Data-readiness emails (to the user):**
1. `data-arrived` — first analysis ready. Fired by `first-analysis-email.service.ts` once the CORE report events settle, or after a 24h max wait.
2. `integration-complete` — "we have finished integrating everything". Fired by `integration-complete-email.service.ts` only for accounts that were STILL fetching when `data-arrived` went out (a big account's history lands over several days).

Both are latched to one send per user (`users.first_analysis_email_sent_at`, `users.integration_complete_email_sent_at`). The integration sweep counts only events created **up to the data-arrived cutoff** — the nightly seeder creates fresh PENDING events forever, so gating on the whole table would mean the email never sends. A backlog still in flight after 21 days closes the latch *without* sending: an integration that never finished must not be announced as finished. Existing users were back-filled at rollout (latched in `app_settings.integration_complete_email_backfill_done`), so only new onboardings qualify.

**Weekly report PDFs in Google Drive.** The PDF of every weekly email sent to a seller (today only `Weekly report` carries one; the names checked are `WEEKLY_EMAIL_NAMES` in `services/drive-archive.service.ts`, emails without a PDF save nothing) is also saved to Drive by `send()` after SES accepts it: `<root>/<brand>/<YYYY-MM-DD to YYYY-MM-DD>/<Amazon.com weekly report> - <week>.pdf`. Brand = `company_name`, else `seller_name`, else `name`; the folder is found by appProperty `bbUserId` (renamed to follow the brand; a second account with the same brand gets "Brand (user 245)"). The week is the 7 days before the send day (what the report covers); one folder per week (`bbWeek`), every marketplace's PDF in it (`archiveLabel` from `sendWeeklyReportEmail`). A re-sent PDF overwrites its copy (`putFile`). Root = `GOOGLE_DRIVE_WEEKLY_FOLDER_ID`, or the app's own "Bid Bison weekly emails" folder. Fire and forget: a Drive failure is logged (`drive-archive:`) and never affects the email. No Drive connection = no-op. Connecting: Manage Users admin row (`manage-user/lib/google-drive-connect.tsx`: Connect / Open folder / Test / Switch account / Disconnect) -> `POST /admin/google-drive/connect-url` (state = 15-min JWT naming the admin) -> Google -> client route `/google-drive-callback` (admin route table) -> `POST /admin/google-drive/callback` (`googleDriveConnectionService.complete`: exchanges the code, saves the token, creates the root folder to prove it, rolls back on failure). Also `GET /admin/google-drive`, `GET /admin/google-drive/folder`, `POST /admin/google-drive/test`, `DELETE /admin/google-drive` (revokes at Google).

### Team notifications (to `NOTIFY_EMAILS`)

Events get their own email; standing states get one daily digest. That split is deliberate — a per-account daily drip is what makes a follow-up list stop being read.

| Trigger | When | Source |
|---|---|---|
| New signup | Immediately after OTP verification | `sendNewUserNotification` ← `auth.service.completeSignup` |
| No card on file | ~48h after signup (`CARD_NUDGE_DELAY_HOURS`), one-shot | `card-not-connected` job, enqueued at signup, self-gating at fire time |
| Plan cancelled | In-app cancel → immediately; cancel via Stripe portal/dashboard → on the `customer.subscription.deleted` webhook | `recordCancellation` / `notifyCancellationFromWebhook`, deduped by `subscriptionRepository.hasCancellationRecord` |
| Weekly AI progress report (PDF) | Monday 10:00 IST (`AI_PROGRESS_CRON` / `AI_PROGRESS_TZ`) | `ai-weekly-progress` repeatable → `aiProgressReportService.sendWeekly()` |
| Daily follow-up digest | 23:59 IST (`OPS_DIGEST_CRON` / `OPS_DIGEST_TZ`) | `ops-daily-digest` repeatable → `opsDigestService.run()` |

The digest lists, in two sections, every signup from the last `OPS_DIGEST_LOOKBACK_DAYS` days that has not connected both Amazon APIs and every one with no card Stripe could charge (an account can appear in both). Admins and agency-managed clients (`users.parent != 0`) are excluded — their agency connects and pays for them. A tenant DB that cannot be read renders as **Unknown** rather than "not connected", so a partial outage never silently shrinks the list. It is sent even when both sections are empty: silence would be indistinguishable from a dead cron.

### 4.7 Amazon API Integration

**SP-API (Seller Central):**
- OAuth callback URL: `https://members.bidbison.com/callbacksp` (frontend `/callbacksp` route)
- Credentials stored in tenant DB `user_credentials` (credential_type = `SP-API`)
- AWS STS role assumption (`LWA_ARN`) for API calls
- Used by: `ts_pipeline` (report requests/downloads), `user-setting.service.ts` (credential setup)

**Advertising API:**
- OAuth callback URL: `https://members.bidbison.com/callbackads` (frontend `/callbackads` route)
- Credentials per profile per marketplace in tenant DB `user_credentials` (credential_type = `Advertising-API`)
- `AmazonAdvertisingClient` handles token refresh, regions (na/eu/fe), SP v3/SB v4/SD v2/TV APIs, 100-item bulk chunked updates, 403 force-refresh
- Used by: all BullMQ workers (rule evaluation, bid sync, campaign sync, targeting sync, keyword harvesting), user-setting service

**Report pipeline (`ts_pipeline`):**
1. `user_data_scheduler` (tenant DB) defines which reports to fetch
2. `event-seeder.worker.ts` creates `system_event_processes` rows (hourly sweep, once per seeding day per date)
3. `ts_pipeline reportRequester` polls pending events, calls Amazon to create report request, saves `report_id`
4. `ts_pipeline reportDownloader` polls IN_PROGRESS events, downloads completed reports, saves parsed data to tenant DB tables
5. Data is now available for rule evaluation, dashboard, and analytics

**SP-API throttling and refused reports (`ts_pipeline`):**
- `utils/spRateLimiter.ts` paces createReport / getReport / getReportDocument per seller at Amazon's published limits (Reports API 2021-06-30: 0.0167/s burst 15 for create and document, 2/s for getReport; Sales and Traffic also 3 per 5 minutes) and backs off after a 429 (1 min doubling, jitter, cap 15 min). A throttle is not a failure: the event stays PENDING (keeping its `report_id` in the downloader), spends no retry, and Amazon's 429s are counted in `event_details.throttled` (`deferThrottledEvent`), up to `MAX_THROTTLE_DEFERRALS`. Before this, getReportDocument's 1-per-minute quota failed several finished orders reports every morning.
- A 401/403 on a report type (Sales and Traffic needs the **Brand Analytics** role) is remembered on the tenant `user_credentials.report_access_denied` (JSON per report type, `utils/spReportAccess.ts`), its events fail with a `[SP_ACCESS_DENIED]` note, and Amazon is asked again at most every 23h or right after the seller reconnects (new token). Cleared by the pipeline when Amazon accepts it.
- The seller is told by `component/reconnect-prompt/report-access-notice.tsx` (from `GET /onboarding/status` `reportAccess`): "on our side" until `SP_APP_ROLES` lists the role, then "reconnect once". Granting the role is a manual step in Solution Provider Portal, and every seller must re-authorize SP-API after it.
- **Advertising profile access lost:** a report request answered 401/403 "does not have access to profile" / "Not authorized to access this advertiser" (`utils/advAccess.ts`) flags the Advertising-API credential (`reconnect_required_at`, `user_credentials.reconnect_reason = 'profile_access'`), so the app's reconnect prompt shows; a later accepted request clears it. The hourly token refresh lifts only non-`profile_access` flags (the token keeps refreshing fine). Found on four accounts failing every report for weeks with no prompt (Nov 2026). The event seeder then seeds only yesterday for that profile (a probe, `getReconnectRequiredProfiles`), not the 30/59-day window: four accounts sent ~500 refused requests a day each (Nov 2026). The probe covers EVERY credential flagged for reconnect, `invalid_grant` too (token refused: revoked, or never fully granted; flag set and cleared by the hourly token refresh): Rich Turner (user 669) still got the whole window for a week after his token was refused, ~600 failed requests a day.
- **Ads report retention** (`utils/advRetention.ts`): Amazon keeps Sponsored Brands / SB video report data 60 days ("startDate ... must be equal to or after report type data retention start date"). Such a day already older is failed without a request (`beyondAdvRetention`, in `requestEvent`), and Sponsored Brands / SB video days within `RETENTION_EDGE_DAYS` (7) of the limit are requested before newer days (`RETENTION_LIMITED_TYPES` only: ranking SP/SD edge days first too put ~150 old re-fetches per profile ahead of yesterday on the weekly 59-day day, 26 Nov 2026) (`RETENTION_EDGE_FIRST_SQL` in `getPhase1Events`, cron and loop): the newest-first order let the weekly 59-day re-fetch wait out a 70-hour backlog and be refused (Nov 2026).
- **Orders of other stores (Dec 2026, KultureGames US Total Sales 18.9% above Seller Central):** for a unified account the orders report returns every store of the region whatever marketplace was asked (a US report carries Amazon.ca / .com.mx / .com.br, a UK one Amazon.de / .fr / .sa ...), and they were saved under the requested marketplace, their CAD / MXN / EUR prices summed as its currency (28 accounts). `saveTsv` now leaves out a line whose `sales_channel` is a KNOWN store of another marketplace (`utils/salesChannel.ts`, `isForeignSalesChannel`; unknown, empty and "Non-Amazon ..." lines are kept, so a misspelt channel can never empty a marketplace), still clears those orders' earlier rows, and deletes the whole table's stored lines of other stores for that marketplace after the save commits, at most once a day per account and marketplace (`clearForeignOrders`: the table has no index for it, so it scans; it used to run inside the save transaction on every save, holding row locks through the insert; self-healing: history is fixed on each account's first orders save of the day). Amazon.com lines alone matched Seller Central exactly ($19,398.16, 1,055 units). The dashboard Total Sales card says what it is (ordered product sales, no tax / shipping / gift wrap).
- **Sales and Traffic is no longer fetched (Dec 2026):** it needs the Brand Analytics role our SP-API app does not have, so Amazon refused it for every seller and the app showed "One Amazon report is not arriving". Nothing needs it: Total Sales / TACoS / the weekly report read the orders report, the stock guard falls back to the orders report, Autopilot's parent ASIN reads the listings first. `constants/sp-reports.ts` `RETIRED_SP_REPORTS`: not in `SP_DEFAULT_CONFIGS`, skipped by `seedForUser` for existing scheduler rows, its queued events switched off (`status = 0`, `eventSeederRepository.disableQueuedEvents`, once per process and tenant), and left out of the seller notice (`reportAccessIssues`). The Buy Box alert reads only S&T rows from the last `SALES_TRAFFIC_STALE_DAYS`, so it empties instead of showing old figures (an alternative is the Product Pricing API with the Pricing role, not built). To fetch it again: remove it from `RETIRED_SP_REPORTS` and add it back to `SP_DEFAULT_CONFIGS`.
- The stock guard's daily units (`loadDailyUnitsByAsin`) use the orders report for every ASIN when Sales and Traffic is more than `SALES_TRAFFIC_STALE_DAYS` (4) behind, so a refused report never reads as zero sales.

### 4.7a Amazon Marketing Stream & day-parting autopilot

AMS is an ADDITIONAL hourly feed; the daily report pipeline is unchanged and stays the source for dashboards and rules.

- **Subscriptions:** `ams-subscription.service.ts` — one per (ad profile × dataset: `sp-traffic`, `sp-conversion`, `budget-usage`) via `POST /streams/subscriptions`, created on profile connect (`saveAdProfile`) and archived on disconnect (before the credential is soft-deleted). Main-DB table `ams_subscriptions` routes messages to tenants. Admin: `GET /admin/ams/subscriptions`, `POST /admin/ams/subscribe`, `POST /admin/ams/reconcile`.
- **Delivery:** Amazon SNS → our SQS queues → `ams-poller.service.ts` (long-poll inside the backend process, confirms SNS subscriptions) → `ams-ingest` BullMQ queue → `ams-ingest.service.ts` → tenant tables `ams_sp_traffic_hourly`, `ams_sp_conversion_hourly`, `ams_budget_usage`. Upserts on Amazon's `idempotency_id` (revisions replace). Records carry only Amazon's numeric `advertiser_id`; the tenant is LEARNED by matching a record's campaign id against `all_campaign_list`, then stored on `ams_subscriptions.advertiser_id`. Retention 90 days (log-retention worker). Respects the no-card data-fetch cut-off: gated sellers are neither subscribed nor written to.
- **Day-parting autopilot:** `dayparting-autopilot.service.ts`, gated by `autopilot_settings.dayparting_enabled`, a non-null `bid_ceiling`, and ≥14 days of AMS data. Builds a 7×24 multiplier grid per SP campaign from 28 days of hourly data (`utils/dayparting-profile.util.ts`: local-time bucketing, shrinkage toward 1.0, weekday/weekend pooling when sparse); the AI only picks a preset per campaign (`config/dayparting-presets.ts`). Plans live in tenant `dayparting_autopilot_plans`; staged plans write nothing — activation creates ordinary `day_parting_data` rows with `source='autopilot'` (read-only in the UI) and the existing hourly executor runs them. Runs weekly inside the autopilot worker. Pause / switch-off / revert delete its schedules.
- **Busy sales hours on the grid:** `GET /day-parting/sales-heatmap?marketplace_id=&campaign_ids=&days=` (`services/sales-heatmap.service.ts`, pure `utils/sales-heatmap.util.ts`, cached 30 min) returns a 7x24 grid in the marketplace's local time. Source, first with 30+ orders wins: `ads` (AMS hourly ad sales of the chosen campaigns, read from `ams_sp_conversion_hourly` only, 14+ days with rows; the traffic table is skipped, it took 8+ s on a 584-campaign account), `orders_products` (orders of the ASINs those campaigns advertise, from `order_report_data.purchase_date`), `orders_store` (every order). A slot's level compares it with the average slot (half sales, half orders, shrunk toward its hour of day) and is capped by rank (peak = top 10%), so an even store shows no highlights. Client `day-parting/lib/sales-heatmap.tsx`: blue tint per level, tooltip with sales / orders / a week's average, legend with on/off switch, best hours, source and period. Not for agency broadcasts.
- **dataGuard runs once per request in effect:** it is mounted on each of 13 routers at `/api/v1`, so a late router (day-parting, reports, targeting) passed it up to 13 times, each `agencyStatusMiddleware` pass re-reading the user (about 8 s per request from a dev machine on the remote DB). `agencyStatusMiddleware` now skips when `req.accessUser` / `req.agencyAccessState` are already set for the request (they are set only when it passed).
- **Execution changes:** schedules that stop (off, deleted, re-saved) have their bids restored to `original_bid` by `dayparting-restore.service.ts` (immediately, and at the start of every hourly run). Autopilot schedules carry `adv_day_parting.bid_ceiling` / `bid_floor` (the seller's Autopilot bid limits: boosts stop at the ceiling, cuts at the floor; manual schedules have neither) and get budget pacing: boosts are held at ×1.0 once `budget-usage` reports ≥80% of today's budget spent.

### 4.7a-2 Autopilot page: start, status, results, monthly budget

- **Setting it up (not part of onboarding).** The onboarding wizard has 6 steps and no Autopilot step; a saved old step number is remapped once (`readSavedStep`, marker `onboarding_step_layout`). Autopilot is offered once data exists: the `data-arrived` email leads with "Your next step: Let AI Autopilot grow your profit" (`autopilotNextStep` in `mail.service.ts`) when `onboardingAutomationService.needsPrompt` is true and the platform switch is on, linking to `/automation/autopilot?setup=1`. That opens `autopilot/lib/setup-modal.tsx`, four steps: **Bid strategy** (target ACoS, bid limits "Let the AI set them" (default, `defaultBidLimits`) or own floor/ceiling, monthly budget) → **Stock rules** → **Keywords** (harvest / negate) → **Start** (products, Ask me first / Do it for me, beta consent). One save: `POST onboarding/automation` (`apply()` takes `mode`, `included_asins`, `monthly_budget_cap`; blank limits get the AI default). Closing it snoozes the offer for a day. The Autopilot page shows a "Set up Autopilot" card while it is off. The old global one-time prompt (`AutomationPromptModal`) is gone.
- **Product pickers** (Autopilot setup and Change settings, stock rules) use the shared `component/product-multi-select`: the whole advertised-product list opens on click with each product's picture, title, ASIN and SKU, any of which narrows it as you type; ASINs can still be typed or pasted. Pictures come from `product_report_data.image_url` via `getAdvertisedAsinList` (`image`).
- **Change settings** opens the same 4-step setup dialog (`setup-modal.tsx` with `settings`; the old three-question `start-wizard.tsx` is gone), every step filled with what is saved, steps clickable, no beta terms, and saves through `PUT /autopilot/settings`. That call also takes `ai_bid_limits` ("Let the AI set them": `saveSettings(..., { aiBidLimits })` works the floor and ceiling out again) and `stock_rules_enabled` / `stock_pause_below_days` / `stock_resume_at_days`. `GET /autopilot/settings` carries `stock_rule` (`onboardingAutomationService.stockRule`: Autopilot's own rule, else a switched-on rule of the seller's for every product; `undefined` = unreadable, left alone). **Stock rule sync** (`onboardingAutomationService.syncStockRule`, used by setup and Change settings): on + own rule = its levels updated IN PLACE (same sub-rule, paused ads kept) and switched on (setup used to return the existing rule untouched, so levels typed again were ignored: THI THU HA CAN kept 14/17); on + none = created, unless a seller's switched-on all-products rule exists (used, with a warning to edit it on Stock Rules); off = only Autopilot's own rule switched off. Labels: `suggest` = "Ask me first", `auto` = "Do it for me" (`MODE_LABEL`). Blank bid limits are filled by `defaultBidLimits`: the floor is the marketplace minimum, the ceiling 3× the average CPC (and at least 10× the floor). Change settings sends the stock fields only when the seller changed them (a "bids only" rule is never turned into a pausing one) and checks every step before saving. **The stock rule Autopilot counts** is one pure pick, `autopilotStockRule` in `utils/stock-rule.util.ts` (own rule when on, else the seller's switched-on all-products rule, else the own rule off), used by Change settings, the "What's running" card (`getAutomationSummary` stock carries `name` / `owned`; a seller's rule used to show nothing there) and the weekly AI summary (counts only an `owned` rule as Autopilot's work).
- **Status:** `GET /autopilot/status` returns one plain sentence (`statusOf` in `services/autopilot-insights.service.ts`). States: running, waiting for data (with report progress), needs approval, paused, nothing to do, failed.
- **Spend safety check (circuit breaker)** (ad expert review, Nov 2026; pure rules in `utils/autopilot-guard.util.ts` `breakerLevel` / `nextSafety` / `safetyClearsAt`): last 7 days vs the 7 before, only established campaigns (`breakerKpis` / `establishedPoints`: 14+ days old, or already spending the week before when the start date is unknown). Trips only when ACoS is worse AND above the Autopilot target ACoS (a Prime Day spike still on target does not). Spend up >50% (`BREAKER_SPEND_PCT`): **raises stopped**, every AI bid raise on the account+marketplace is held ("Raise held: raises paused by the safety check", counted as a held raise; rollbacks of cuts too), cuts / negatives / everything else carry on. Spend up 100%+ (`BREAKER_SEVERE_SPEND_PCT`): Autopilot pauses as before (`Circuit breaker:` reason, `isBreakerPause`). State on `autopilot_settings.safety_state` / `safety_since` / `safety_clear_since` / `safety_detail`; a legacy or day-parting breaker pause counts as paused since `paused_at` (`safetyMarkOf`). Evaluated by `autopilotService.applySafety`: at plan time in auto mode (start / escalate only) and daily by `safetyCheck` on the `budget-pace` tick (start, keep, end). It ends only after `SAFETY_MIN_DAYS` (7) from the start AND `SAFETY_CLEAR_DAYS` (3) daily checks in a row back within limits (6 h slack for the tick's jitter); a pause then resumes itself (`resume`, which clears the state and starts the grace week). For 7 days after the seller resumes (`autopilot_events` kind `resumed`) nothing new starts. Diary `safety_raises_stopped` / `failed` (pause) / `safety_cleared`; seller email on start and on end (`queueAutopilotNotice` -> email-sequence `autopilot-notice` -> `sendAutopilotNoticeEmail`, skipped when unsubscribed). The rule engine reads it once per AI scope (`aiRaisesStopped` -> `autopilotRepository.raisesStopped`, fails open). `GET /autopilot/status` carries `safety` (`safetyOf`: state, reason spend/budget, since, clears_earliest, spend up %, ACoS, target) and the page shows it as an Alert under the status line (`autopilot/lib/status-banner.tsx` `SafetyAlert`). The day-parting autopilot breaker uses the same levels and only pauses at the severe one.
- **No-data retry:** a plan with no data at all is stored `pending` with `error = NO_DATA_ERROR` and retried every 6h, up to 28 times. Plan jobs get unique ids from `autopilotService.enqueuePlan`. The old fixed `autopilot_first_*` id collided with the completed job BullMQ keeps, so the data-arrived retry was silently dropped. Resume plans immediately when there has been no plan in the last 3 days.
- **Resume:** switches the latest applied plan's strategies back on (`reactivateLatestApplied`); only with no applied plan is a new plan made. It used to rely on a new plan, which was skipped when the last one was under 3 days old, so Autopilot showed "running" with nothing active (six days after a circuit-breaker resume, Oct 2026).
- **End-to-end check (Nov 2026, account 192, Amazon writes refused, rule engine dry run, pacer practice):** settings save, AI plan (68 campaigns, 9 presets), auto activation, one strategy per campaign, none shared with seller strategies, tiers present, harvesting rule on, bids inside floor/ceiling, pacer pacing the managed campaigns, status / KPIs / outcomes, pause, resume, revert: all pass.
- **One plan, all of Autopilot:** activating a plan supersedes EVERY earlier active Autopilot strategy (owned masters), not only those sharing a campaign with the new plan; ones whose campaigns dropped out of the plan used to stay on for ever (audit, Nov 2026: three stale strategies beside the latest plan). The seller's own strategies are never touched.
- **Diary:** tenant table `autopilot_events` (kept forever) records started / paused / waiting / plan ready / applied / nothing to do / budget events. `GET /autopilot/timeline` merges these with a per-day summary from `change_events`.
- **Other read endpoints:**
  - `GET /autopilot/kpis`: this month, plus the last 30 days against the 30 before.
  - `GET /autopilot/outcomes`: wasted spend stopped (the 30-day spend of blocked terms), keywords found and their sales since, bid moves, and the before/after comparison.
- **Keyword harvesting and blocking:** the seller's `harvesting_enabled` / `negation_enabled` switches decide (the plan's `enabled` is advice; the plan picks campaigns and thresholds). `syncHarvestingRule` writes one `search_term` rule ("Keyword harvesting (by Bid Bison AI)"), block-only when harvesting is off. Wasteful terms are blocked in the campaign where they wasted money (`NEGATE_IN_SOURCE_CAMPAIGN`, also offered in the Rule Book form), never over a keyword the seller has there. The scheduled harvest sweep is dry run for Rule Book rules, but Autopilot's rule runs live while Autopilot is on and not paused (`AUTOPILOT_HARVEST_LIVE`). Autopilot's rule blocks a term with 0 orders only after `wasteNegativeMinClicks` clicks: max(the plan's or default 15, ceil(2 / the account's 30-day conversion rate from `bidStats`)); a figure the seller set stays as set; negative exact by default (ad expert, Nov 2026).
  - **Winners from automatic campaigns** (Autopilot's rule only, `routeAutoWinners`): added to an ENABLED MANUAL SP campaign that already advertises the same ASIN (never a new campaign): `autopilotRepository.loadHarvestDestinations` (product ads + advertised-product report, read the other way round; campaign and ad group ENABLED per the synced lists) and pure `utils/harvest-destination.util.ts` `pickHarvestDestination` (keyword -> an ad group holding keywords, ASIN -> one holding product targets; most 30-day ad sales, then newest campaign; the log says which and why). Skipped when already a keyword/target/negative in any qualifying campaign; match types from the rule, bid = the term's CPC held at the account max bid. No such campaign -> counted in the `harvest_no_destination` diary line (now also written when other winners were added) and the results card. Rule Book rules still leave auto winners out.
  - **Harvest campaigns** (`AUTOPILOT_HARVEST_CAMPAIGNS=true`; unset = exactly the routing above; ad expert, Nov 2026): a winner from an automatic campaign goes first to its PARENT product's own exact-match campaign "BB Harvest | <parent ASIN> | Exact" (`utils/harvest-campaign.util.ts`, `services/harvest-campaign.service.ts`). Parent from `product_report_data` then `fba_sales_and_traffic_report` (none = the child is its own parent); the children are the source ad group's ASINs with 30-day ad sales (`soldAsinsByAdGroup`; the search-term report does not say which product sold), else all it advertises. Found again through tenant `autopilot_harvest_campaigns` (parent -> campaign, "Exact keywords" / "Product targets" ad group ids, advertised ASINs), else by name (`findHarvestCampaignsByName`). Keywords go in as EXACT only, ASINs as product targets in the other ad group; children that start selling later get product ads (`addProducts`). Missing campaign: "Do it for me" + live run creates it through `advertisingService.createCampaign` (now returns `ad_group_ids`), both ad groups advertising the children by SKU (`repositories/product-sku.repository.ts` `loadSkusByAsin`, shared with B Mate), daily budget = the harvested terms' 30-day spend / 30 x 1.5, at least 10, held at the account SP max daily budget (`harvestCampaignBudget`), History rows (campaign, ad groups; source `harvest` + Autopilot master = shown as Autopilot) and diary `harvest_campaign_created`; a failed create falls back to the routing above. "Ask me first" (or a dry run): the routing above plus one `harvest_campaign_suggested` diary line a day. A PAUSED harvest campaign is the seller's choice: nothing added, nothing recreated; an ARCHIVED one is recreated. Every winner placed with the switch on is then blocked as NEGATIVE EXACT (ASIN: negative product target) in the automatic ad group it came from, only after Amazon accepted the keyword/target; recorded in History only (not in `adv_applied_rule_logs`, whose "Negate" rows count as wasted spend). The weekly AI summary email lists created harvest campaigns (`harvest_campaigns` from the diary). An unreadable `autopilot_harvest_campaigns` table means today's routing (never a blind create).
  - Every harvest create (keywords, negative keywords, product targets, negative product targets) is logged only after Amazon answered, with its refusal reason (`itemOutcome`); a refused term no longer hides for 30 days.
- **Product scope:** `buildSnapshot` keeps only the campaigns advertising an included ASIN (`autopilotRepository.campaignsAdvertising`).
- **Monthly budget cap:** `services/budget-pacer.service.ts`. It is a daily `budget-pace` job on the autopilot queue at 08:xx UTC (`budgetPacerCronPattern`), and covers only the campaigns Autopilot manages.
  - Allowed per day = (cap − month-to-date spend − 5%) ÷ days left. The money is split across campaigns weighted by 30-day spend × relative ROAS (`splitBudget`).
  - From 90% of the cap spent (`BUDGET_TIGHT_PCT`, `MonthPace.tight`, `capAction`): the same even share of what is left (the 5% hold-back stays, so it is a little stricter than (cap - spent) / days left and the budget does not jump), and AI bid raises stop until the 1st (`autopilot_settings.budget_raises_month` = YYYY-MM, read through `raisesStopped`; a new month clears it by itself, a raised cap clears it, diary `safety_raises_stopped` / `safety_cleared`). The page banner says so (`safety.reason = 'budget'`).
  - When the cap is reached (no money left after the hold-back): with "Pause campaigns when the monthly cap is reached" on (`autopilot_settings.pause_at_cap`, default off, set in the setup dialog and Change settings, `PauseAtCapChoice`), campaigns are paused until the 1st as before. Off: every managed campaign's budget goes to `minDailyBudget` (1, yen 100) until the 1st, this month's pacer pauses are lifted, and the seller is emailed once that month. When the cap is removed, the original budgets are restored. State lives in `autopilot_budget_state`.
  - **Late reports:** spend is read through the newest report day (`newestReportDay`), and what is left is spread over every day after it, not only from today (`paceMonth(..., dataThrough)`): the pacer runs 08:xx UTC, usually before the US report for yesterday has landed. Paused/archived campaigns get no share.
  - Known limits (not changed): only Autopilot-managed campaigns count; in "Ask me first" mode nothing is managed until a plan is approved; Amazon's minimum daily budget per campaign can add up to more than the day's share.
  - **Practice mode:** it computes and logs only, unless `AUTOPILOT_BUDGET_PACER_LIVE=true` (no raise is stopped and no email sent either). Live changes go to `change_events` with source `autopilot`.
  - **"Ask me first" (mode `suggest`, naturelanytime, Nov 2026):** the pacer pauses nothing and changes no budget on its own. It records what it would do (event detail `asks` / `action` pace / floor / pause, message "Waiting for your OK"), emails once a month at the cap (`askByEmail`, jobId `autopilot-budget-ask-...`), and `GET /autopilot/budget` returns `asks` / `pause_at_cap` / `waiting`. The page (`autopilot/lib/kpi-strip.tsx` `BudgetBar`) shows an Approve button: `POST /autopilot/budget/approve` (`budgetPacerService.approve` = `run(..., { approved: true })`, refused while the subscription is paused). Handing budgets back (cap off, new month) still runs on its own. The bar's text says what really happened (practice mode, paused, minimum budgets, waiting).
  - **Review fixes (25 Nov 2026):** a safety-check (breaker) pause keeps the monthly cap (`capActive` stays true for `isBreakerPause`; handing budgets back then loosened spending as it ran away); "Ask me first" asks only when there is something to change (`asks && changes.length`), and moving from paused to minimum budgets keeps the campaigns paused until approved; `POST /autopilot/budget/approve` refuses while the platform switch is off. A person's pause is never taken over or resumed by the safety check (`safetyCheck` returns `seller_pause` for any non-breaker pause and clears the safety mark).
- **History:** changes made by rules that Autopilot owns are shown as source `autopilot`, and there is an "Autopilot" filter.
- **Moved terms vs waste (That Mouse, Dec 2026):** a search term Autopilot moved from an automatic campaign to a manual one is also blocked in the automatic ad group. That block is told apart from a waste block by `movedTermBlockSql` / `movedPairSql` (`utils/harvest-log.util.ts`: in the same run the same writer (source + rule) created a keyword / target with the same exact text in another campaign, within 300 s; no marker column, so old rows read the same). Moves are left out of "Wasted spend stopped"; the AI timeline has its own line (kind `moved`, "Moved N selling search terms from automatic campaigns to manual campaigns") and the diary says "moved N selling search terms to manual campaigns"; the History row says the term was moved to a manual campaign and its note names it (`moved_to`). Per-day counts for both timelines come from `utils/change-day-counts.util.ts` (`dayCountsSql` / `dayCountsOf`: a move counts once, its keyword rows (one per match type) are left out of "keywords found" by `movedIntoSql`; pauses are named: campaigns / ad groups / keywords / product ads). Each AI timeline line carries the time of its own rows (it used the day's latest change, so a 11:51 block showed at 17:51, the AI check's time). Search terms are compared and grouped with `exactTermSql`, which keeps accents (the default collation does not, so "pokémon" and "pokemon" were one term), in the harvest worker too. The History note of a blocked term (`changeEffectService.blocked`) counts only the campaign and ad group it was blocked in (`scope`; it summed the whole account: £2,152 / 710 orders over 185 campaigns). Timeline lines link to `/history?who=auto&day=YYYY-MM-DD` (the History page reads `?day=` and `?kind=` on load). The KPI strip compares "vs previous 30 days".
- **Harvest results:** "Wasted spend stopped" counts each blocked term (keyword or ASIN) only in the campaign it was blocked in, over the 30 days before the block, and only where it made no sale there; "keywords found" counts harvested keywords and ASIN targets. Blocks vs harvests are told apart by the shared `negateLogSql` (`utils/harvest-log.util.ts`). When winners sit only in automatic campaigns (no manual campaign to add them to), the worker writes one `harvest_no_destination` diary line a day and the card says so.

### 4.7a-3 AI Strategies: per-strategy results and Change strategy

- **Results panel:** every strategy row on `/ai-strategies` expands into `lib/strategy-insights.tsx`, fed by `GET /rule-presets/:id/insights` (`services/strategy-insights.service.ts`). It shows:
  - the strategy's campaigns together, last 30 days against the 30 before;
  - equal windows before and after it was applied (7–90 days; `compareWindows`);
  - what it changed, from `change_events` where `source_id` is the master id, falling back to `adv_applied_rule_logs` for older strategies;
  - its products (ASIN, title and image from `product_report_data`).
- **Caching:** results are cached for 10 minutes.
- **Change strategy:** `PUT /rule-presets/:id/change` (`rulePresetService.changeStrategy`).
  - Keeps the same master id, campaigns and ACTIVE/INACTIVE state, and rewrites the tier sub-rules through the shared `writeTierRules`.
  - Allowed only within the same ad type. Autopilot-owned strategies are refused.
  - Records a `change_events` row (`entity_type`/`field` = `strategy`).
- **Bid limits left empty** (apply, bulk apply, change): `withDefaultBidLimits` fills them in the marketplace's own currency with Autopilot's `defaultBidLimits` (Amazon's minimum, the account's own click costs; `autopilot.service` is imported at call time, it imports this file). The setup form starts them empty ("Automatic"). The preset defaults (0.20 / 2.50) are dollar figures and are now only the fallback when that fails: Meena Khanna (India, Nov 2026) got a Rs 2.50 ceiling with Rs 11 clicks, and an AI cut took a Rs 8 bid to Rs 2.50.
- **History link:** "See every change it made" opens `/history?rule=<id>`, which sends `rule_id` to `GET /history`.
- **Campaigns in two strategies:** `GET /rule-presets/overlaps?marketplace_id=` (`overlapGroups`, built on `strategyOverlaps`) lists every campaign in 2+ switched-on AI strategies; the page shows it above the list (`lib/strategy-overlaps.tsx`) with "Keep in <strategy>" per strategy = `POST /rule-presets/overlaps/resolve { marketplace_id, campaign_id, keep_master_id }` (`takeCampaignsOver`: out of the others' campaign lists, "<preset> · N campaigns" renamed, a strategy left empty switched off, History row entity `strategy` field `campaign_removed`, not undoable). Never out of an Autopilot-owned strategy (409 `AUTOPILOT_OWNED`; the page offers taking it out of the seller's strategy instead).
- **The 409** (`StrategyConflictError`, `sendStrategyConflict`) carries `code` and `conflicts` [{campaign, strategy, autopilot}] on apply, bulk-apply, switching on and Rule Book `add-campaigns` into an active AI strategy. The client (`useStrategyOwner` / `withOwnerChoice`, MakeApiCall failures now carry `body`) asks per campaign "Keep in X / Move here" and re-sends once with `take_over_campaign_ids` (checked first, so a refusal changes nothing).
- **One strategy per lever (ad expert review, Nov 2026):** a switched-on, scheduled Rule Book BID rule and an AI bid strategy (Autopilot's included) never set bids on the same campaign; two Rule Book rules may share one, and search-term / budget / stock / pause-enable rules run beside anything. Pure rules in `utils/bid-lever.util.ts`: `setsBids` (master `rule_type` bid, a bid action from `BID_SETTING_ACTIONS` / `FORM_BID_ACTIONS` (shared with the worker), scope not products/campaigns/portfolios), `subRuleCampaigns` (the form's `filtered_by.campaign_list` first, else the stored `campaign_list`, as the engine reads it; `formCampaignMap` is used by `normalizeFormSubRule`), `bidRuleCampaigns`, `isScheduledBidRule` (ACTIVE, not `manual`, not AI_STRATEGY), `withoutCampaigns`. `rule-preset.service`: `bidOwners` = AI strategies + `activeBidRules` (each conflict carries `kind: 'strategy' | 'rule'`), `rivalsOf` (a rule is checked against AI strategies only). Rule Book `create-rule`, `update-rule`, `update-status-rule` (ACTIVE) and `add-campaigns` call `settleRuleBookBidOverlaps` and take `take_over_campaign_ids` (409 via `sendStrategyConflict`); AI apply / bulk-apply / switching on now also count Rule Book bid rules. Taking a campaign out of a rule (`removeFromRule`) cleans its bid sub-rules (`updateSubRuleCampaigns`: the pick and the stored list) and the master list, switches the rule off when no sub-rule has a campaign left, History entity `rule` field `campaign_removed` (not undoable). The overlap list includes AI-vs-rule campaigns (`kind` per owner) and is also shown on the Rule Book page; "Keep in <rule>" takes the campaign out of the AI strategies only. Autopilot: `buildSnapshot` returns `ruleManaged` (`activeBidRuleCampaigns`), the guard rejects them (`CAMPAIGN_RULE_MANAGED`) and never fills them in; `activatePlan` and `reactivateLatestApplied` take campaigns a rule switched on meanwhile out of Autopilot's strategies (`leaveRuleBookCampaignsOut`, `removeFromStrategy`, diary kind `left_out_rule_book`; a strategy left empty stays off). Client: the Rule Book form (`add-rule.tsx`, `withOwnerChoice` with `newKind: 'rule'`; "keep it where it is" drops the campaign from the form's sub-rules, `withoutPickedCampaigns`) and its on/off switch (`allowKeep: false`) ask "which should control its bids"; the conflict modal words owners as `AI strategy "X"` / `Rule Book rule "Y"` (`ownerName`, `isLeverConflict`). Manual (Run now) rules are not checked. Agency broadcasts create rules through `createRule`, so a client copy whose campaigns an AI strategy of that client runs is refused and counted as failed for that client.

### 4.7a-4 Account max bid (hard cap per ad type)

Tenant table `account_max_bids` (one row per marketplace and SP/SB/SD; `max_bid` NULL = no limit; `lower_existing`). Set on the Keyword Report (`component/max-bid/max-bid-bar.tsx`: current maxes, warning list of bids above them, "Lower to the max"). API: `GET|PUT /max-bids`, `POST /max-bids/lower` (`max-bid.service.ts`).
- **Every bid sent is held at or under it.** Last line: `capBidsForAmazon` (`repositories/max-bid.repository.ts`) inside every Ads client bid method (SP/SB keyword and target bid updates, SD target bids, keyword and target creates, SP ad group default bid). Fails open on a lookup error. Paths that record what they send cap first with `maxBidResolver` + `capBid` so History matches: manual/bulk edits (`updateKeywordBids` returns `capped_count`, the message says the max was used), the three rule-engine bid executors (AI strategies and Autopilot run through them), day-parting and its restore, keyword harvesting, SD campaign creation (CPC only). Undo refuses to put a bid back above the max. B Mate refuses a bid above it.
- **vCPM is never capped:** SB/SD campaigns whose Amazon `costType` is not CPC, or not known yet (`all_campaign_list.cost_type`, written by campaign-sync; the campaign reports never carry it), and SD Reach campaigns being created. TV is not covered.
- **Before a cap is set (Basecamp, That Mouse, Dec 2026):** the settings dialog shows, while the seller types, how many live bids are above the typed values and lists them (`GET /max-bids/preview?marketplace_id=&sp=&sb=&sd=`, `maxBidService.preview`: the same `overMax` list as the page, nothing saved; debounced, older answers dropped). The typed values are checked by the shared `parseMaxBids` (also used by save).
- **Bids already above it:** listed on the page; with `lower_existing` they are lowered on save and after every daily bid sync (`maxBidService.enforceAfterSync`, History source `max_bid`, skipped while the subscription is paused).
- **Stock caps (SP):** a stock rule's max bid bands (4.7a-5) write per-ad-group caps to tenant `stock_bid_caps` (amount bands) and per-keyword caps to `stock_bid_pct_caps` (percent bands); `capBidsForAmazon` and `maxBidResolver(adType, campaignId, adGroupId, keywordId?)` apply the lowest of the account max and the stock caps (`stockBidCapRepository.all`, `stockCapFor`; ad group from the item, else `all_targeting_list`; the keyword cap only when the keyword id is known, which the Ads client always knows; cached 60 s; fails open; no table = no caps). The rule-engine bid executors pass no keyword id yet (`decideBid`), so a percent cap is applied to their bids at send by the Ads client and History shows the rule's bid: follow-up, pass `c.id` as the 4th argument.

- **SD ad groups whose bid Amazon sets** (cost control "optimization rule", e.g. Page visits with a goal CPC): `advertising_campaign_ad_groups.amazon_controls_bid` / `goal_cpc` / `bid_control_checked_at`, set by campaign-sync (`GET /sd/adGroups/{id}/optimizationRules`, at most 30 per sync, `sd-bid-control.service.ts`; the populated response shape is unconfirmed, unknown shapes never flag) and by Amazon's refusal "enabled optimization rule" (`isOptimizationRuleRefusal`). Flagged targets show "Set by Amazon (goal CPC)" with no edit (`component/amazon-set-bid`), are refused before any Amazon call in `updateKeywordBids`, and are skipped by the SD bid rule, max-bid `overMax` and outside-change detection. Rows get the fields through `sdBidControlRepository.annotate` (no JOIN, so unmigrated tenants still read).

### 4.7a-5 Stock Rules list and duplicates

- `GET rule-management/get-rules?rule_type=inventory` gives each row `stock: { pause_below_days, resume_at_days, same_products_as }`, read exactly as the inventory guard reads it (`utils/stock-rule.util.ts`). The list shows "Not set" (the rule pauses nothing) instead of "-", and the edit form no longer prefills its default 14 for a level it cannot read.
- A stock rule on exactly the same products as another (same campaigns and ASINs, or both "all products") is refused on create and save (`assertNoSameScopeStockRule`, 409), flagged in the list, and Autopilot's stock rule is not created beside a seller's all-products rule.
- **Stock guard demand and data** (`inventory-guard.util.ts`, rule-evaluation `executeInventoryGuardRule`): a product's sales rate counts only days its own source (Sales & Traffic or orders report) actually holds rows for (`demandSample`, `coveredDates`), from its first-seen day (`loadFirstSeenDates`), so report gaps and pre-launch days are no longer read as zero sales. At `URGENT_COVER_DAYS` (3) or less it pauses on the first day below the level. Every run writes one summary log row (status `skipped`: checked / paused / pending / not judged and why, data freshness, `guardRunSummary` / `guardDataNotes`), and the Stock Rules list shows `stock.data_warning` (`stockDataWarning`) when sales or FBA stock data has stopped arriving.
- **Max bid by days of stock** (That Mouse, Nov 2026): optional bands `{ min_days, max_days (excluded, null = no end), max_bid }` stored in the sub-rule's `filtered_by.max_bid_bands` (`utils/stock-rule.util.ts`: `parseStockBidBands`, `stockBidBandsProblem` (save: readable, >= marketplace min bid, no overlap), `bandFor`). Sponsored Products only. Each live guard run writes, per judged product in a band, one `stock_bid_caps` row per SP ad group advertising it (out of every band: rows removed, the cap lifts, bids are not raised back; unjudged products keep theirs; a row counts only while under `STOCK_CAP_FRESH_DAYS` (3) old), then `maxBidService.enforceStockCaps` lowers bids above it (History source `stock_guard`, `source_name` "stock rule: 7 days of cover, max £0.13"). Every sender holds bids under it (4.7a-4). The list shows the bands and the caps held now (`stock.max_bid_bands`, `stock.active_caps`); the form edits the bands.
- **Bands as a % of the bid (ad expert review, Nov 2026):** a band is `{ min_days, max_days, max_bid }` (amount) OR `{ min_days, max_days, bid_pct }` (1 to 100, never both; `stockBidBandsProblem`, `isPctBand`). Applied by `services/stock-band-caps.service.ts` `applyStockBidBands` (the guard hands it the judged products and their SP ad groups): for a product in a percent band, every live SP keyword/target in those ad groups (`spTargetsInAdGroups`, stored `keyword_bid`) gets one `stock_bid_pct_caps` row, the amount computed by pure `lockPctCap` and LOCKED: the same band (same `band_min_days` and `bid_pct`) keeps the stored amount on every later run (re-computing from a bid the cap lowered would step it down daily); entering another percent band takes the new % of the stored `base_bid` (the bid before the first percent cut, so 75% then 50% of the original bid); with no earlier lock (first band, or from an amount band or no band) the base is the bid now. Rounded down to the currency, never under Amazon's minimum (`getBidLimits`). Locks are read regardless of freshness (`pctLocks`), so a few missed runs do not lose the base. Out of every band, or into an amount band, the product's percent rows are removed (`replaceForRule` clears both tables for judged products). **Correction (review, Nov 2026):** percent rows are no longer removed but LIFTED (`stock_bid_pct_caps.lifted_at`): a lifted row caps nothing (every cap read filters `lifted_at IS NULL`) but keeps `base_bid` for `STOCK_PCT_BASE_KEEP_DAYS` (30), so cover hovering on a band edge no longer compounds the cut on each re-entry; a re-written row clears `lifted_at`. Band comparisons in `lockPctCap` allow for FLOAT round trips. History reason "stock rule: 9 days of cover, max £0.10, 50% of the bid". The list shows "75% of bid" and, per product and ad group, the lowest keyword cap and how many keywords (`activeByRule` `bid_pct` / `keywords`); the form picks per band "% of current bid" or "Max bid amount".
- **Defaults for NEW stock rules** (`DEFAULT_STOCK_PAUSE_DAYS` 7, `DEFAULT_STOCK_RESUME_DAYS` 10, `DEFAULT_STOCK_BID_BANDS`: 0 to 14 days 50%, 14 to 30 days 75%, in `utils/stock-rule.util.ts`; the client form `stock-rule-modal.tsx` and the Autopilot setup form `automation-setup-form.tsx` carry the same values): the Stock Rules form for a new rule and Autopilot's own stock rule (`onboarding-automation.service.ts` `createStockRule`, bands in `filtered_by`). Saved rules are never changed.
- **Resume only on received stock:** `loadStockByAsin` returns `receiving` (MYI `afn_inbound_receiving_quantity`, summed over the latest row per SKU, set only when > 0; the AFN report has no such column, so an AFN reading has none). The guard counts it toward the PAUSE check only (`coverWithReceiving`, `guardSignals` in `inventory-guard.util.ts`: pause level and the urgent 3-day path read cover with receiving), never toward resuming: the resume level, the no-resume-level fallback and, while paused, the pause condition read fulfillable stock only. The product's row explains when a shipment held off a pause. Bands read fulfillable cover.
- Sub-rules with a NULL `rule_status` count as active in the rule-evaluation and harvesting sweeps: Autopilot's stock and harvesting rules were inserted without one and were skipped by the scheduled runs. New inserts set it.
- **Pauses that nothing switched back on (Jack, Nov 2026):** guard state is kept per sub-rule, and editing a rule rewrites its sub-rules with new ids, so the new one never re-enabled the old one's pauses. A live guard run first moves them onto the current sub-rule (`adoptEarlierSubRulePauses`), then resumes at the rule's resume level as usual. Pauses of a rule that no longer runs (switched off, manual, deleted) are re-enabled by the scheduled sweep once the product is in stock (`resumeStoppedRulePauses`, before the masters check; unreadable stock keeps them paused). Default resume level 17 days (pause 14), was 21; for new rules now 10 (pause 7), see below.
- **Bids only (That Mouse, Nov 2026):** a stock rule may have max bid bands and NO pause level (form: "When stock runs low" = "Only lower the max bid", saved with empty `criteria` / `negative_criteria`). The guard then pauses nothing, caps bids by the bands, and switches back on what the rule paused before (resume = not paused). The list shows "Never, bids only".

### 4.7a-5b Recommendation & Alerts, History filter, Dashboard targeting cards (Basecamp, Dec 2026)

- **Out of Stock** = zero-stock listings in the latest listings snapshot that are Active, or Inactive and fulfilled by Amazon (Amazon marks an FBA listing "Inactive (Out of Stock)" at 0; the report has no reason column) (`OUT_OF_STOCK_STATUS_SQL`, `utils/product-alert.util.ts`). Parent listings (an ASIN another `product_report_data` row names as `parent_asin`), Incomplete listings and Inactive self-fulfilled listings are left out; one list with a Status column (`incomplete_products` / `inactive_products` no longer written, their rows cleared each run). **Non-Advertised** = the Dashboard pop-up's list (`unadvertisedProductsService.list(..., { scope: 'any', all: true })`, shared cache) joined to the newest Active listing row (`nonAdvertisedRecords`); `pending` / `unavailable` keeps the previous rows. Prices in the marketplace currency (`GetColumns(type, filters, currency)`), pop-up title "<alert> (<count>)", the bell counts page rows with unread alerts (tooltip says so), page title "Recommendation & Alerts" (`PAGE_TITLES` in the header).
- **History:** `GET /history?kind=` (bid, budget, added, negative, state, placement, strategy, schedule, other; `utils/history-kind.util.ts`, applied before the `listGroups` GROUP BY), a "Type of change" select, and search words such as "blocked" / "negative" / "budget" also match that type; the empty state suggests only filters that narrow the list.
- **Log pages** read `per-page` (or `per_page`, `pageSizeOf`) and return `pagination.totalCount`.
- **AI Strategies:** adding campaigns renames "<preset> · N campaigns" too (`strategyRenameFor`, shared with removal); the list shows the real count from `campaign_list`.
- **Stock-but-no-campaign pop-up** is a corner panel, not a modal (the filters stay usable). X and Dismiss hide it until tomorrow per account and marketplace (localStorage) and for the rest of the visit on any marketplace (sessionStorage `unadvertised_closed:<userId>`), since the marketplace the key is built from can resolve differently after a page change (it came back on AI Strategies).
- **Two stock rules on one product** (older duplicates; new ones are refused): every rule runs by itself and re-enables only what it paused. Before switching ads back on, a rule checks the other stock rules that are on, scheduled and not deleted (`loadOtherRuleStates`); if one still wants the product off (paused, or below its own pause level, last run within `OTHER_RULE_FRESH_DAYS` 2) it takes the pause over (`pauseHeir` in `utils/inventory-guard.util.ts`, `handPauseOver` in the worker) and re-enables at its own level, so the stricter rule wins (the looser one used to re-enable and the stricter pause again: on, off, on). Log row "Kept paused by another stock rule". The "Same products as another rule" tooltip says so (`client/src/utils/stock-rule-text.ts`). Action Logs labels (`rule-book/lib/log-status.ts` `logStatusOf`, display only, old rows too): a stock rule's skipped rows read "Summary", "Will pause tomorrow" (Pause pending) or "Stays paused"; other skips stay "Skipped". Stock Rules row buttons carry text (Edit, Preview, Run live, Logs, Delete; Run live and Delete confirm). AI Strategies money (bid range, preview, view modal with the marketplace currency) uses `formatMoneyCents`.
- **Campaign list search and filters per account (KultureGames / That Mouse):** the saved search, filters and date range (`campaign_list_filters` / `campaign_list_metric_filters`) are stored per account (`core/report/accountScope.ts`: `accountScopeOf` = user id + agency client + header account, `readForAccount` / `writeForAccount`); a value of another account or the old unscoped format reads as nothing, and the page clears search and filters when it loads with a different account (a saved "All" followed staff into That Mouse: 8 of 1,269 campaigns). No other report page saves filters. `lib/active-filters.tsx` shows one chip per applied search / filter (X clears it) and "Showing 8 of 1,269 campaigns" from `total_unfiltered` (`advertisingRepository.countCampaigns`, one COUNT only when something narrows the list); the date range shows next to Filters. Columns use `utils/format.ts` `adTypeLabel`, `capitalizeWord`, `formatDay` (day read from the text, no timezone shift) and `formatMoneyCents`; the Total row is built from the visible columns and leaves Budget empty.
- **Dashboard targeting cards:** `buildMatchTypeBlock` (`utils/analytics-grouping.util.ts`) gives one row per SP match type plus SB, SD (from their campaign reports) and ST; each row's ACoS / RoAS from its own summed spend and sales (two raw values with one label used to ADD their ratios). The client lists every type with spend or sales (`dashboard/lib/targeting-rows.ts` `targetingRowKeys`, fixed order), so the rows add up to the total (SB / SD were left out). Money on these cards uses `formatMoneyCents` (`client/src/utils/format.ts`: sign, no space, two decimals). The Daily Performance Trend header says "Data up to <day>; later days not loaded yet." when the range ends after the range picker's `through` day.

### 4.7a-6 Products with stock and no campaign (popup)

`GET /advertising/unadvertised-products?marketplace_id=` (`services/unadvertised-products.service.ts`): active listings with stock (`loadStockByAsin`) with no product ad at all (scope `any`: not even a paused or archived one, SP/SD/SB; a seller's or stock rule's pause is not a forgotten product). Scope `running` (no ENABLED ad in a running campaign) stays for B Mate `products_without_ads { scope: no_running_campaign }`. "Running" comes from Amazon (`listAllSpProductAds` + `listSdProductAds`, ENABLED ads; campaign / ad group not paused or archived per the synced lists, unknown counts as running; SKU-only ads resolved through the listings), because `advertising_product_ads` is only a lazy cache. In `running`, products a stock rule has paused (`adv_inventory_guard_state.is_paused`) are left out and SB ads only mark a product (`sb_running`). The picture comes from any row of the ASIN (the newest listing rows have none); ts_pipeline `syncProductImagesAfterReport` also copies it onto newer rows. Cached 6 h per account and marketplace, dropped when a campaign is created; a request waits at most 8 s, else answers `pending` while the computation finishes (a large account takes about a minute). Client `component/unadvertised-products/unadvertised-products-modal.tsx` (sellers and organizations, once a day; Dismiss hides it until tomorrow): "Add campaign" opens `/campaign?create=sp&asins=` (SP wizard with those products picked via `check-product-by-asin`) for a seller, or `/b-mate?prompt=` (sent once as a new chat) for an admin inside the account.

### 4.7a-7 New products and keyword ideas for new campaigns

- **"New" badge:** `utils/product-launch.util.ts` reads `product_report_data.open_date` (text, US `2026-10-23 05:41:07 PDT`, Europe day first), takes the earliest per ASIN, moved earlier when the first order came before it (a relisting is not new). New = launched in the last 30 days (`NEW_PRODUCT_DAYS`). `productLaunchRepository.launchInfo` adds `launched_at` / `is_new` to Product List (`advertising/product-analytics/list`), Product Details (`report/product-list`) and the stock-but-no-campaign popup (new launches listed first, `newFirst`). Client `component/new-badge/new-badge.tsx`.
- **Keyword ideas (B Mate `keyword_ideas`, `services/keyword-research.service.ts`):** code gathers Amazon's v4 recommendations for the ASINs (200, bid per match type) and the account's own search terms from ad groups that advertise them (60 days); `utils/keyword-research.util.ts` merges, leaves out (already running in those ad groups, their negatives, searches made to read, ASINs, over 10 words, 15+ clicks with no order), scores (orders 1 = 25 up to 5+ = 65, halved when under half the words match the titles since ad groups mix products; Amazon rank up to 40; title words 15; Google volume when connected) and keeps 150. Claude then picks up to 40 with match type and reason in ONE structured call per product group (`keyword_picks` schema); picks not on the shortlist are dropped and every bid comes from code (`bidFor`: Amazon's for the match type, else the term's own CPC, else the account's 30-day CPC; held at the account max bid). AI off or failing: the scored order. Bids over 3x the usual CPC are marked `bid_above_usual`. Cached 6 h. Verified on account 192 (2,136 candidates, 20 sensible picks, about 20 s).
- **Many products:** `groupProducts` splits them into groups of similar products (same parent, then title-word Jaccard >= 0.3, at most 50). Up to 3 groups are answered in the chat turn (side by side); more start a durable task (`services/bmate-keyword-task.service.ts`, intent `keyword_research`, one optional read step per group, at most 40 groups, summary posted in the chat); `keyword_ideas { task_id, group }` returns one group's products and keywords for the campaign card. "per group" / "groups" in the admin's message allows one campaign card per group.
- **Google Keyword Planner** (`lib/google-keyword-planner.client.ts`, `services/google-keyword.service.ts`, `utils/google-keywords.util.ts`): Google Ads API REST, `generateKeywordHistoricalMetrics` (volume and 12 months for up to 10,000 keywords a request; close variants share the figures) and `generateKeywordIdeas` (up to 20 seeds: Amazon's top 10, the 5 best proven terms, title phrases). One request at a time, 1.1 s apart; 429 / RESOURCE_EXHAUSTED / 5xx retried 3 times. Country and language per marketplace in `GOOGLE_TARGET` (geo 2000 + ISO numeric). Volumes are cached for every account in main-DB `keyword_volume_cache` (30 days, "no figure" remembered too), ideas in memory for a day. In research: volume adds up to 20 points and trend up to 5; Google-only ideas get the account CPC as bid, sink when under half their words match the titles, and at most 40 enter the shortlist; Claude sees `v` / `t` / `g` and is told Google is demand, not Amazon evidence. `sources.google.status`: `not_connected` (no credentials: Amazon data alone), `not_available_here`, `unavailable` (Google failed; cached figures kept), `ok`. Needs a developer token with Basic access (Explorer cannot use the planning services). Not yet called live: no credentials in the local environment.

### 4.7b History page (every change, one undo per change)

`/history` (seller route + top-level sidebar item) lists every change to the seller's ads, newest first, with an Undo per row.
- **Table:** tenant `change_events`, append-only and **kept forever** (never add it to `log-retention.service.ts`). One row per field change; an undo is a NEW row (`undo_of_id`), the original gets `status='undone'`.
- **Writer:** `changeEventService.record()` (`services/change-event.service.ts`), best-effort, only for changes Amazon confirmed. Called from rule-eval `writeLog` (`changeFromLog`), the harvest worker, and the manual edit paths in `advertising.service.ts` (bids, states, campaigns, ad groups, product ads, portfolios, keyword/negative create, negative delete, day-parting schedule on/off). Day-parting's hourly bid moves are deliberately NOT recorded.
- **Undo:** `services/change-undo.service.ts`, `GET /history`, `POST /history/:id/undo`. Refused (with a seller-readable reason) when already undone, when a newer change touched the same thing, when a later sync shows a different value, for removed/archived items, stock-guard pauses and schedules. A strategy switch undoes by switching back to the previous preset (`getPresetByName` matches the stored name, old em-dash spellings included). Reuses `routeKey`/`sendRestore` from `change-history.service.ts`. Undoing an added keyword pauses it; undoing an added negative removes it (permanent on Amazon). Undo is always ONE step back (the value just before that change); only a group's newest change can be undone.
- **Grouping:** the list shows one card per thing and kind of change (`listGroups`, keyed like `timelineKey`: a keyword's bid and its on/off are separate cards; added + on/off share one). "View older changes (N)" calls `GET /history/group?entity_type&entity_id&field` for that thing's full history, unaffected by the date filter.
- **Effect line:** `services/change-effect.service.ts` says what each change did. Bid changes compare 14 days before against the days after, up to the next change of the same bid (`afterWindow`), judged with the AI check's `judgeChange` (worked / no real change / made it worse / still measuring). Also covers keywords added (results since), blocked terms (30-day cost before blocking) and campaign budget or on/off. Keyword rows are read in one query per ad type (`dailyStats`), since the targeting reports have no keyword index.
- **Rule hold:** rule-eval skips anything the seller undid in the last `UNDO_HOLD_DAYS` (7).
- **Backfill:** on boot, the remaining `adv_applied_rule_logs` rows are copied in once as view-only rows (no `entity_id`).

### 4.7b-2 Outside changes (made on Amazon, not by Bid Bison)

Found on That Mouse (UK), Oct 2026: bids set to the 25p cap and placements set to 0% were changed back overnight by another tool ("[ProductAI]" campaigns), with nothing in History. `services/outside-change.service.ts` (pure rules in `utils/outside-change.util.ts`):
- **Detection rides the syncs** (no extra listing): bid-sync (SP/SB keywords, SP/SB/SD targets) and campaign-sync (budgets; SP placements from the v3 list's `dynamicBidding`) compare the live value with Bid Bison's last CONFIRMED one, read before the sync overwrites it: `all_targeting_list.bid_synced_at` (set only by bid-sync; a report-seeded bid is never compared) and `all_campaign_list.placements_synced_at` (the placement columns default to 0). A first sync only sets the baseline.
- **Bid Bison's own changes are left out**: a moved value counts only if no `change_events` row (any source but `outside`) set that thing to that value since the baseline (3-day lookback). The rule engine does not update `all_targeting_list` but records every change; day-parting keeps the stored bid current. Bid Bison's placement edits (`updateCampaignPlacement`, `updateCampaign` with placements) are now recorded (`placement_top|rest|product`) and update the stored columns.
- **Times from Amazon**: `AmazonAdvertisingClient.changeHistory` (POST /history, SP/SB; verified live: answers only for named ids/parents, max 10 per request, window < 90 days, no "who" field) for the campaigns that moved, at most `MAX_TIMED_CAMPAIGNS` (30) per sync, never for day-parted campaigns (their hourly moves are in Amazon's history but not in ours). Each outside edit becomes a History row at Amazon's time with its old/new value; otherwise one row at the time it was found. No duplicates across syncs.
- **History**: source `outside` ("Outside Bid Bison (Amazon console or another tool)"), its own filter (`who=outside`, `/history?who=outside`); "Bid Bison" excludes it. Bid/budget rows can be undone like any other.
- **Limits** (`account_max_bids`, same rows): max bid (existing), `max_placement_pct` (SP) and `max_daily_budget` per ad type, set in the Keyword Report bar ("Account limits"), which also shows campaigns over a limit and the outside changes of the last 7 days. With `lower_existing`, bids are lowered by `maxBidService.enforceAfterSync` and budgets/placements by `enforceCampaignLimits` after campaign-sync (History source `max_bid`, "your account limit"; skipped while paused).
- **Autopilot**: an `outside_changes` diary line when outside changes are found and Autopilot is on.
- Dry run on account 192 (3,166 bids, 985 budgets, day-parting on): no false differences.

### 4.7b-3 Placement adjustments and the real cost per click

Amazon charges up to bid x (1 + placement %) on Top of search, Rest of search and Product pages; That Mouse (UK, Oct 2026) had adjustments of 1-20% pushing clicks above its 25p cap, fixed by hand in the console daily. Pure rules in `utils/placement-cpc.util.ts`, data in `repositories/placement.repository.ts`.
- **Placement page** (`GET advertising/campaign-placements` report path, `getPlacementReport`): each row (one placement of one campaign; labels "Top of Search on-Amazon" / "Other on-Amazon" = rest / "Detail Page on-Amazon" = product pages / "Off Amazon" = none, `placementOfLabel`) carries `adjustment_pct` (as campaign-sync last read it; null = not read yet), `max_possible_cpc` (the campaign's highest enabled bid x (1 + its highest %)), `strategy_max_bid` (lowest max_bid / max_afford_bid of the active AI strategies covering it) and `cpc_warning` (above the strategy or account max, the lower wins). `placement_limits` sits beside `records`. Client: `placement/lib/placement-adjustment.tsx` (inline edit, "Max CPC possible", bulk "Set adjustment" for selected rows, page warning).
- **Editing**: `PUT advertising/update-placement` (single) and `PUT advertising/update-placements-bulk` (`bulkUpdateCampaignPlacements`: one update per campaign, 100 campaigns per `bulkUpdateSPCampaigns` call, merged with the live values). Both hold at the account placement limit (`placementToSend`, `held_at_limit` / `held_count`), count only Amazon's per-campaign SUCCESS (the single edit used to report a refusal as applied; now 422 with Amazon's reason) and record History + the stored copy (`recordPlacementChanges`). A placement set to 0% is sent as 0 (`mergeDynamicBidding`): Amazon keeps a placement left out of the list at its old value, so dropping zeros meant a boost could never be removed (found live on account 192, Nov 2026; edit, bulk edit and restore then verified live).
- **AI strategies** (rule-engine SP bid executor, AI_STRATEGY masters incl. Autopilot): a new bid is held at min(strategy max, max affordable bid, account max) / (1 + the placement % from `placementHoldPct`) (`holdForPlacements`), never below Amazon's minimum; placements never read change nothing. `placementHoldPct` (ad expert, Nov 2026): the highest % only when Top of Search takes more than 50% of the campaign's spend (placement report, the tuner's 14 settled days, `placementRepository.spendByPlacement`); otherwise the % of the placement that takes the most spend, and no hold when that is Off Amazon; no spend known = the highest %, as before. Manual Rule Book rules are unchanged. Logged as `held_for_placements`.
- **AI Top of Search tuning** (`services/placement-tuner.service.ts`, pure rules `utils/placement-tuner.util.ts` `decideTopOfSearch`): once per AI check (scheduled sweep or Check now, never a single "Run now"), right after the check opens and before any bid rule, for the ENABLED SP campaigns of active AI bid strategies (`tunableCampaigns`; a campaign in two strategies is credited to the lowest master id). Window: 14 days ending yesterday minus `AI_DATA_LAG_DAYS.SP` (`placementWindow`), 14-day sales/orders. Needs 30+ Top of Search clicks and 10+ Rest of Search clicks with a sale. Raises Top of Search 10 points when its ACoS is 25%+ below Rest of Search, lowers 10 when 25%+ above; Top of Search with no sale counts as above only once its spend is 1.25 x Rest of Search's cost per order (one usual sale would still leave it 25% worse). At most one change per campaign per 14 days (any `placement_top` row in `change_events`, a person's too). Range 0% to 100%, held at `account_max_bids.max_placement_pct` when lower (there is no "allow above 100%" setting); a value already above is only lowered. Rest of Search / Product pages never touched; adjustments not read yet = nothing. Sent through `bulkUpdateCampaignPlacements` (account limit, Amazon's per-campaign answer, History source `rule` with `source_id` = the strategy and `source_name` "AI placement tuning", so Autopilot's show as `autopilot`; stored columns updated). Preview (not live) only logs. A campaign whose boost moved gets no bid changes in the same check (`AiCheck.placementChanged`, `aiPlacementHold` at the top of `decideBid`) and is listed in `skipped_campaigns` ("Placement changed this check..."). Fails open.

### 4.7b-4 Off-Amazon reach ("Adjust reach on and off Amazon", SP)

Amazon (Aug 2026) shows SP ads off Amazon by default ("Increase reach"); the console offers "Limit reach to Amazon". Placement adjustments do not apply off Amazon. In SP v3 it is the campaign's `offAmazonSettings` object, `{ offAmazonBudgetControlStrategy: 'MAXIMIZE_REACH' | 'MINIMIZE_SPEND' }` (the enum Amazon named when refusing an invalid value; `{}` = never changed = increase) (`utils/off-amazon.util.ts`).
- **Read:** campaign-sync stores it in `all_campaign_list.off_amazon_settings` (JSON; `{}` = default, verified on account 192 where all 50 campaigns answer `{}`) and logs the first non-empty value it meets (`campaign-sync: off-Amazon setting seen`). `offAmazonReachOf`: `{}` or MAXIMIZE_REACH -> increase, MINIMIZE_SPEND -> limit, unread -> null.
- **Campaign list:** `getCampaignsList` adds `off_amazon_reach` per row and `off_amazon_writable` (`withOffAmazonReach`, failure-safe). Client `campaign-list/lib/off-amazon-reach.tsx`: an always-shown "Off-Amazon Reach" column, a bulk menu item and a click-to-change tag (both only when writable).
- **Change / create:** `PUT advertising/campaigns/off-amazon-reach` (`setOffAmazonReach`, 100 per Amazon call, History field `reach`, not undoable); `GET` on the same path returns `{ writable }`; the SP wizard step 1 shows "Limit reach to Amazon" (`ReachChoice`) and sends `off_amazon_reach`. `OFF_AMAZON_WRITE` holds both values, so the column control, bulk change and wizard choice are shown. Verified live on account 192 (Nov 2026): two paused campaigns set to limit, read back MINIMIZE_SPEND, set back to increase, read back MAXIMIZE_REACH.
- **Placement page:** `getPlacementReport` returns `by_placement` (`totalsByPlacement`: Top / Rest / Product pages / Off Amazon, spend, sales, ACoS, share of spend, for the whole filter), shown as `PlacementSpendSummary`.

### 4.7c AI check (48-hour cycle, hold/keep, "AI is working" screens)

Every AI strategy (`rule_mode = 'AI_STRATEGY'`, including Autopilot's) is checked on ONE **48-hour** cycle per account and marketplace: when the last scheduled, finished check (`lastScheduledCheckAt`, `ai_check_runs`) is 2+ days old (`aiCheckDueToday`), every AI strategy runs in the same daily sweep, so one check covers every managed campaign (it used to be a cycle per strategy, which drifted onto alternate days). If the anchor cannot be read, each strategy falls back to its own cadence (`aiScheduleOf`). Every screen takes the next check from `nextAiCheckAt` (the sweep is 12:xx UTC, shown as 13:00 on its day); the Autopilot page names the weekly strategy review separately. Each check stores `campaigns_in_scope` and `skipped_campaigns` (campaign, reason: paused, archived, removed, no data), shown in the check card and details. Manual Rule Book rules and "Run now" are untouched.
- **Hold / keep.** Before a keyword is evaluated, `entitiesToSkip` asks `aiHoldSet` (`services/ai-check.service.ts`) which keywords the AI changed in the last 21 days (from `adv_applied_rule_logs`) and judges each change with `judgeChange` on 14 days before vs the days since. **Measuring** (under 7 days or 20 clicks) → hands off. **Worked** (lowered: ACoS fell, sales/day not down >10%; raised: sales/day up ≥5% with ACoS ≤ 1.1× target) → hands off for up to 14 days after the change. **Flat/worse** → the normal rules run again. Low traffic gives up after 14 days (`flat`) so a keyword is never frozen. SP/SB/SD use their own report tables (`REPORT` map).
- **Plumbing.** `AiCheck` is opened once per sweep (live mode only writes rows); each AI master enters an `AsyncLocalStorage` scope (`aiCheckStore.enterWith`), so `entitiesToSkip`, `writeLog` and the executors (`aiSeen`) reach it without new parameters. Everything is best-effort and **fails open**: a bookkeeping error means the engine acts as before, never an exception.
- **Tenant tables** (`migration/user_migrations/ai_check.ts`, created lazily via `aiCheckSchemaService.ensureForTenant` and by the Autopilot backfill): `ai_check_runs` (one row per check, distinct-keyword counts, headline), `bid_decisions` (raise / lower / measuring / kept, with reason and the metrics decided on; keywords that were simply fine are only counted), `bid_outcomes` (one verdict per keyword and change date: worked / flat / worse, unique key makes it idempotent). Kept forever.
- **Read side.** `GET /ai-activity/summary | checks | checks/:id | entities?ids=` (`ai-activity.*`). Client: `component/ai-activity/` — header `AiPill` (sellers, only when a strategy is active), `CheckReportCard` (Dashboard, AI Strategies, Autopilot), `CheckDetailsModal`, keyword `AiBadge` (keyword report; only for keywords with a recorded decision). Every number is a count from a real check; copy must never claim more than the rows say.
- **Timeline and scoreboard.** `GET /ai-activity/timeline` merges finished checks, days on which verdicts landed (`bid_outcomes`) and, from `change_events`, keywords found / search terms blocked by automation. `GET /ai-activity/scoreboard` reuses `autopilotInsightsService.outcomes` (wasted spend stopped, keywords found and their sales, before/after `performance`) plus check, decision and verdict counts. The success rate is `null` until `MIN_VERDICTS_FOR_RATE` (5) verdicts exist, and the before/after block always carries the "other things also move ACoS" caveat. Client: `AiScoreboard` and `AiTimelineCard` (AI Strategies), `AiTimeline` (Autopilot "What happened" tab).
- **Retention surfaces.** `GET /ai-activity/retention` (`aiActivityService.retention`, whole account: checks, keywords watched, wasted spend stopped, keywords found, success rate) is mounted ABOVE the first `dataGuard` (`routes/ai-activity-open.routes.ts`) because the locked screen and the cancel dialog must read it for a lapsed or cancelling seller. `has_ai` is false until a real check exists, and every surface then says nothing about the AI. Client `component/ai-activity/ai-retention.tsx` (`useAiRetention`, `AiRetentionPanel`) feeds the trial banner (`announcement-banner`), `SubscriptionLocked` and the cancel dialog (`setting/lib/cancel-subscription-modal.tsx`).
- **Emails.** Not one per check. (1) `ai-first-check`: once per seller on a live trial, queued by `maybeQueueFirstCheckEmail` after the first finished check (jobId `email-ai-first-check-<userId>`), skipped when unsubscribed or the check saw nothing. (2) the existing `trial-ending` notice now carries `aiResultsBlock` when the AI has results. The weekly AI digest is unchanged.
- **Check now and missed checks:** `POST /ai-activity/check-now` (`aiActivityService.checkNow`) queues a rule-evaluation job with `aiCheckNow: true`: every ACTIVE AI strategy runs now, recorded as a `manual` check (does not move the 48-hour cycle); refused while one is running. Autopilot's "Check now" calls it beside the plan re-generate. The summary carries `overdue` (no finished scheduled check in `CHECK_EVERY_DAYS + 1` days) and `last_failed_at`; the header pill turns amber for either, and failed checks are timeline items (`kind: 'failed'`). An unfinished check leaves the account due, so the next daily run retries.
- **Audit fixes (Nov 2026):**
  - Amazon refusals carrying only `index` are matched to their entity (`withIdsByIndex` in `runChunkedUpdate`); they were logged "No response from Amazon for this entity" with the reason lost (one account: 20 of 21 AI bid changes). Plain-array refusals keep `description` as `details`.
  - SB THEME targets are skipped by the SB bid rule (no verified `/sb/themes` route; they were refused every run).
  - A check that saw nothing says why (`headlineWithContext`): report data missing or older than `DATA_STALE_DAYS` (3) across SP/SB/SD (`newestReportDay`), or active AI strategies with no sub-rules (`noteEmptyStrategy`, skipped-campaign reason).
  - Strategy create removes the master if its tiers fail to write; change strategy and Rule Book edit write the new sub-rules before deleting the old (`maxSubRuleId` / `deleteSubRulesUpTo` / `deleteSubRulesAbove`), so a failure never leaves an empty rule.
  - Two switched-on AI strategies on one campaign are refused (409, `StrategyConflictError`, `strategyOverlaps`) on apply-and-activate and on switching on; Autopilot's own activation passes `{ internal: true }`.
  - The Autopilot planner skips accounts the data-fetch gate has cut off (the pacer still runs to hand budgets back). With no data and the Advertising connection flagged for reconnect, it writes `needs_reconnect` and stops retrying.
  - **Amazon's minimum per ad type (16 Nov 2026):** Amazon refused Jack's Sponsored Brands cuts to 0.10 / 0.14 ("[minBid: 0.15, ...]") against our 0.02 currency floor. The three bid executors now floor at the higher of `getBidLimits` and `learnedMinBids` (`repositories/max-bid.repository.ts`: the highest `minBid` Amazon gave in its refusals for that marketplace and ad type in the last 90 days, read with `minBidFromRefusal`; fails open).
  - **SB bid executor (16 Nov 2026):** decides from the floored bid like SP/SD (a 0.05 SB bid cut by 50% used to send 0.12), skips vCPM campaigns like SD (`vcpmCampaignsOf`, shared), and skips THEME targets before the AI sees them (they were counted in the check). SD has no match types, so a match-type filter does not apply to SD rules.
  - **`adv_applied_rule_logs` times are all milliseconds:** the harvest writers stored a YYYYMMDDHHMMSS number (NOW() into a BIGINT). They now write `UNIX_TIMESTAMP()*1000`; the harvest readers use the `date` column or `unixSecondsSql`; `appliedRuleLogTimeBackfillService` (startup, idempotent) converts the old rows.
  - **AI health scope:** Autopilot paused by a person (seller or admin) no longer puts a marketplace in scope (`aiMarketsOf`; a breaker pause still does), and Autopilot on with no active strategy shows "Autopilot is on but nothing is running yet".
  - `nextAiCheckAt` uses the real time of the last scheduled check (+2 days), so the shown time follows each account's jittered slot (the sweep runs 12:xx server time; production servers and the DB session are UTC).
- **Comparison group (holdout) and real impact (Nov 2026):**
  - A fixed share (`DEFAULT_HOLDOUT_PCT` in code, 10 since 12 Nov 2026 (was 5); `AI_HOLDOUT_PCT` in the env overrides it; max 20, `0` = off) of each account's keywords is never changed by AI bid rules (`utils/ai-holdout.util.ts`, FNV hash of marketplace + keyword id, so the same keywords every run).
  - They are still evaluated: `applyAndLog` takes the would-be change out of the batch and `AiCheck.recordHoldout` writes it to `bid_decisions` as action `holdout` (never shown to the seller: excluded from check details and keyword badges). `ai_check_runs.holdout` counts them, and the headline says "held back unchanged as a comparison group".
  - `GET /ai-activity/impact` (`services/ai-impact.service.ts`, pure maths in `utils/ai-impact.util.ts`, cached 6 h) measures every AI bid change with 14 complete report days after it (`isMature`), lowered and raised apart, by difference in differences:
    - Against the holdout's would-be changes once they have 100+ clicks a side (`comparison: 'holdout'`, exact).
    - Before that, against untouched keywords in the same campaigns (`comparison: 'untouched'`, labelled weaker: regression to the mean favours lowering and penalises raising).
    - Verdicts: helped / mixed (ACoS bought with sales, or sales bought with ACoS) / hurt / no_clear_effect / not_enough_data.
    - First run (5 Nov 2026, untouched comparison): lowering helped on Jack (-9.6 ACoS pts) and was mixed on ZZcellular (sales lost); raising hurt on both.
  - The success rate leaves out "flat" verdicts that only mean too few clicks (`reason LIKE 'Only % clicks in %'`, `success.too_few`).
- **Cautious raises and rollback (Nov 2026, `utils/ai-raise.util.ts`, AI strategies only, SP/SB/SD executors via `aiAdjust` / `aiRollback`):** the first impact run showed raises hurting (Jack 7 of 227 judged raises worked). A raise now needs `RAISE_MIN_CLICKS` (20) and `RAISE_MIN_ORDERS` (2) in the rule window, ACoS at or under the strategy target, no earlier raise judged flat/worse in the lookback, and moves at most `RAISE_MAX_STEP_PCT` (15%) a step. A raise judged `worse` whose bid still stands is rolled back to the bid before it, before any rule is evaluated (`rollbackBid`, log text "Rolled back the raise of ..."). `AiCheck.prior` carries direction and bids; the headline counts raises held back and raises taken back. Replayed on stored decisions: Jack 18 of 90 raises would have been held, ZZcellular 33 of 46.
- **Cautious cuts, direction guard, fairer verdicts (12 Nov 2026, same files plus `utils/ai-check.util.ts`, `services/ai-check.service.ts`):** the second measurement showed cuts on keywords that SELL doing the harm (Jack: 39 worse vs 14 worked; cuts on keywords with no sales: 0 worse), and raise rules cutting winners.
  - `directionGuard`: a raise rule never lowers a bid and a cut rule never raises it. Caps (strategy ceiling, max affordable bid, placement hold) used to turn "Keep cheap winners" into a cut ($1.15 to $0.83, Best Connections). The account max bid is still enforced at send and after each sync.
  - `cautiousCut` (keywords with 1+ orders in the rule window only): needs `CUT_MIN_CLICKS` (20) clicks, and 2+ orders or `CUT_ONE_ORDER_MIN_CLICKS` (30) clicks; moves at most `CUT_MAX_STEP_PCT` (10%); never after a cut judged `worse`. Cuts on keywords with no orders are unchanged. Refused cuts count as `cut_held` in the headline.
  - `rollbackBid` now also restores a cut judged `worse` ("Rolled back the cut of ..."). A rollback is never rolled back (`PriorChange.rollback`, read from `ROLLBACK_PREFIX` in the log text).
  - One change per keyword per check: `AiCheck.touched` (filled in `applyAndLog`, read in `entitiesToSkip`); a later tier used to act again on the report's stale bid (the same rollback sent twice).
  - The log line says what was really sent when the step was made smaller (`changeText`).
  - `judgeChange` takes `peer` (`peerTrend`): the same before/after windows for the untouched keywords of the campaign, or of the whole account when the campaign has under `PEER_MIN_CLICKS` (50) clicks a side (one query per change date, `loadWindows`). Sales and ACoS are judged against that trend (Jack's untouched keywords fell 32%, which had been counted against every cut). A cut on a keyword with no sales either side that brought spend down 10%+ counts as `worked`.
  - Replayed on every AI change of 1 to 11 Nov (Jack, ZZcellular, LifeSource, Best Connections, Zuma6, Matt): no raise rule lowering, no cut on a selling keyword over 10%, no bid at 0; Jack 114 of 233 the same, 75 held, 44 smaller, 21 raise-rule cuts stopped.
- **The seller's own lower bid is the AI's ceiling (13 Nov 2026, That Mouse):** the newest human bid change (History source `you` / `bmate` / `outside`) in the last `MANUAL_CAP_HOLD_DAYS` (14) that LOWERED a bid is a ceiling (`manualCeilings`, loaded once per scope by `aiManualCaps` from `change_events`). AI raises (and raise rollbacks) are held at it (`applyManualCeiling` in `aiAdjust` / `aiRollback`, counted `manual_cap`, a `held` row "held at your own bid of £0.13, set in the Amazon console on 10 Nov"); an AI raise that went above it after it was set is taken back to it (`manualCapRestore`, not held as measuring). The AI may still lower.
- **Spend above what an order may cost (13 Nov 2026, Vitalura):** an AI strategy's no-sale tier (`isNoConvertTier`: orders = 0, a cut) also acts on a keyword with 0 orders whose spend is above the allowed cost per order (`allowedCostPerOrder` = expected order value x target ACoS; order value from `aiOrderValues`: the product's average unit price from the orders report when the SP ad group advertises one ASIN (`loadAveragePriceByAsin`), else the campaign's 60-day ad sales per order, else the account's) once it has `WASTE_MIN_CLICKS` (5) clicks (`wasteVerdict`, `aiWaste`). Same tier action and every guard (cautiousCut, floor, max bid, holdout, touched). Never a keyword with an order. Counted `waste_cut`.
- **Top of Search tuning in the check (Nov 2026):** the check also moves SP campaigns' Top of Search boost (4.7b-3, `placement-tuner.service.ts`). `ai_check_runs.placement_raised` / `placement_lowered` count them, the headline says "Top of Search boost raised on 2 campaigns, lowered on 1" (`placementLine`), and those campaigns' bids wait for the next check (skipped-campaign reason "Placement changed this check").
- **Report reasons:** `AiCheck.note` writes `held` (a change the AI wanted and held back, `heldText`) and `watching` (spend, no sale, not acted on, with why: "8 clicks, £5.00 spent with no sale yet, under the 20-click minimum; spend is under the £16.50 an order may cost") rows to `bid_decisions` at finish for keywords nothing else decided; `ai_check_runs.held` / `watching`; `left_alone` no longer counts them. Check details tabs: Raised / Lowered (old -> new bid) / Held back / Spend, no sale yet / Kept / Measuring; the report card shows raised and lowered apart. Keyword badges still show only raise / lower / kept / measuring.
- **AI health (admin page, Nov 2026):** `services/ai-health.service.ts` builds one row per account and marketplace the AI manages today (active AI strategy or Autopilot set up; seller/org on a live plan or agency/ESF Pro, data fetch not cut off). Facts: newest report day, last finished scheduled check, failed check, AI bid changes Amazon refused in 7 days (and the top reason), Advertising reconnect flag, empty strategies, campaigns in two or more active BID strategies, breaker pause, verdict counts. `utils/ai-health.util.ts` `problemsOf` turns them into error/warn lines. `GET /admin/ai-health` (cached 10 min, `?fresh=1`), `GET /admin/ai-health/:userId/impact?marketplace_id=` (the impact measurement). Client: admin `/ai-health` (`modules/pages/admin/ai-health/`). The daily `ai-health-alert` team email was switched off on 20 Nov 2026 (the weekly AI progress report covers it); the page stays. First run (5 Nov 2026): 19 accounts; 4 paying accounts (Zuma6, ScreenShield, Robertito, Jimi Patel) hold AI strategies created on 29 Jul 2026 with no rules inside (never ran); Jack and ZZcellular have opposing bid strategies on the same 40 / 97 campaigns.
- **AI progress report (Nov 2026):** `services/ai-progress-report.service.ts` `build({ from, to, userIds?, topN? })` / `renderPdf(data)`. Scope: the AI Health accounts (`aiManagedUsers` / `aiMarketsOf`, exported from `ai-health.service.ts`) plus any account whose AI changed bids or ran a check in the window. Per account: checks, keywords watched, raised / lowered / held (reasons grouped by tier, numbers stripped), rollbacks, comparison group, terms blocked / keywords added / wasted spend stopped (`autopilotInsightsService.outcomes` with a window), before/after KPIs (`adTotals`) vs the equal window before, `aiImpactService.impact` with the caveat; then each AI bid change (top 40 by window spend, the rest counted) with WHY (`bid_decisions` reason, else the tier's log line) and EFFECT (`bid_outcomes` verdict, else `changeEffectService.effectsFor` before/after; changes before 14 Oct 2026 have no recorded verdict), harvest lines with effects, and a weekly trend. One failing account is listed with its error. Engine changes come from `config/ai-engine-changelog.ts`: **add an entry whenever the AI's conditions change.** Full history: `REDIS_HOST=127.0.0.1 npx tsx scripts/ai-progress-report.ts [from] [to] [outfile]` (default from the first AI activity, to yesterday; writes `ai-reports/`, gitignored). Weekly: email-sequence repeatable `ai-weekly-progress` (`AI_PROGRESS_CRON` / `AI_PROGRESS_TZ`, default Monday 10:00 IST) mails the last 7 days' PDF to NOTIFY_EMAILS (`sendAiProgressReport`; no-op when unset). PDF helpers are shared from `weekly-report-pdf.service.ts` (`renderPdfDoc`, `sectionTitle`, `dataLayout`...).
- **Ad expert review (24 Nov 2026, branch `ai-expert-rules`, `config/ai-engine-changelog.ts`):** the answers to the 20 questions on the AI's rules. Built so far (`utils/ai-raise.util.ts`, `utils/ai-check.util.ts`, `services/ai-check.service.ts`):
  - No-sale cuts (orders = 0) move at most `NO_SALE_MAX_STEP_PCT` (40%) a check, `NO_SALE_EARLY_MAX_STEP_PCT` (25%) in the AI's first `EARLY_DAYS` (21, from the first `ai_check_runs` row, `AiCheck.early`); the waste threshold is `wasteMinClicks` = 1.5 / the account's conversion rate, at least 10 (`MasterScope.cvr`, from `aiOrderValues`).
  - Cuts on keywords that sell aim at `idealCutBid` (CPC x target / ACoS), at most `cutStepPct` (10% to 25% by ACoS / target) a check, never under the floor; the log says when the AI went further than the rule (`changeText` with `proposedBid`).
  - Raises: `raiseHasEvidence` (20 clicks + 2 orders, or 10 + 1 when ACoS <= 0.7 x target), step `raiseStepPct` (10% to 25% by how far under target).
  - After a rollback (`aiRollbacks` reads `ROLLBACK_PREFIX` log rows): the same move blocked `ROLLBACK_BLOCK_DAYS` (30), half a step until `ROLLBACK_HALF_STEP_DAYS` (60) (`rollbackLimit`).
  - A keyword whose newest bid change in 14 days was a person's (`manuallyChanged`, either direction) is skipped (`AiCheck.manualProtected`, headline "left alone because you changed..."), except an AI raise above the seller's lower bid, still taken back.
  - AI strategies read a window shifted back by `AI_DATA_LAG_DAYS` (SP 3, SB 7, SD 7 since round 2; cut tiers only); measuring days count against that end. Low-traffic changes are given up after `LOW_TRAFFIC_RELEASE_DAYS` (21; prior changes looked back `LOOKBACK_DAYS` 28).
  - Default bid ceiling: order value x target ACoS x conversion rate with `CEILING_MIN_ORDERS` (10) orders, else 3 x CPC (`defaultBidLimits`, `autopilotService.bidStats`).
  - Day-parting: boosts held at `PACING_HOLD_PCT` 70% of the budget, grids capped at `DAYPARTING_MAX_BOOST` (1.3).
  - Round 2 (the expert's answers to the follow-up questions, same branch):
    - Keywords that sell: no cut under `CUT_NO_CUT_RATIO` (1.1) x target (`near_target`), `CUT_SMALL_STEP_PCT` (5%) up to 1.25 x, then 10% to 25%.
    - Raise tiers read the latest days (`aiRaiseTier` in the worker uses the unlagged window); cut tiers keep `AI_DATA_LAG_DAYS`; SD lag is now 7 like SB.
    - `judgeChange`: a cut on a keyword at `BADLY_UNPROFITABLE_RATIO` (2) x target or more that brought it to target is `worked` even with sales down 10%+. The scoreboard shows "inconclusive (too little data)" for `too_few`.
    - Comparison group (`utils/ai-holdout.util.ts`): 5%, 3% at 10,000+ keywords (keywords counted from the last 30 days of the targeting reports), the top 10% by spend never in it (`topSpendIds`), a new group every `HOLDOUT_ROTATE_DAYS` (90, `holdoutPeriod` salts the hash). Loaded once per check (`loadHoldoutPlan`, `AiCheck.holdoutPct` / `holdoutExcluded`). The seller can switch it off: tenant `ai_settings.holdout_off`, `GET|PUT /ai-activity/settings`, switch under the AI scoreboard (`component/ai-activity/ai-comparison-setting.tsx`); `GET /ai-activity/impact` then answers `not_measured` (before/after stays).
    - Keyword lock: tenant `ai_keyword_locks`, `PUT /ai-activity/locks { ids, locked }`, `GET /ai-activity/entities` returns `locked`; lock button next to each keyword on the Keyword Report (`AiLockToggle`, `useAiEntities`). Locked keywords are skipped by every AI bid path (`entitiesToSkip`, low-impression raises).
    - Account max bid, optional `account_max_bids.keep_winners` (switch in the max-bid dialog, only with `lower_existing`): bids above the max that sell at or under the target ACoS (the AI strategy's on that campaign, else Autopilot's) are kept (`aboveMaxVerdict`, 30 days); unprofitable ones (ACoS above target with 10+ clicks, or no order past the waste threshold) come down `ABOVE_MAX_STEP_PCT` (10%) a day towards the max (`stepTowardsMax`); unclear ones wait; no target = lowered to the max as before. New bids are still always held at the max. The bar shows "N keywords above your max bid are kept there". Off by default (the seller's cap is hard, That Mouse). **Enforced at send too (review, Nov 2026):** with keep_winners on, a bid ALREADY above the max may stay or come down but never go up: `maxBidResolver` and `capBidsForAmazon` cap such a keyword at max(account max, its current `all_targeting_list` bid) (`keptAboveMax`, `accountCapFor`); before, both clamped it to the max, so the 10% step never happened and a kept winner was cut the first time anything sent its bid.
    - Learning period (`watchDaysFor`, `learningPeriodEnd`, `AiCheck.watchUntil`): from the AI's first check, `WATCH_NEW_ACCOUNT_DAYS` (14) when the account signed up under 14 days before it, else `WATCH_EXISTING_DAYS` (7). Only severe bleeders are cut (`isSevereBleeder`: 0 orders and spend over 3 x the allowed cost per order, or ACoS over 3 x target with 20+ clicks), at most 25% (`watchOnlyCut`); every other change becomes a `held` row "Learning period until ...: the AI would have ..." (`watchText`, `watch_held`, headline prefix). The placement tuner and low-impression raises wait; Autopilot's harvesting only blocks (`blockOnly`, `learningPeriodUntil`: outside a check with no check yet, 14 days from signup).
    - Low impressions (`services/low-impression.service.ts`, rules `utils/low-impression.util.ts`): once per check after the placement tuner, SP keywords of AI bid strategies, enabled, first seen 14+ days ago (`all_targeting_list.created_at`), under 100 impressions in the last 14 days, campaign not running out of budget (90%+ of the budget spent on 3 of the last 7 days), ad group not off (`advertising_campaign_ad_groups.ad_group_state`), not locked / held out / changed by a person in 14 days / in a campaign whose placement just moved: +20% up to the strategy's lowest max_bid / max_afford_bid, the account max and the top of Amazon's suggested range (`AmazonAdvertisingClient.getExistingKeywordBidTops`: v4 theme-based bid recommendations, BIDS_FOR_EXISTING_AD_GROUP, verified live on 192; keywords only, 40 ad groups a check). At most `MAX_RAISES_PER_CHECK` (100) a check, most impressions first (192 preview: 1,325 candidates). After 3 such raises in 90 days (History `source_name` "AI raise for low impressions") the keyword is marked no traffic (a `watching` row) and left. At most one such raise per `LOW_IMPRESSION_WINDOW_DAYS` (14) per keyword (the window still held the days before the last raise, so 3 raises stacked within a week), none while another AI change on it is still measuring. Candidates also include enabled SP keywords that `all_targeting_list` drops (it holds only keywords with impressions in 30 days) from the keyword mirror `advertising_keyword_targeting` (`quietKeywords`), when their age can be shown: the earliest add in History or report row in 90 days, 14+ days ago (the mirror is replaced each sync, so its own `created_at` is not an age). The placement tuner does not raise Top of Search while AI raises are stopped (safety check / 90% of the monthly budget); lowering still runs. `cautiousCut` aims from the lower of the window CPC and today's bid (a CPC above the bid put the ideal above it and a selling keyword over target was never cut). Not during the learning period or while the safety check stopped raises.
    - Review fixes: the budget pacer keeps each campaign at `CAMPAIGN_FLOOR_SHARE` (50%) of its own budget while pacing (`withFloors`; from 90% the even share applies); day-parting hours with under `FLAT_BELOW_CLICKS` (5) clicks stay at x1.0; Autopilot's harvest blocks a winner as negative exact in its automatic ad group with or without `AUTOPILOT_HARVEST_CAMPAIGNS`; History and the check card show "Inconclusive (too little data)" for a too-few-clicks verdict (`verdictKey`).
    - Built by parallel agents and merged: Top of Search tuning (4.7b-3), the safety check and budget pacer (4.7a-2), harvest campaigns (4.7a-2), stock percent bands and received-stock resume (4.7a-5), one bid strategy per lever incl. Rule Book rules (4.7a-3).
- **Not built yet:** AI-chosen bid floor/ceiling, `ai_memory` and the feedback loop into the Autopilot prompt.

### 4.7d B Mate (AI assistant, sellers and staff)

`/b-mate` (seller route, sidebar item right under Dashboard). Until 1 Dec 2026 staff-only; now also open to the seller / organization signed in to their own account (and so to an agency inside its client). The API (`routes/bmate.routes.ts`, mounted above the data guards) checks `bmateAccessMiddleware`: an impersonation token goes through `switchedAdminMiddleware` as before (`imp` = a real admin, or a confirmed account manager; `req.impersonatorId`); a plain token must be a seller / organization (type 3 / 4) and passes the data pages' own `agencyStatusMiddleware` + `subscriptionStatusMiddleware`, so a locked account cannot use it. The actor ("admin id" in the tables) is the impersonator, or the seller's own id; `isSellerActor(actorId, userId)` (= equal) marks a seller. A seller sees, opens, deletes and confirms only the chats and cards they started (`canSeeConversation`, `listConversations` filters `admin_id`, `decide`); staff see every chat of the account. The system prompt says it is talking to the seller (`bmateSystemPrompt({ seller })`). A seller's own B Mate change is written to History as source `you` (their edit; `runAction(..., bySeller)` skips `withChangeSource`); a staff change stays `bmate` ("Bid Bison team"). The rules below still say "admin": for a seller session that means the seller.
- **Screen:** fills the window from its top to the bottom of the screen like other pages, with the footer below (`useFitHeight`, measured, so banners do not push it off screen), no horizontal scroll (markdown tables render as wrapping tables, long names break), the earlier-chats panel open by default (the admin collapses it), a Claude-style input with a square up-arrow send button, and while it works a turning star with a changing word and the seconds (`ThinkingIndicator`).
- **Usage line** under the chat box (`UsageLine`): "B-Mate 0.1" (`BMATE_VERSION`; the AI model's name is never shown or sent to the screen), context used as used / total tokens, the last answer's time and tokens, and the chat's total tokens. Each turn's `turn_ms`, `input_tokens`, `output_tokens`, `context_tokens` and `model` are stored on the admin's `bmate_messages` row (`recordTurn`, best-effort) and summed by `usageSummary`.
- **Speed:** greetings, thanks and "ok" are answered without the model (`smallTalkReply`); the topic check runs beside the first model call; lookups of one step run together; independent DB queries run in parallel.
- **Less AI per answer** (measured on a 5-question chat: 148k to 74k tokens, about 16 to 12 AI calls): change tools are only sent when the message may lead to a change or answers B Mate's question (`wantsChange`; their descriptions are ~1,900 tokens a call); history keeps the last 12 questions and cuts older looked-up data to 400 characters (`trimHistory`); tool results drop empty fields (`compactResult`); a yes/no offer at the end of an answer becomes Yes / No buttons without an AI call (`splitTrailingQuestion`, `isYesNoQuestion`), and an information answer's needless closing question is dropped. Each turn's AI call count is stored (`bmate_messages.ai_calls`) and shown in the usage line.
- **Backend:** `services/bmate.service.ts` (conversation loop, at most 8 tool steps per message, stored in main-DB `bmate_conversations` / `bmate_messages` for audit) and `services/bmate-tools.service.ts` (tools). Routes under `/bmate/*`. It uses Claude tool use through `aiProvider.chatWithTools`.
- **Live keyword reads:** `live_keywords` (`services/bmate-live.service.ts`) reads keywords and targets straight from Amazon (all four auto groups, keywords with no clicks, state and bid; `bid_above` is strictly greater, `only_enabled_campaigns` reads the enabled campaigns live). `change_keyword_bids` / `pause_or_enable_keywords` cards take the old bid and state from Amazon too (`liveFor`; synced copy only when the read fails, and then never auto-run), show the match type (`cardLabel`), and leave out keywords already in the asked state. `list_campaigns` carries `states_as_of` (the last sync). After a confirmed or automatic keyword bid / on/off change, `runAction` reads it back from Amazon (`verifyOnAmazon`, `VERIFIED_TOOLS`; only ids Amazon accepted, at the value really sent, once more after 4 s) and the result line says what Amazon shows ("Checked on Amazon: all 2 now show the new bid", or which do not and why). `outcomeLine` says "Amazon accepted N", never "applied". Prompted by three 28 Oct chats (That Mouse "above 25p", Vitalura auto groups and EXACT/BROAD).
- **Reliability (Oct 2026):** the Ads client's one request path (`send`, `utils/amazon-retry.util.ts`) retries 429 for every call (Retry-After, backoff with jitter, 4 attempts, 30 s budget), 5xx and network errors for reads only, and refreshes the token once on 403 (PUT too). A change that gets a 5xx or no answer throws `AmazonAdsError` with `ambiguous`; bulk updates turn it into an item reason starting `UNKNOWN_OUTCOME_PREFIX`. B Mate then stores the action as `uncertain` (`outcomeLine`, `runAction`), never re-runs it, and Confirm refuses it. `recoverStaleActions` (every 10 min from `startStaleActionSweeper`, server start) turns actions left `running` for 15 min into `uncertain` and tells the chat. `trimHistory` drops tool calls whose result was never stored. A reply cut off at `max_tokens` runs none of its tool calls (`truncationGuard`). After a search-term, listing or order lookup in the same reply (`THIRD_PARTY_TEXT_TOOLS`), no change runs without Confirm. Read-back now also covers `change_campaign` (budget, on/off; `liveCampaignsByIds`); the stored result carries `verification`. B Mate changes reach History as source `bmate` (`withChangeSource`, source_id = the action id, shown to the seller as "Bid Bison team"). Logs: one line per tool call (turn, conversation, tool, outcome, ms) and per action (status, verification, ms).
- **Products without ads and live product ads (tester, That Mouse, Nov 2026):** `products_without_ads` returns the Dashboard popup's own list through `unadvertisedProductsService.list(..., { scope, waitMs: 90 s, all: true })` (never a copy): scope `running` (the popup) or `any` (no product ad at all, paused/archived and SB creatives included), `min_units` / `max_units`, paged; "still reading" / "unavailable" are said, never guessed. `list_product_ads` reads live (`unadvertisedProductsService.liveAds(db, mkt, 'any')`, 6 h cache shared with the popup, dropped on campaign create), enabled + paused by default, `include_archived`, paged; `advertising_product_ads` only as a fallback, labelled unreliable. `list_products` now honours `offset` (it was not in the schema, so every page repeated). `list_stock` takes `all_products` / `min_units`. A result whose ASINs have ad spend in `sp_advertised_product_report` that the ad list cannot explain carries `data_conflict` (`reportedAds`, `conflictNote`); `withConflictWarning` (`services/bmate-reply-checks.service.ts`) puts "This answer is not reliable" first when the reply does not say it.
- **No figure a lookup did not return:** `get_product` takes up to 20 `asins` / `skus` in one call and returns `fba_fulfillable_units` with `stock_source` / `stock_as_of` (`stockView`, from `loadStockByAsin`, AFN then MYI, the stock rule's figure), `units_sold_30d` (`unitsSold`), `ever_advertised` (live) and "not available: why" instead of empty fields (`compactResult` dropped nulls and the model filled them in). Big results are cut by rows as valid JSON with `rows_cut` (`fitToolResult`), not mid-row. After the final reply, `unsupportedFigures` checks every figure on a line naming an ASIN or SKU against this chat's stored tool results; if any is missing the model is asked once to replace them with "not available", then `unsupportedFiguresWarning` is appended if still needed.
- **Ask me before small changes:** per-admin switch next to the usage line (`b-mate/small-changes-setting.tsx`), `GET|PUT /bmate/settings`, main-DB `bmate_admin_settings` (`bmateSettings`); on = `Prepared.auto` is ignored and every change waits for Confirm. Default off (today's behaviour); `BMATE_AUTO_SMALL_CHANGES=false` still switches auto changes off for everyone (the switch then shows on and locked).
- **Durable tasks:** main-DB `bmate_tasks` / `bmate_task_steps`, `services/bmate-task.service.ts`, BullMQ queue `bmate-task` (`bmateTaskQueue`, job = `{ taskId, userId }` only, jobId `bmate-task-<id>`), worker `workers/bmate-task.worker.ts` (`runJob`: the job's account must match the task's; a finished task is left alone; an unexpected error fails the task on the last attempt). Steps persist before running and run in order; claims are atomic (duplicate jobs and two workers are safe). `read` steps run a read tool (2 min timeout, up to 3 tries); `compute` steps run registered code and, like `action` steps (which only mirror a confirmed card), are never re-run after a crash (`uncertain`). The B Mate sweep (`startStaleActionSweeper`) also recovers stale steps and re-queues planned/running tasks that stopped moving (`requeueStalledTasks`, 10 min). First task: `start_performance_analysis` (chat tool) / `POST /bmate/tasks` (202 with `task_id`) / `GET /bmate/tasks/:id` (status, progress, summary; own account only), `services/bmate-analysis-task.service.ts`: five read steps (overview, campaigns, wasted keywords, wasted search terms, top keywords) and a `performance_analysis` compute step (`buildAnalysis`, no AI) that states the period the data really covers, writes the summary to the task and as a chat message, and leaves at most one `pending` pause card (10+ clicks, no sale), never auto-run. **Retries:** a read failing for a passing reason goes back to pending with `bmate_task_steps.not_before` (`retryDelaySeconds`: 5 s doubling, cap 120 s, +30% jitter) and a delayed job (jobId `...-s<seq>a<attempt>`); nothing sleeps, `claimNextStep` will not take a step before its time, and the sweep picks up a lost delayed job. **Cards:** `decide` calls `onActionDecided` after the card's outcome is stored: done/failed moves a `waiting` task back to running and queues it once (`...-a<actionId>`); uncertain leaves it waiting with a note (nothing replayed); cancelled/expired cancels the task. **Page:** `getConversation` returns the chat's last 5 `tasks`; `b-mate/task-progress.ts` (`useTaskPolling`) polls planned/running ones every 3 s (doubling on errors, cap 30 s), stops on finish, waiting or unmount, and reloads the chat once when one finishes (`TaskProgressCard` above the chat).
- **Analysis data quality (Oct 2026):**
  - **Coverage and freshness:** the report reads (`list_campaigns` / `list_keywords` / `list_search_terms` / `list_products`) return `coverage` (`utils/bmate-data-quality.util.ts`): days with rows, `data_through`, and `stale` when the newest report is more than 3 days behind. It is read from the table itself; an unreadable table is unknown, never zero. `list_campaigns` measures `sp_targeting_report` plus the SB/SD campaign reports, where its numbers come from.
  - **Attribution:** each read returns `attribution`, the window apart from the period. An SP `attribution` 7d/14d argument picks the columns through `spCols`. SB is a fixed 14-day figure, SD has no recorded window, and campaign totals are mixed (the shared `getCampaignMetricsSnapshot` stays 7d). `still_settling_from` marks the days whose sales may still rise.
  - **Paging:** `offset` paging (50 a page, deterministic tie-breaks) with `result` (`complete`, `total_matching`, `next_offset`) and `totals_all_matching` (sums of every matching row). A SUM of no figures is `null`, not 0.
  - **Converting search terms:** search terms are grouped by normalised text, with the campaign they sold best in and `campaigns`. `only_converting` / `check_targeting` add `targeting` from `services/search-term-targeting.service.ts`: `already_targeted` (any evidence, with where), `not_found` (only from a complete keyword mirror under 72 h old), or `unknown`. It uses a few bulk queries per page, and ASIN terms are checked against SP product targets.
  - **Keyword listings:** `listAllSpKeywords` / `listAllSbKeywords` page through `utils/amazon-listing.util.ts` `collectPages` (dedupe, repeated-token stop) and report `ListingStatus`. bid-sync replaces `advertising_keyword_targeting` only from a complete listing; a truncated one used to wipe keywords that still existed.
  - **Target names:** product targets and auto groups are named in plain words (`utils/target-label.util.ts` `targetLabel`): `Category "Jeep Soft Tops", rating 0 to 4 stars`, `Product B0..`, `Theme "..."`, `Substitutes (auto group)`. Keywords keep their exact text. Used by `cardLabel`, `labelOf` and `live_keywords`; `targetText` keeps every clause of a live expression. `list_orders` dates are formatted in SQL too.
  - **Report day bounds:** the first and newest report days are formatted in SQL (`DATE_FORMAT`). mysql2 returns a DATE as local midnight, so `toISOString()` on a non-UTC process reads it a day early (found validating account 192). Coverage keeps `gap_days` (holes inside the stored range) apart from a late tail, so one source being late cannot hide another's hole.
  - **Analysis task:** seven steps, and only the campaign read is required; the other reads are `optional`, so a failure is skipped and named in the summary. Totals are account-wide. A pause card is made only when the keyword report is fresh, covers the period start and has no gaps (newest days not yet arrived are allowed). Preparing that card reads current bids from Amazon (a read, never a change), and converting terms are suggested only when `not_found`, with 2+ orders and ACoS at or below the account's, never as a card.
- **Read tools:** `account_overview` (also this month's total store sales and TACoS), `list_campaigns`, `list_keywords` (`ad_type` SP/SB/SD), `list_search_terms` (SP/SB; SD has none), `list_products`, `list_ad_groups`, `list_product_ads`, `list_negatives`, `list_portfolios`, `get_placements`, `list_automations` (AI strategies, Rule Book rules, day-parting, Autopilot and its plans), `list_strategy_presets`, `recent_changes` (carries `change_id` / `can_undo`), `sales_summary` (total sales via `getOrderSales`, the dashboard definition, plus TACoS), `list_stock` (days of stock left via `computeDaysOfStock`, `max_units` filter, `suggested_restock_30d`), `list_alerts` (recommendation alerts), and seller data from the SP-API reports, read-only: `get_product` (by SKU or ASIN: title, price, listing status, stock, listing issues, 30-day ads; says plainly when it does not exist), `list_listings` (by status, with Amazon's reason from `merchants_listings_fyp_report` when present, otherwise a `likely_reason` labelled as inferred), `list_orders` (order and item facts only, never buyer names or addresses; ship country only; unshipped = Pending / Unshipped / PartiallyShipped / Shipping; `matching_orders`).
- **Periods:** every dated read takes `days` (up to 730) or `start_date`/`end_date` (`periodOf`, at most 2 years, never past yesterday). When a period starts before the account's first report day, the result says so (`coverage`, `data_available_from`), so missing data is never read as no sales. The prompt carries a worked example of which year a bare month name means (`monthExample`).
- **Stock loaders** (`loadStockByAsin`, `loadDailyUnitsByAsin`, `loadOutOfStockDates`) live in `repositories/inventory.repository.ts`. `loadStockByAsin` reads a fresh (`MYI_FRESH_DAYS`, 3) Manage Inventory (MYI) row first, then the AFN report, then an older MYI row, then the listings (Product List shows this same figure; Product Details takes each SKU's newest row, not the highest any past row held): on That Mouse (UK) the AFN report's own "Quantity Available" was twice the MYI / Seller Central figure for about 100 SKUs (raw report checked, Nov 2026); they are shared by the inventory guard in `rule-evaluation.worker.ts` and B Mate (importing the worker would start it).
- **Files:** `export_report` checks there are rows, then the card shows a Download button that fetches the existing `report-export` endpoint with the session token (`EXPORTS` maps to its slugs). Nothing is stored. `mark_alerts_read` runs on its own.
- **New campaigns:** "all products" is ONE campaign (`all_products` adds every active product with a SKU, up to Amazon's 1,000 per ad group, `MAX_PRODUCTS_PER_AD_GROUP`); the card says how many of the products already run in live campaigns (`overlapLine`: allowed, the new campaign runs alongside); a second `create_sp_campaign` in one reply is refused unless the admin asked for one per product. A daily budget above 3x the account's median campaign budget, or a default bid above 3x its 30-day CPC, is refused back into a question (`accountNorms`, `checkAgainstNorms`). Pending change cards are listed in the system prompt each turn so "it" / "the campaigns" resolve to them, and change cards and questions are never shortened in the history.
- **Ad types:** Sponsored Brands keyword bid AND on/off changes carry the keyword's ad group (from the request, else `withSbAdGroups` in the Ads client reads it from `all_targeting_list` / `advertising_keyword_targeting`; Amazon refuses an SB keyword update without it, verified live for bids and on/off). SB keyword state is sent lower case. Sponsored Display bid and on/off changes always wait for Confirm (not checked live).
- **Write tools only propose:** `prepare()` checks the request against the account (real ids, minimum bid, SKUs for products, no more than 5× a bid in one step) and stores a `pending` row in `bmate_actions` with a plain-words summary. The change runs only on `POST /bmate/actions/:id/confirm` (claimed atomically, refused after 1 hour), through the same `advertisingService` methods the app uses, so History records it. Tools cover every manual action in the app: `change_keyword_bids`, `pause_or_enable_keywords`, `change_campaign` (budget, on/off), `change_campaign_settings` (name, bid strategy, end date, portfolio), `change_placement`, `change_ad_group`, `pause_or_enable_product_ads`, `create_sp_campaign` (keywords OR `product_targets`: ASINs / category ids, never both in one ad group; also `negative_match_type` / `negatives_level`, `auto_groups` (bid and on/off per group), `bidding_strategy`, `placements`, `off_amazon_reach`), `add_keywords`, `add_product_targets`, `add_negative_keywords`, `add_negative_product_targets` (ASINs, in one ad group or the whole campaign), `remove_negatives`, `create_portfolio`, `change_portfolio`, `apply_ai_strategy`, `change_ai_strategy`, `switch_automation` (strategy / rule / day-parting on, off, delete), `run_rule_now` (test or live), `autopilot` (pause, resume, `generate_plan`, `approve_plan`, `discard_plan` (staged only), `revert_plan` (applied only; bids already sent stay), checked by `planActionRefusal`), `autopilot_settings` (set up / change, only the fields that change, checked by `autopilotSettingsChange`, refused when the platform switch is off), `undo_change` (History, one step), `refresh_data`, `create_sd_campaign` (Sponsored Display: goal page visits / conversions / reach, shown on related product pages (T00020, similar products) or to past shoppers (T00030, viewed 30 days / bought 1 year); bid must be under half the budget (`sdCampaignCheck`); SKUs from `skusFor`, shared with SP; Sponsored TV needs a video, so it stays on the campaign page), `create_bid_rule` (a Rule Book keyword bid rule for Sponsored Products, built by `bidRuleForm` in exactly the form's saved shape and checked through the engine's `normalizeFormSubRule`; created INACTIVE, always Confirm; search-term and budget rules stay on the Rule Book page), `create_dayparting_schedule` (Sponsored Products campaigns; plain words in, the page's 7x24 grid out via `daypartingPlan`; created OFF, always Confirm), `archive_campaigns` (always Confirm, permanent; `AmazonAdvertisingClient.archiveCampaigns`: SP `/sp/campaigns/delete`, SB `/sb/v4/campaigns/delete`, SD state archived; Sponsored TV refused, the API cannot archive it). **Just-made keywords and targets:** `targetMeta` reads ids the sync has not stored yet from Amazon (`liveTargetsByIds`), so bid and on/off changes work minutes after a create. **ASIN harvest in one card:** `create_sp_campaign` and `add_product_targets` take `negate_in_source` (`negateSourceOf`: an SP campaign, never the destination); `negateAfterTargets` blocks the targeted ASINs there only when every target was accepted, and returns both results as one (That Mouse, 3 Nov 2026: a product targeting campaign was refused and there was no negative product target tool; verified live on account 192). Not covered: Rule Book search-term and campaign/portfolio budget rules (B Mate points to the page). **Small changes run without Confirm** (`Prepared.auto`, kill switch `BMATE_AUTO_SMALL_CHANGES=false`): bids and budgets within 20% of a KNOWN current value (`smallMove`, `AUTO_MAX_SHARE`), pausing/turning on up to 20 keywords, product ads, campaigns or ad groups (`AUTO_MAX_ITEMS`), switching a strategy/rule/day-parting OFF, a rule test run, Autopilot pause, and refresh. Everything new, permanent or broad (create, add, negatives, portfolios, strategy apply/change, settings, placement, delete, live run, undo, switching ON) still waits for Confirm. Both paths share `runAction`; an auto row is stored `{ auto, text, undo_hint }` and the card says how to take it back (`takeBackHint`). Campaign NAMES passed as ids are resolved before any tool runs (`normalizeCampaignArgs` / `matchCampaign`; ambiguous names become a question). After a change is refused, a different kind of change is refused for the rest of that reply (`refusedWrite`), and `apply_ai_strategy` refuses campaigns already in an active strategy (naming it, and Autopilot ownership); the `change_ai_strategy` card lists the campaigns it affects. Results that are a plain service message become the result line (`outcomeLine`).
- **Scope:** only this seller's Amazon account (ads, sales, orders, products, listings, stock; prices, listings, inventory and orders are read-only) and Bid Bison. A message mixing in-scope and out-of-scope parts gets the in-scope parts done and one line per out-of-scope part; a several-part request is reported per part (Done / Not found / Not available / Failed / Out of scope); earlier refusals (and the message each answered, with any tool results) are left out of the history sent to the model (`withoutRefusals`; it copied them), tool results whose call is missing are dropped, and a first reply that refuses an account message without one lookup is redone once with a tool required (`requireTool`: tools offered with a must-call instruction, since Sonnet 5.5 rejects forced `tool_choice`); anything else gets one line (`offTopicReply`) and nothing more. Enforced in code, not just the prompt (the prompt alone let the earlier OpenAI model write HTML on request): a message with an account word (campaign, bid, sales, stock, alert, report, Excel...) skips the check (`obviouslyOnTopic`) unless it asks to write something; otherwise `isOnTopic` runs a small JSON-schema classifier on every admin message before the main loop (skipped when the message answers an open `ask_admin` question; fails open), and `looksLikeCode` replaces any reply containing code (fences, HTML tags, program syntax) with the refusal line.
- **Autopilot in chat:** read tools `autopilot_status` (status sentence, settings, this month, results, latest plans) and `autopilot_plan` (`planView`: each campaign's strategy and why, what was left out). Setup is asked one step at a time (products with `pick_products`, target ACoS, mode, monthly cap); every Autopilot change waits for Confirm except pause. `pick_products` is an ask tool stored as a `bmate_actions` row (`tool = 'pick_products'`, `status = 'question'`); its `source` picks the list: `catalog` (every product, `report/product-list?no_pagination=1`, the manual campaign page's list; used for new campaigns) or `advertised` (`get-advertised-asins`; used for Autopilot). The client shows the shared `ProductMultiSelect` (picture, title, ASIN, SKU, search) and answers "All products" or "Products: <ASINs>".
- **Scenario check:** `pnpm bmate:scenarios <userId> <marketplaceId>` (`backend/scripts/bmate-scenarios.ts`) replays real admin requests through the real chat and model on a TEST account and checks each did the right kind of thing (lookups, card or question type, no refusal, no "50 products"). Every change tool's execute is stubbed, cards are cancelled and chats deleted at the end; it spends Claude tokens. Run it after changing the prompt, the tools or the model.
- **Details buttons:** an answer built on lookups ends with up to two "See the details on the X page" buttons (`pageLinks`, `PAGE_OF_TOOL`: campaigns -> /campaign, keywords -> /keyword-report, search terms, products, ad groups, product ads, portfolios, placements, negatives, alerts, history, AI strategies, Autopilot, dashboard). Worked out from the stored tool calls of that question (so old chats get them), never from the model's text; greetings, confirmations and answers without lookups get none.
- **Live progress:** the page sends messages to `POST /bmate/chat/stream` (server-sent events: `step` lines such as "Looking up keywords" / "Preparing the change" / "Writing the answer" from `toolStep`, then `done` with the conversation or `error`); `chat()` takes an optional `onProgress`. The plain `POST /bmate/chat` stays and is the fallback when the stream cannot open. nginx turns buffering off for the stream route (deploy the config).
- **Opening summary:** an empty chat shows the account at a glance (`GET /bmate/summary`, `buildSummary`, no AI call, cached 5 minutes): this month's ad spend, sales and ACoS against the target, the 30-day sales trend, alerts waiting, Autopilot status, strategies on, data date, and suggested questions picked from that state (plan waiting, alerts, ACoS up, sales down, Autopilot off).
- **Chat list:** each chat has a 3-dots menu with Delete (`DELETE /bmate/conversations/:id`, `deleteConversation`): soft delete (`bmate_conversations.deleted_at`, the turns stay for audit), its waiting cards and questions are cancelled, and a deleted chat can no longer be opened or written to.
- **Waiting cards:** every pending change card and open question is pinned above the chat (`PinnedBar`, "Waiting for you") with Confirm / Cancel; clicking it jumps to the full card. "Where is the card / publish it" while one waits is answered without the model (`asksWhereCard`, `whereCardReply`). A newer `create_sp_campaign` / `autopilot_settings` card from a later message cancels the older pending one (`REPLACEABLE_TOOLS`). While a campaign proposal waits, `change_campaign` / `change_campaign_settings` are refused unless the admin named that existing campaign (`namesExistingCampaign`): "change the name" once renamed a live campaign instead of the proposal. "All products" (`wantsAllProducts`) forces `all_products` on `create_sp_campaign`; a "which products?" `ask_admin` question becomes `pick_products` (`asksForProducts`). There is no 50-product cap (1,000 per ad group).
- **SP v3 dates:** `createCampaign` in the Ads client sends dates as YYYY-MM-DD (`toV3Date`); the service fallback's YYYYMMDD made every create without a start date fail with INVALID_ARGUMENT.
- **Loop guards:** the same lookup asked for twice in one turn is answered with a note instead of running again, and a turn that runs out of steps still ends with a message.
- **Questions with options:** follow-ups go through the `ask_admin` tool (one question, 2 to 4 options built from the account data, optional multi-select; cleaned by `cleanQuestion`). It is stored as a `bmate_actions` row (`tool = 'ask_admin'`, `status = 'question'`) and the loop stops; the client shows it as clickable buttons (`QuestionCard`). The admin's next message, a click or typed text, marks it `answered`. A reply that asks in plain text anyway (`asksInText`) is redone with `ask_admin` forced (`chatWithTools` `forceTool`); the answer before the question is kept (`withoutTrailingQuestion`). The prompt carries a question flow per job (bids, budgets, new campaign, strategy change, keywords/negatives). Up to 10 change cards per reply (`MAX_CARDS_PER_REPLY`), so a multi-part request is proposed in one go; calls past it are stored on `bmate_conversations.pending_parts`, the reply lists them (`leftoverLines`), and "continue" / "carry on" / "do the rest" (`isContinue`) skips the topic check, offers the change tools and hands the model the exact calls (`continueInstruction`). Bid maths is done in code: `change_keyword_bids` takes `change_percent` (`targetBid`), and a saved bid that cannot explain the CPC is shown as unknown (`bidView`). The model never proposes from invented numbers and never uses em dashes.

### 4.7e Account notices (one-off popups for one account)

Main-DB `account_notices` (`user_id`, `kind`, `title`, `body` (blank lines = paragraphs), optional `cta_label` / `cta_path` (an app path), `seen_at`). `accountNoticeService.create` writes one (no em dashes reach the seller); `GET /notices/pending` and `POST /notices/:id/seen` are mounted above the data guards, so a locked account sees its notice too; an impersonated (admin) session never marks one seen. Client `component/account-notice/account-notice-modal.tsx`, rendered by `PageIndex` on the normal and the locked screen. First use (Nov 2026): Ravi (user 645) has four presets on the same 923 campaigns; his strategies stay on, and the notice explains the conflict and suggests turning off the opposing ones or using Autopilot.

### 4.8 Agency Broadcast

`POST /api/v1/agency/broadcast/*` — applies a rule, AI strategy, or day-parting config to all agency clients simultaneously. `agency-broadcast.service.ts` iterates `agency_seller_mapping`, applies config to each client's tenant DB. Returns per-client success/failure summary.

### 4.9 Admin Features (user_type=1 only)

Protected by `adminMiddleware`. Key capabilities:
- Queue health dashboard, failed job inspection, job replay, queue pause/resume/drain
- Manual sync triggers per user/marketplace
- Tenant DB health checks
- System metrics + circuit breaker status
- Worker status monitoring
- Payment collection toggle (no-card launch offer on/off)
- User connection status, agency client listing
- "Switch Account" impersonation (JWT with `imp: true`)
- User CRUD with tenant DB provisioning

### 4.10 Account managers (user_type 5)

Super admin → Account Managers page → invite (name, email). `accountManagerService.invite` creates a `users` row (type 5, `email_verify 0`, `status 0`, random password hash, `migration_status 1`, no `db_name`) and emails `sendAccountManagerInviteEmail` (`logAs: 'Account manager invite'`) with `${APP_URL base}/accept-invite?token=`. Accepting sets the password, `email_verify = 1`, `status = 1`; the invite is claimed atomically (one use). Login refuses a type 5 that is pending, disabled or deleted. Forgot/reset password works as for anyone.
- **Entering an account:** `GET /account-manager/accounts/:id/switch` checks the assignment, then `userManagementService.switchUser(sellerId, managerId, { impRole: 'account_manager' })`: the admin "Login as user" token with `imp = managerId` and `imp_role = 'account_manager'` (admin tokens now carry `imp_role: 'admin'`; a token without it is an admin's). Everything that relaxes for `imp` relaxes for managers too (agency/subscription gates, notices not marked seen, client switch-session exemptions). The client stores it with `core/auth/enterAccount.ts` `storeStaffSwitch` (shared with both admin switch buttons); the header's back button returns to `/my-accounts`.
- **Access ends at once:** `authMiddleware` checks every `account_manager` token with `accountManagerService.canAccess` (manager active and account still assigned; cached 60 s, cleared on change; errors deny) and answers `401 ACCOUNT_ACCESS_REMOVED`, which the client turns into a return to `/my-accounts`. `POST /user-token` keeps `imp`/`imp_role` on refresh, so a manager (or admin) token can never be traded for a plain seller token.
- **Account settings are the owner's:** `blockAccountManagerMiddleware` (`403 NOT_ALLOWED_FOR_ACCOUNT_MANAGER`) on every Amazon credential write (`user-setting.routes.ts`; `GET /user-credentials` stays open for the header account picker), every billing action in `subscription.routes.ts` (reads `status` / `details` / `capabilities` / `usage` stay open), `PUT /user/update-profile` and `PUT /user/change-password`. The client hides `ACCOUNT_SETTINGS_PATHS` (`/setting`, `/profile`, `/subscription-plan`, `/support`, `/callbacksp`, `/callbackads`, `/add-amazon-account`) from the route table, the sidebar Settings item, the footer profile links, the header Settings icon and the phone popup (`isAccountManagerSession()` in `core/auth/adminSession.ts`).
- **B Mate:** allowed (`switchedAdminMiddleware` accepts a confirmed account manager); conversations and actions record the manager's id as the actor.
- Only live seller/organization accounts (agency-managed clients included) can be assigned. Removing a manager soft-deletes the row, deletes the assignments and expires pending invites.

---

## 5. Code Style Rules

- **Flat structure** — use `controllers/`, `services/`, `repositories/`, `routes/` directly. Never create `modules/<name>/` hierarchy.
- **Never touch** `server/` or `scripts/` — legacy only, not part of the active application.
- **Only work in** `backend/`, `client/`, `ts_pipeline/`.
- **MakeApiCall response format:** backend sends `res.json({ data })` → frontend gets `response.data.data`. Never double-wrap with `{ status: true, data: { data } }` in controllers.
- **Routes with specific sub-paths** (like `/country-stats`, `/export`) must be registered BEFORE `/:id` to avoid Express treating them as param values.
- **Tenant DB names** are validated with `assertSafeDbName()` before any raw SQL — never skip this.
- **No em dashes (—) in anything a user can read**: UI text, API messages, emails. Use a comma, colon, full stop or plain hyphen. Code comments and log lines are exempt.
- **No `DROP DATABASE`** exists in the codebase — user deletion is always soft-delete only.
- **Errors (audit, Nov 2026):**
  - A 500 response's message goes through `clientErrorMessage(err, fallback)` (`utils/client-error.util.ts`): messages written for people pass through, SQL / driver / runtime errors are replaced by the fallback and logged.
  - Every `void someAsync()` needs a `.catch`. `server.ts` logs an unhandled rejection and keeps running, but do not rely on it.
  - Queues are wrapped in `trackQueue` and workers in `registerWorker` (`lib/bullmq-lifecycle.ts`), so a Redis error event cannot crash the process and shutdown lets active jobs finish.
  - LWA token exchange is `utils/lwa-refresh.util.ts` only. Amazon Ads requests time out after 120 s.
- **Shared helpers, use instead of writing a local copy:**
  - `utils/time.util.ts` (`nowSec`, `ymd`, `todayYmd`, `addDays`, `shiftYmdUtc`, `dateValueToYmd`)
  - `utils/number.util.ts` (`round2`, `round1`, `chunk`, `finiteOrNull`)
  - `utils/json.util.ts`, `utils/html.util.ts` (`escapeHtml`), `utils/timeout.util.ts`
  - `utils/sql-time.util.ts` (`unixSecondsSql`: seconds from a column holding seconds, ms or YYYYMMDDHHMMSS)
  - `utils/kpi-sql.util.ts` (`ratioSql`, `kpiSql`: every ACoS / ROAS / CPC / CTR / CVR / CPM SQL column; golden SQL in `__tests__/repositories/kpi-sql.golden.test.ts`)
  - Scheduler: `jobSpecsFor(user, marketplaces, 'boot' | 'onboard')` in `scheduler.service.ts` is the ONE definition of every per-tenant job; `start()` and `registerForUser()` both enqueue it (golden: `scheduler.golden.test.ts`)
  - Rule engine: the SP/SB/SD bid executors share `bidRuleSetup` / `decideBid` / `bidPending` / `sendBids` and `BID_SPECS` (golden: `rule-evaluation.bid-executors.golden.test.ts`); change the shared path, not one executor
  - `utils/memory-cache.util.ts` (`TtlCache`: per-process TTL + LRU cache that shares concurrent loads and never stores a failed or incomplete answer; the dashboard's report-derived endpoints use it for 10 minutes, active-campaigns / filters / active-keywords are not cached)
  - `utils/targeting-report.util.ts` (per-ad-type report columns), `utils/report-day-sql.util.ts`
  - `constants/subscription-status.ts`
  - `repositories/tenant-lookup.repository.ts` (`requireTenantDbName`)
  - `userSettingRepository.hasBothApisConnected` / `listAdvertisingProfileIds`
  - Client date picker `component/range-picker`: refuses days before the account's first report day and after the last day whose reports have landed for every running ad type (`through`, never later than yesterday; `getLatestDate` uses it, so presets end there too). `GET advertising/data-range` (`reportDataRangeService`, `REPORT_DAY_RANGE_BY_MARKETPLACE_SQL`, `settledThrough`: an ad type 3+ days behind the others counts as stopped), cached 10 min server side, re-read every 30 min per session token. Found comparing ZZcellular with the console: a range ending on yesterday, not loaded yet, read about one day of spend low.
  - Client: `utils/format.ts`, `utils/profile-id.ts`, `safeJsonParse` / `getUserData()` for any stored JSON. Report pages: `core/report/` (`useReportList`, `useReportPageInit`, `usePagination`, `useLatestRequest`) and `utils/report-query.ts` (`buildReportQuery`, the one place `profile_id` is added).
- **Performance (Nov 2026):** every client route page is `React.lazy` and `client/vite.config.mjs` splits vendors (`manualChunks`); a local `precompress` plugin writes `.gz` beside built files and `client/nginx.conf` serves them with `gzip_static` (dynamic gzip for proxied HTTP/1.0 requests stays as fallback). History cards come from a GROUP BY on the group key (`listGroups`), Product List / Product Ads aggregate the report window first with an optimizer hint on `(marketplace_id, report_date)`; measure with EXPLAIN ANALYZE server time (a dev machine adds ~440 ms per round trip).
- **ts_pipeline:** credential reads use `ACTIVE_CREDENTIAL_SQL` (`status = 1 AND deleted_at IS NULL`, newest first). Only the SB keyword and search-term reports replace legacy NULL-profile rows on save (`replaceNullScope`). Cron runs never overlap: a run over `CRON_MAX_RUN_MINUTES` (60) is logged as possibly hung each tick, and one over `CRON_HUNG_EXIT_MINUTES` (360) exits the process so Docker restarts it.
