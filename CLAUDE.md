# Bid Bison — Claude Context Guide

> Read this file at the start of every session. It gives you enough context to work on any part of the codebase without a full scan. Then jump directly to the relevant folder listed below.

---

## Critical Rule — What to Touch

| Zone | Status |
|---|---|
| `backend/` | ✅ Active — Node.js/TypeScript API |
| `client/` | ✅ Active — React/Vite frontend |
| `ts_pipeline/` | ✅ Active — TypeScript report pipeline |
| `scripts/` | 🚫 **NEVER TOUCH** — Legacy PHP/Yii2, kept for reference only |
| `server/` | 🚫 **NEVER TOUCH** — Legacy PHP/Yii2, kept for reference only |

---

## What the App Is

**BidBison** is an Amazon Advertising automation SaaS. Sellers connect their Amazon SP-API and Advertising-API accounts; the app syncs campaigns, evaluates bid-adjustment rules, generates reports, and manages subscriptions via Stripe.

Three user roles exist in production:
- **Super Admin** (`user_type=1`) — internal admin; sees `/manage-user`, `/manage-agencies`
- **Agency** (`user_type=2`, `ROLE_USER`) — manages multiple seller clients
- **Seller/Vendor** (`user_type=3` seller, `user_type=4` organization) — end users running campaigns

---

## Architecture Overview

```
deploy/docker-compose.yml
  ├── client        → React/Vite SPA (served by Nginx on port 80)
  ├── backend       → Node.js/Express API (port 3000 internally)
  ├── nginx         → Reverse proxy exposing backend on port 8080
  ├── db            → MySQL 8.0 (main shared DB + tenant DBs)
  ├── redis         → BullMQ broker for async job queues
  ├── schedulers    → Python supervisord workers (report downloads, AWS Lambda calls)
  └── ts-pipeline   → TypeScript report pipeline (replaces Python Lambdas)
```

**Two-database pattern:**
- **Main DB** (`DB_NAME=bidbison`) — shared tables: `users`, `subscription_plans`, `agency_seller_mapping`. Accessed via Drizzle ORM (`backend/src/config/db.ts`).
- **Tenant DBs** — one MySQL database per user (named by `users.db_name`). Holds Amazon campaign data (campaigns, keywords, targets, orders, reports). Accessed via raw `mysql2` pool per tenant (`backend/src/lib/tenant-db.ts`).

---

## Backend (`backend/`)

### Entry Point
`backend/src/server.ts` — starts Express, registers all BullMQ workers, runs startup backfills.

### Flat Layer Structure
```
backend/src/
  server.ts              ← entry point
  app/app.ts             ← Express setup, middleware, route mounting
  routes/                ← HTTP route definitions (thin — just auth + controller call)
  controllers/           ← Request/response handling, param extraction
  services/              ← Business logic (orchestrates repositories)
  repositories/          ← DB queries (Drizzle for main DB, raw mysql2 for tenant DBs)
  workers/               ← BullMQ job consumers (one file per job type)
  queues/                ← BullMQ queue definitions + Redis connection
  middleware/            ← auth, admin-only, agency-status, rate-limit, error
  lib/                   ← Shared clients (Stripe, Amazon Ads, tenant-db pool, queue helpers)
  constants/             ← user-types.ts, etc.
  db/schema.ts           ← Drizzle schema for the main shared DB
  config/db.ts           ← Main DB connection pool + Drizzle instance
  types/                 ← Shared TypeScript types
  utils/                 ← logger, etc.
  scripts/               ← One-time migration scripts (run manually, not on startup)
```

> **Naming rule:** Use flat `controllers/`, `services/`, `repositories/` — NOT `modules/<name>/` hierarchy.

### Key Files by Domain

| Domain | Route | Controller | Service | Repository |
|---|---|---|---|---|
| User management (admin) | `admin.routes.ts`, `user.routes.ts` | `admin.controller.ts`, `user.controller.ts` | `user-management.service.ts` | `user-management.repository.ts` |
| Auth / JWT | `auth.routes.ts` | `auth.controller.ts` | `auth.service.ts` | `user.repository.ts` |
| Stripe / subscriptions | `subscription.routes.ts` | `subscription.controller.ts` | `subscription.service.ts` | `subscription.repository.ts` |
| Amazon Advertising sync | `advertising.routes.ts` | `advertising.controller.ts` | `advertising.service.ts` | `advertising.repository.ts` |
| Rule engine | `rule.routes.ts` | — | — | — (worker-driven) |
| AI strategies | `ai.routes.ts` | `ai.controller.ts` | `ai-optimization.service.ts` | — |
| Reports | `report.routes.ts`, `report-export.routes.ts` | — | — | — |
| Admin queue/health | `admin.routes.ts` | `admin.controller.ts` | `admin.service.ts` | — |

