# Bid Bison Client

React single-page application for **Bid Bison** — Amazon PPC campaign management, reporting, automation, and account administration. The UI talks to the Bid Bison REST API (`/api/v1/`) and integrates with Amazon Advertising, SP-API, and Stripe for subscriptions.

Built with **Vite**, **React 18**, **TypeScript** (gradual migration from JavaScript), **Ant Design**, **styled-components**, and **Tailwind CSS** (preflight disabled to avoid conflicts with Ant Design).

---

## Table of contents

- [Quick start](#quick-start)
- [Environment variables](#environment-variables)
- [Project structure](#project-structure)
- [Architecture overview](#architecture-overview)
- [Application bootstrap](#application-bootstrap)
- [Routing](#routing)
- [Authentication and session](#authentication-and-session)
- [API and data flow](#api-and-data-flow)
- [Global state](#global-state)
- [Theming and styling](#theming-and-styling)
- [Feature modules](#feature-modules)
- [Shared components](#shared-components)
- [Static assets](#static-assets)
- [Build and deployment](#build-and-deployment)
- [Conventions and migration](#conventions-and-migration)

---

## Quick start

**Prerequisites:** Node.js 20+, [pnpm](https://pnpm.io/) 10+

```bash
cd client
pnpm install
cp .env.example .env   # if present; otherwise create .env (see below)
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173) (Vite default port).

| Script | Description |
|--------|-------------|
| `pnpm dev` / `pnpm start` | Development server with HMR |
| `pnpm build` | Production build → `dist/` |
| `pnpm preview` | Serve `dist/` locally |
| `pnpm test` | Run Vitest |

---

## Environment variables

Vite exposes variables prefixed with `VITE_`:

| Variable | Purpose | Default (if unset) |
|----------|---------|-------------------|
| `VITE_API_URL` | REST API base URL | `https://api.bidbison.com/api/v1/` |
| `VITE_PHOTO_URL` | Base URL for user/media assets | `https://api.bidbison.com` |
| `VITE_APP_ENV` | Environment label (`STAGING`, `PRODUCTION`, etc.) | — |

Used in `src/config/index.tsx`, `src/core/api/endpointConfig.ts`, and `src/App.tsx` (logging behavior).

---

## Project structure

```
client/
├── index.html              # HTML shell; loads Keen theme assets from /assets
├── vite.config.mjs         # Vite + React; TS/TSX treated as JSX under src/
├── tsconfig.json           # TypeScript + path aliases (@app, @core, …)
├── tailwind.config.js      # Tailwind theme (brand + dark app palette)
├── postcss.config.cjs      # Tailwind + Autoprefixer
├── package.json
├── Dockerfile              # Multi-stage: Node build → nginx (see deployment note)
├── nginx.conf              # SPA fallback + static asset caching
├── .htaccess               # Apache SPA fallback (alternative to nginx)
├── public/                 # Static files copied verbatim into dist/
│   └── assets/             # Theme CSS/JS, fonts, images, Excel templates
├── dist/                   # Production build output (generated; do not edit)
└── src/
    ├── main.tsx            # React entry point
    ├── App.tsx             # Root: theme, Ant Design, context, routes
    ├── app-routes.tsx      # Public routes (auth, OAuth callback)
    ├── commonContext.tsx   # Global React context (user/session snapshot)
    ├── app/                # Global styles and design system
    │   ├── styles/tailwind.css
    │   └── theme/          # tokens, antdTheme, GlobalStyle, ThemeContext
    ├── core/               # Infrastructure (preferred for new code)
    │   ├── api/            # httpClient, endpointConfig
    │   ├── auth/           # tokenStorage
    │   ├── storage/        # safeStorage, storageKeys
    │   ├── errors/         # normalizeError
    │   └── logging/        # logger
    ├── apis/               # Legacy API wrapper (MakeApiCall)
    ├── config/             # ENDPOINT, helpers, notifications, shared constants
    ├── router/             # Authenticated route tables
    ├── component/          # Reusable UI (tables, pagination, date picker, …)
    └── modules/
        ├── layout/         # header, sidebar, footer
        └── pages/          # Feature screens (+ lib/ subcomponents per feature)
```

---

## Architecture overview

The client follows a **layered SPA** model:

```
┌─────────────────────────────────────────────────────────────────┐
│  index.html  →  Keen/Bootstrap static CSS/JS  (/public/assets) │
└────────────────────────────┬────────────────────────────────────┘
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│  main.tsx  →  App.tsx                                           │
│    • ThemeProvider (light/dark)                                 │
│    • Ant Design ConfigProvider                                  │
│    • GlobalCommonContextProvider                                │
│    • AppRoutes (React Router)                                   │
└────────────────────────────┬────────────────────────────────────┘
                             ▼
              ┌──────────────┴──────────────┐
              ▼                             ▼
     Public routes                   Authenticated shell
  (app-routes.tsx)              (modules/pages/index.tsx)
  sign-in, sign-up, …           Sidebar + Header + PageRouter
              │                             │
              │                             ▼
              │                    Feature pages (modules/pages/*)
              │                             │
              └─────────────┬───────────────┘
                            ▼
              MakeApiCall (legacy)  /  httpClient (new)
                            ▼
                   Bid Bison API (VITE_API_URL)
```

| Layer | Location | Responsibility |
|-------|----------|----------------|
| **Shell** | `index.html`, `public/assets` | Static theme, fonts, marketing images |
| **Bootstrap** | `main.tsx`, `App.tsx` | Mount React, wire providers |
| **Routing** | `app-routes.tsx`, `router/*` | URL → screen mapping |
| **Layout** | `modules/layout/*` | Chrome: nav, header, footer |
| **Features** | `modules/pages/*` | Business UI and workflows |
| **Shared UI** | `component/*` | Tables, pickers, empty states |
| **Cross-cutting** | `core/*`, `config/*`, `commonContext.tsx` | Auth, HTTP, storage, globals |
| **API** | `apis/*`, `core/api/*` | HTTP to backend |

---

## Application bootstrap

1. **`index.html`** loads Inter font, Keen theme bundles (`plugins.bundle.css`, `style.bundle.css`, `style.css`), and bundle scripts from `/assets`. The React root is `#root`; the module entry is `/src/main.tsx`.

2. **`main.tsx`** imports Tailwind (`app/styles/tailwind.css`) and renders `<App />`.

3. **`App.tsx`** wraps the tree:
   - `ThemeProvider` — light/dark mode
   - `ConfigProvider` — Ant Design theme from `getAntdTheme(mode)`
   - `GlobalCommonContextProvider` — session snapshot in React context
   - `GlobalStyle` — global CSS overrides
   - `AppRoutes` — top-level router

---

## Routing

Routing is **two-tier**: public routes outside the app shell, and authenticated routes inside it.

### Tier 1 — Public routes (`src/app-routes.tsx`)

| Path | Screen |
|------|--------|
| `/sign-in` | Login |
| `/sign-up` | Registration |
| `/account-setup` | Post-login / migration onboarding |
| `/forgot-password` | Request reset |
| `/reset-password` | Set new password |
| `/callback-ads` | Amazon Ads OAuth callback (`ClientInvitation`) |
| `/`, `*` | Authenticated shell (`modules/pages/index.tsx`) |

### Tier 2 — Authenticated shell (`modules/pages/index.tsx`)

On mount, the shell:

1. Checks `localStorage.token` — if missing → `/sign-in`
2. Checks `user_data.migration_status` — if `0` or `2` → `/account-setup`
3. Redirects `/` to `/manage-user` (admin, `user_type === "1"`) or `/dashboard` (everyone else)
4. Enforces **Stripe subscription** — blocks most routes with a modal unless `stripe_status` is `trialing`, `active`, or `canceling` (exceptions: settings, subscription pages, manage-user)

Layout: **Sidebar** + **Header** + **PageRouter** + **Footer**.

### Tier 3 — Feature routes (`src/router/`)

`router/index.tsx` picks the route table by role:

- **`user_type == "1"`** → `manage-user.tsx` (admin: `/manage-user` only)
- **Otherwise** → `user-route.tsx` (full seller feature set)

Example seller routes (see `user-route.tsx` for the full list):

| Path | Feature |
|------|---------|
| `/dashboard` | PPC overview |
| `/campaign` | Campaign management |
| `/portfolio` | Portfolios |
| `/keyword-report`, `/keyword-search-terms-report`, … | Targeting reports |
| `/product-details`, `/recommendation-alerts` | Master table |
| `/setting`, `/subscription-plan`, `/profile` | Account & billing |
| `/automation/rule-book`, `/automation/day-parting` | Automation |
| `/application-logs/*` | Logs (switch-user only in sidebar) |
| `/advertisement-report`, `/placement` | Reports |

Sidebar menu items are defined separately in `modules/layout/sidebar/lib/` and aggregated in `sidebar/lib/index.tsx` (not identical to every route, but aligned by feature area).

---

## Authentication and session

### User types (`tokenStorage.ts`)

| `user_type` | Role |
|-------------|------|
| `1` | Admin |
| `2` | Agency user (may use sub-user tokens) |
| `3` | Seller |
| `4` | Sub-user |

### Token selection

`getAuthToken()` returns:

- **`token`** for admin (`1`), seller (`3`), sub-user (`4`), or agency with `token_type === "main_token"`
- **`sub_user_token`** for agency users acting as a linked sub-account

### Session storage (`core/storage/storageKeys.ts`)

| Key | Content |
|-----|---------|
| `token` | Bearer JWT (main session) |
| `sub_user_token` | Token when impersonating / switching sub-user |
| `token_type` | `"main_token"` or empty (agency flow) |
| `user_data` | JSON user profile (Stripe status, marketplace, migration, …) |
| `user_type` | Role id string |
| `primary_marketplace` | Selected Amazon marketplace |
| `selected_sub_user` | Active sub-account |
| `sub_user_list` | Cached sub-users for agency accounts |

`clearSession()` wipes all keys on **401** or logout.

### Auth flow (login)

```
User submits credentials (auth/index.tsx)
        │
        ▼
MakeApiCall("login", POST)  ──no Bearer──►  API
        │
        ├─ failure ──► DisplayNotification, optional redirect to sign-up
        │
        └─ success ──► SetUserInformation() writes localStorage + updates GlobalContext
                │
                ├─ migration_status 0|2 ──► /account-setup
                ├─ user_type 2 ──► fetch sub-users, then redirect
                └─ else ──► Navigate to /dashboard or /manage-user
```

Subsequent requests attach `Authorization: Bearer <token>` via `MakeApiCall(..., withBearer: true)` or `httpClient` (always attaches token from `getAuthToken()` unless `withBearer: false`).

On **HTTP 401**, both API layers call `clearSession()` and redirect to `/sign-in`.

---

## API and data flow

### Dual HTTP layers (migration in progress)

| Layer | File | Use when |
|-------|------|----------|
| **Legacy** | `apis/make-api-call.ts` | Most existing pages; returns `{ status, data?, message? }` |
| **Modern** | `core/api/httpClient.ts` | New code; typed `ApiResponse<T>`; uses `normalizeError` |

Both read the base URL from `VITE_API_URL` (`config/index.tsx` exports `ENDPOINT`; `core/api/endpointConfig.ts` exports `API_BASE_URL`).

### Typical page data flow

```
Feature page (e.g. campaign-list.tsx)
        │
        ├─ reads GlobalContext (user, marketplace, sub-user)
        ├─ local useState / useEffect for filters, pagination
        │
        ▼
MakeApiCall("campaign/...", "get", params, true)
   or
httpClient.get("campaign/...", params)
        │
        ▼
Axios  +  Authorization: Bearer <token>
        │
        ▼
Bid Bison API  →  JSON response
        │
        ├─ status: true  ──► setState(table rows, charts)
        └─ status: false ──► DisplayNotification / message.error
```

### Response handling patterns

- **Lists:** `config/getArrayPayload()` normalizes varying API shapes (`data`, `records`, `portfolios`, etc.).
- **Errors:** Legacy layer surfaces `response.data.message`; `httpClient` uses `normalizeError()` for consistent `{ status: false, message, httpStatus }`.
- **Files:** `MakeApiCall` supports `isFormData: true` for multipart uploads.
- **Exports:** Features use `xlsx`, `write-excel-file`, Kendo PDF, `jspdf`, `html2canvas` where needed.

### External integrations (via API + UI)

| Integration | UI touchpoints |
|-------------|----------------|
| Amazon Advertising | Campaign creation wizards, OAuth `/callback-ads`, Ads API settings |
| Amazon SP-API | Settings → SP-API / LWA modals |
| Stripe | Subscription plan, checkout success/cancel, profile billing |

---

## Global state

### React Context (`commonContext.tsx`)

`GlobalContext` holds a **read-through snapshot** of key `localStorage` fields:

- `user_data`, `user_type`, `isAdmin`, `primary_marketplace`, `admin_data`, `selected_sub_user`
- `updateCommonGlobalVal()` — merge updates after login or profile changes
- `sub_user_list` + `updateCommonUserListVal()` — agency sub-account list

Most pages use `useContext(GlobalContext)` for user identity and marketplace; they still call the API for domain data.

### Local component state

Feature screens manage their own filters, table pagination, modal visibility, and form state. There is **no Redux/Zustand** — data is fetched per view or refreshed after mutations.

---

## Theming and styling

Three styling systems work together:

1. **Keen/Bootstrap theme** (`public/assets/css/*`) — layout shell, legacy utility classes (`d-flex`, `page`, …)
2. **Ant Design 5** — forms, tables, modals, notifications; theme from `app/theme/antdTheme.tsx`
3. **Tailwind CSS** — utility classes; `preflight: false` in `tailwind.config.js`
4. **styled-components** — per-page `style.tsx` files and `GlobalStyle.tsx`

Dark/light mode is controlled by `app/theme/ThemeContext.tsx` and passed into Ant Design’s `ConfigProvider`.

Design tokens live in `app/theme/tokens.tsx` (colors, spacing aligned with Tailwind `app.*` palette).

---

## Feature modules

Each feature under `src/modules/pages/<feature>/` typically contains:

- **Page entry** — `index.tsx` or `<name>.tsx`
- **`style.tsx`** — styled-components for the page
- **`lib/`** — modals, filters, charts, bulk actions, wizard steps

| Module | Description |
|--------|-------------|
| `auth/` | Login, sign-up, account setup |
| `reset-password/` | Forgot / reset password |
| `client-invitation/` | Amazon Ads OAuth callback handling |
| `admin/manage-user/` | Admin user management |
| `dashboard/` | KPI cards and overview charts |
| `campaign-management/` | Campaign list, filters, bulk edit, portfolio, creation wizards (SP, SB, SD, STV) |
| `portfolio/` | Portfolio views (separate from campaign-management portfolio) |
| `campaign-analytics-details/` | Ad groups, product ads, keywords drill-down |
| `product-analytics/` | Product-level analytics |
| `keyword-management/` | Keywords and keyword targeting / harvesting |
| `targeting-report/` | Keyword, search term, audience, product target reports |
| `master-table/` | Product details, recommendation alerts |
| `advertisement-report/` | Ad performance reporting |
| `placement/` | Placement report |
| `day-parting/` | Day-parting automation |
| `rule-book/` | Rule book automation and action logs |
| `rule-management/` | Budget / rule management UI |
| `setting/` | Profile, Stripe subscription, SP-API, Ads API |
| `user-accounts/` | Linked Amazon / sub-accounts |
| `application-logs/` | Central log and system error log |

`keyword-targeting_backup/` is a **legacy backup** — do not extend for new work.

---

## Shared components

| Component | Path | Purpose |
|-----------|------|---------|
| `esf-table` | `component/esf-table/` | Data table with pagination and shared column helpers |
| `pagination` | `component/pagination/` | Standalone pagination control |
| `range-picker` | `component/range-picker/` | Date range selection for reports/filters |
| `no-data` | `component/no-data/` | Generic empty state |
| `no-data-table` | `component/no-data-table/` | Empty state inside tables |
| `download-pdf` | `component/download-pdf/` | PDF export utilities |

---

## Static assets

Files in `public/` are served at `/` and copied to `dist/` on build:

- **`assets/css/`** — Theme bundles and icon fonts (Font Awesome, Keenicons, Line Awesome, Bootstrap Icons)
- **`assets/js/`** — `plugins.bundle.js`, `scripts.bundle.js`
- **`assets/media/`** — Logos, login backgrounds, empty-state images, marketplace flags (`domainImage/`), sample Excel templates (`sample-template/`)

Reference in code as `/assets/media/...` (absolute from site root).

---

## Build and deployment

```bash
pnpm build    # outputs to client/dist/
```

### Docker

`Dockerfile` builds with Node 20 and serves `dist/` via **nginx** using `nginx.conf`:

- SPA routing: unknown paths → `index.html`
- Long-cache headers for hashed static assets

**Note:** The Dockerfile currently references `yarn`; local development uses **pnpm**. Align the Docker build with `pnpm` when updating CI/CD.

Build args (Dockerfile): `VITE_API_URL`, `VITE_PHOTO_URL`, `VITE_APP_ENV`.

### Apache

`.htaccess` provides the same SPA fallback for Apache hosts.

---

## Conventions and migration

### TypeScript migration

The codebase is migrating from `.js` to `.tsx`. You may see duplicate files (e.g. `foo.js` and `foo.tsx`). **Prefer `.tsx`** for new changes; remove legacy `.js` siblings once verified.

`vite.config.mjs` compiles `.ts`/`.tsx` under `src/` with the TSX loader so imports can omit extensions.

### Path aliases (`tsconfig.json`)

| Alias | Maps to |
|-------|---------|
| `@app/*` | `src/app/*` |
| `@core/*` | `src/core/*` |
| `@shared/*` | `src/shared/*` (reserved) |
| `@features/*` | `src/features/*` (reserved) |

### New code guidelines

1. Use **`httpClient`** from `core/api/httpClient.ts` for API calls.
2. Use **`tokenStorage`** / **`safeStorage`** instead of raw `localStorage` where possible.
3. Use **`logger`** from `core/logging/logger.ts` instead of `console.log` in production paths.
4. Add feature UI under `modules/pages/<feature>/` with subcomponents in `lib/`.
5. Register new authenticated routes in `router/user-route.tsx` (and sidebar config if needed).

### Testing

- **Vitest** — `pnpm test` (`setupTests.tsx`, `App.test.tsx`)
- Testing Library dependencies are in `package.json`

---

## Related documentation

- Backend API: see the server/API repository for endpoint contracts.
- Environment-specific URLs: configure `VITE_API_URL` and `VITE_PHOTO_URL` per deployment stage.