### Auth Pattern
All protected routes use:
```ts
const auth = [authMiddleware, adminMiddleware] as const; // admin-only
// or just:
authMiddleware  // any authenticated user
```
`authMiddleware` decodes JWT and populates `req.user`. `adminMiddleware` checks `user_type === 1`.

### Stripe Status Values (important — source of past bugs)
`users.stripe_status` in the main DB holds one of:
| DB value | Meaning | Display label |
|---|---|---|
| `active` | Paid subscription | Paid (green ●) |
| `trialing` | Free trial | Trial (amber ●) |
| `canceling` | Active but set to cancel at period end | Cancel (red ○) |
| `canceled` | Subscription ended via sync script / API | Cancel (red ○) |
| `inactive` | Subscription deleted via Stripe webhook | Cancel (red ○) |
| `past_due` | Payment failed | Past Due (red ○) |

**Why `inactive` exists:** `handleSubscriptionDeleted` (webhook for `customer.subscription.deleted`) deliberately writes `'inactive'` — NOT `'canceled'`. The `canceled` value comes from the sync script and manual API cancels. Both show the same "Cancel" badge in the UI; `getStatusCounts()` buckets `inactive` together with `canceled`.

`mapUserStripeStatus()` in `subscription.service.ts` maps raw Stripe statuses → DB values for webhook upserts.

### BullMQ Workers
Each worker file registers a BullMQ processor. Workers are imported in `server.ts` so they start with the server. Key queues:
- `report-sync`, `campaign-sync`, `targeting-sync`, `order-sync` — Amazon data sync
- `rule-evaluation` — bid-rule engine
- `keyword-harvesting` — keyword discovery
- `email-sequence`, `first-analysis-email` — user email flows
- `user-db-migration` — tenant DB schema migrations
- `bid-sync`, `campaign-execution`, `dayparting-execution` — execution workers

### DB Schema (main DB — `backend/src/db/schema.ts`)
Key tables:
- `users` — all user accounts (user_type, stripe_status, stripe_id, stripe_renewal_date, db_name)
- `subscription_plans` — Stripe plan definitions
- `agency_seller_mapping` — links agency users to their seller clients (agency_id, seller_id)

To add a column: write `ALTER TABLE` SQL directly (do NOT use `db:push` — it will drop data on production). Then update `schema.ts` and rebuild.

---

## Frontend (`client/`)

### Entry Point & Build
Vite + React 18 + TypeScript. `client/src/app/` has global styles and theme. Production build runs inside Docker with Nginx.

### Routing by User Type
`client/src/router/index.tsx` reads `localStorage.getItem("user_type")` at runtime:
- `"1"` → `manage-user.tsx` routes (admin panel: `/manage-user`, `/manage-agencies`)
- `"2"` → `agency-route.tsx` routes
- `"3"/"4"` → `user-route.tsx` routes (full app: dashboard, campaigns, rules, reports…)

### Folder Structure
```
client/src/
  router/             ← Route arrays per user type
  modules/
    layout/           ← Sidebar, header, footer components
    pages/
      admin/
        manage-user/  ← Admin user management (manage-user.tsx + style.tsx + lib/)
        manage-agencies/
      dashboard/
      campaign-management/
      ai-strategies/
      rule-book/
      rule-management/
      setting/        ← Subscription, profile settings
      keyword-management/
      placement/
      targeting-report/
      day-parting/
      portfolio/
      product-analytics/
      advertisement-report/
      onboarding/
      auth/           ← sign-in, sign-up, reset-password
      book-a-call/    ← Red-styled standalone page (separate from settings)
      ...
  component/          ← Shared UI components (esf-table, pagination, no-data, etc.)
  core/
    api/
      httpClient.ts   ← Axios instance, Bearer token injection, 401 auto-logout
      endpointConfig.ts  ← VITE_API_URL base URL
    auth/             ← Token storage (localStorage)
    errors/
    notification/
  config/             ← MakeApiCall helper, getTableLoading (table skeleton)
  utils/              ← ConvertParams (object → query string), date helpers
  apis/               ← Per-domain API call wrappers
```

### API Call Pattern
```ts
// All API calls go through MakeApiCall — never use fetch/axios directly in pages
const response = await MakeApiCall(
  `user${ConvertParams(filters)}`,  // path relative to API_BASE_URL
  "get",
  null,   // body (null for GET)
  true    // include auth token
);
if (response?.status) { /* use response.data */ }
```

### Admin Manage User Page (`client/src/modules/pages/admin/manage-user/`)
The most-worked page. Key concepts:
- `Filters` interface drives all API params (`page`, `per-page`, `search`, `sort_by`, `sort_order`, `plan_status`, `user_type`)
- `all_filters` state = single source of truth, synced to URL params
- `memberStats` = `{ total, active, trialing, canceling, canceled, agencies }` — from `getStatusCounts()` backend
- `connectionStatus` = `Record<userId, { sp_connected, ads_connected, amz_seller_type, card_connected }>` — fetched from `/admin/users/connection-status`
- `PLAN_STATUS_MAP` maps `stripe_status` → `{ label, dot, bg, color }` badge style
- Chips: Total / Agency / Paid / Trial / Cancel — click to filter; Agency chip sends `user_type=2`, plan chips send `plan_status=<value>`
- Agency rows expand via `toggleAgencyExpand` → lazy-fetches `/admin/agency-clients/:agencyId`
- `React.Fragment` wrapping on map iterations so sub-rows can render as siblings

---

## TypeScript Pipeline (`ts_pipeline/`)

Standalone Node.js service that replaces Python Lambda report downloads over time.

```
ts_pipeline/src/
  crons/
    reportDownloader.ts  ← Downloads Advertising reports from Amazon
    reportRequester.ts   ← Requests new reports from Amazon API
    imageSyncer.ts       ← Syncs product images
  api/
    advApi.ts    ← Amazon Advertising API client
    spApi.ts     ← Amazon SP-API client
    lwaAuth.ts   ← Login with Amazon OAuth token refresh
  savers/
    advSaver.ts      ← Saves advertising data to tenant DBs
    spApiSaver.ts    ← Saves SP-API data to tenant DBs
  db/              ← DB connection for tenant writes
  utils/
  scripts/         ← One-time migration/backfill scripts
```

---

## Deploy / Infra

**`deploy/docker-compose.yml`** — production stack. All services in one Compose file.

To deploy a backend change:
1. Build locally: `cd backend && pnpm run build` — verify `BUILD OK`
2. Docker rebuilds automatically on deploy via `build: context: ./backend`

To deploy a frontend change:
- `VITE_API_URL` and other env vars are passed as Docker build args

**Environment variables** (backend `.env`):
- `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` — main MySQL
- `JWT_SECRET` — auth token signing
- `REDIS_HOST`, `REDIS_PASSWORD` — BullMQ broker
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` — Stripe integration
- `STRIPE_COLLECT_CARD` — feature flag: require card at checkout

---

## User Type Reference

```ts
// backend/src/constants/user-types.ts
USER_TYPE = {
  ROLE_SUPER_ADMIN: 1,  // admin — sees manage-user, manage-agencies
  ROLE_USER: 2,         // agency — manages seller clients
  ROLE_SELLER: 3,       // seller — SP-API user
  ROLE_ORGANIZATION: 4, // vendor — organization/vendor user
}
isAgencyUserType(userType) → userType === 2
isSellerOrOrganization(userType) → userType === 3 || 4
```

---

## Common Patterns

### Adding a new admin API endpoint
1. Add route in `backend/src/routes/admin.routes.ts`
2. Add method in `backend/src/controllers/admin.controller.ts`
3. Add business logic in service (or inline if simple)
4. Run `pnpm run build` in `backend/` to verify

### Adding a new filter to the user list
- **Backend:** Add param to `user.controller.ts` → `listUsers` opts in `user-management.service.ts` → `findAll` opts in `user-management.repository.ts`
- **Frontend:** Add field to `Filters` interface + `all_filters` init + URL sync in `manage-user.tsx`

### Changing Stripe status mapping
- Webhook path: `handleSubscriptionDeleted` / `handleSubscriptionUpsert` in `subscription.service.ts`
- `mapUserStripeStatus()` maps Stripe subscription status → DB value
- `getStatusCounts()` in `user-management.repository.ts` buckets DB values for chip counts
- Display: `PLAN_STATUS_MAP` in `manage-user.tsx`
- All four places must be consistent

### Schema changes (production-safe)
```sql
-- Check first
SELECT COLUMN_NAME FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA='bidbison' AND TABLE_NAME='users' AND COLUMN_NAME='new_col';
-- Then add
ALTER TABLE users ADD COLUMN new_col BIGINT NULL;
```
Never run `drizzle-kit push` in production — it may drop columns.

---

## Key Bugs Fixed (for context)

- **All users showing "Paid":** `mapUserStripeStatus` was collapsing `trialing` → `active`. Fixed to preserve `trialing` separately.
- **Cancel chip showing 0:** `getStatusCounts` wasn't counting `inactive` status (written by the subscription-deleted webhook). Fixed: `canceled || inactive` both bucket into `canceled` counter.
- **Renewal date missing:** New `stripe_renewal_date` BIGINT column; populated by sync script and `updateUserStripeStatus()`.
- **Card Connected from DB:** Was using `stripe_id` presence. Fixed to call Stripe API for `invoice_settings.default_payment_method || default_source`.
- **React sub-rows JSX error:** Map can't return siblings. Fixed with `React.Fragment key={...}` wrapper.
