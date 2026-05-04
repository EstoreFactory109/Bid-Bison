# Bid Bison / ESF-PPC — PHP Server Documentation

This document describes the **Yii 2** application in the `server/` directory: a **JSON API** backend for Amazon advertising and seller analytics, with **per-tenant MySQL databases**, **JWT authentication**, **Stripe** subscriptions, and **console** automation.

---

## 1. Project Overview

- **Stack**: PHP ≥ 7.4, **Yii 2** (`yiisoft/yii2`), Composer-managed dependencies (`composer.json`). Template base: *yii2-app-basic*.
- **Primary interface**: HTTP API under **`/api/v1/...`**, routed via `config/api-rules.php`. The web app sets the default response format to **JSON** (`config/web.php` → `response.format`).
- **Domain**: Amazon **Selling Partner API** (`jlevers/selling-partner-api`, `SpApiHelper`) and **Amazon Advertising API** (custom helpers under `modules/advertising/components/`). Campaigns, portfolios, rules, day parting, dashboards, keyword/placement targeting, reports, and exports.
- **Multi-tenancy**: Each user record can have a dedicated schema name (`users.db_name`). Tenant-bound `ActiveRecord` classes use the **`DbConnection` trait** (`models/DbConnection.php`) so `getDb()` resolves to `DbHelper::getDynamicDbConnection($dbName)`. Controllers often call `Model::setDb($loggedUser['db_name'])` before queries.
- **Auth**: **Bearer JWT** (`sizeg/yii2-jwt`, `JwtService`, global `JwtHttpBearerAuth` in `config/web.php`). `User::findIdentityByAccessToken()` loads the user from the `uid` claim.
- **Billing**: **Stripe** (`stripe/stripe-php`, `StripeService`, `DevStripeService`, `SubscriptionController`, `DevSubscriptionController`). Optional **Cashier-style** billing traits under `components/cashier/`.
- **Automation**: **Yii console** (`yii`, `config/console.php`) plus **`omnilight/yii2-scheduling`** — cron definitions in `console/config/schedule.php` (user migrations, report pipelines, advertising logs, campaign exports, day parting, etc.).
- **Legacy / secondary UI**: Classic Yii **views** for `SiteController` (`views/site/*`, `views/layouts/main.php`). `SubscriptionManagementController` is a **session-based web** controller for subscription UI (expects views under `views/subscription-management/` when used).

---

## 2. Folder Structure Breakdown

`vendor/` and `runtime/` are generated or third-party; they are omitted from the tree below but exist in a full install.

```
server/
├── assets/                 # (empty or build assets; not central to API)
├── commands/               # Global Yii console controllers
├── components/             # Shared services, helpers, Stripe/JWT, cashier
├── config/                 # web, console, db, API routes, constants, params
├── console/
│   └── config/
│       └── schedule.php    # Scheduled console jobs (cron)
├── controllers/            # App-level HTTP API + a few web controllers
├── docs/                   # (placeholder / empty in repo snapshot)
├── local-config/           # local.php (gitignored); local.php-dist template
├── mail/                   # Email layouts and subscription welcome template
├── migrations/             # DB migrations (mostly per-tenant / user DB schema)
├── models/                 # Global ActiveRecord, forms, subscription models
├── modules/
│   ├── advertising/        # Largest module: API + models + Amazon Ads + console
│   ├── productAnalytics/   # Product list / ads analytics API
│   ├── report/             # Product/order report API + report console commands
│   └── targeting/          # Keyword / search term targeting API + sync CLI
├── scripts/                # (empty in repo snapshot)
├── tests/                  # Codeception / PHPUnit tests
├── vagrant/                # VM / nginx provisioning for local dev
├── views/                  # PHP views (site + layouts)
├── web/                    # Web root: index.php, .htaccess, static assets
├── widgets/                # Yii widgets (e.g. Alert)
├── composer.json
├── requirements.php        # Yii environment checker
├── test-webhooks.php       # Standalone Stripe webhook test script
├── yii / yii.bat           # Console entry points
└── server_explain.md       # This file
```

| Folder | Purpose |
|--------|---------|
| **web/** | Public entry (`index.php`), CORS preflight handling, front-controller bootstrap into Yii `web\Application`. |
| **config/** | All application wiring: DB, modules, URL rules, JWT, mailer, `beforeAction` hooks. |
| **controllers/** | REST-style controllers for `api/v1` routes; also `SiteController`, `SubscriptionManagementController`. |
| **modules/** | Feature modules (`advertising`, `report`, `targeting`, `productAnalytics`) with their own controllers/models/commands. |
| **models/** | Shared persistence and forms; central `User` and subscription-related models. |
| **components/** | Cross-cutting helpers (DB, JWT, mail, SP-API, export, subscription access). |
| **commands/** | Top-level console tasks (DB migration runner, scheduler hooks, product sync). |
| **migrations/** | Versioned schema changes, especially under `user_migrations/` for tenant-style tables. |
| **mail/** | Symfony mailer view templates for transactional email. |
| **tests/** | Automated tests (unit / functional / acceptance). |
| **local-config/** | Secrets and env-specific defines (`DB_*`, `JWT_*`, etc.); required at bootstrap. |
| **console/config/** | Scheduled jobs registering `yii` commands per user/report pipelines. |
| **vagrant/** | Optional infrastructure-as-docs for nginx + provisioning. |
| **views/** | Traditional server-rendered pages; API does not depend on these for JSON responses. |

---

## 3. File-by-File Explanation

Conventions used below:

- **Depends on**: main includes, services, or config files this file requires or instantiates.
- **Used by**: callers or configuration that reference this file.

### 3.1 Entry points and bootstrap

| File | What it does | Key symbols | Depends on | Used by |
|------|----------------|-------------|------------|---------|
| **web/index.php** | Sets env (`YII_DEBUG` / `YII_ENV`), **CORS** headers and OPTIONS short-circuit, loads Composer + Yii, runs `web\Application` with `config/web.php`. | — | `local-config/local.php` (via `constant.php` chain), `vendor/autoload.php`, `config/web.php` | Web server docroot |
| **yii** / **yii.bat** | Console entry: defines constants, loads `vendor/autoload.php`, `Yii.php`, `config/console.php`, runs `console\Application`. | — | `config/console.php` | Cron, developers |
| **requirements.php** | Yii template script to check PHP extensions and writable dirs. | — | — | Manual install checks |
| **test-webhooks.php** | Standalone script to exercise Stripe webhook payloads against an endpoint. | — | cURL, user-edited URL | Manual testing |

### 3.2 Configuration (`config/`)

| File | What it does | Key symbols | Depends on | Used by |
|------|----------------|-------------|------------|---------|
| **constant.php** | Requires `local-config/local.php` (must exist); defines app-wide **constants** (event statuses, HTTP codes, campaign/rule enums, pagination, schedule windows). | Many `define()` | `local-config/local.php` | Most of the app via `web.php` / `console.php` |
| **web.php** | Web `Application` config: **JSON default response**, `db`, **JWT** + `jwtService`, `urlManager` rules from `api-rules.php`, **modules**, mailer (SMTP from `EMAIL_*` constants), global **`on beforeAction`**: builds `params['loggedUserData']` (JWT user + dynamic DB connection for non–super-admin), disables CSRF, attaches **Cors** + **JwtHttpBearerAuth** with a large `optional` action list. | Closure on `beforeAction` | `constant.php`, `params.php`, `db.php`, `modules.php`, `api-rules.php` | `web/index.php` |
| **console.php** | Console `Application`: `controllerNamespace` = `app\commands`, `db`, `modules`, timezone `America/Los_Angeles`. | — | Same partial stack as web (no JWT stack) | `yii` |
| **api-rules.php** | **Pretty URL map**: each line binds `METHOD path` → `controller-id/action-id` (e.g. `api/v1/login` → `auth/login`). Covers auth, users, logs, credentials, **advertising** (campaigns, portfolio, rules, dashboard, day parting, reports, exports), **product analytics**, **targeting**, **subscription** (prod + `dev-subscription` mirror). | Route array | — | `web.php` `urlManager.rules` |
| **modules.php** | Registers four modules: `report`, `advertising`, `productAnalytics`, `targeting`. | — | — | `web.php`, `console.php` |
| **db.php** | Default **`yii\db\Connection`** to MySQL (`DB_HOST`, `DB_PORT`, `DB_NAME`, credentials). | — | `local-config` DB constants | `web.php`, `console.php`, `test.php`, `migrate-console.php` |
| **params.php** | Merges default + auth + user strings + **Stripe**-related arrays (live/test URLs and keys — **rotate keys if exposed**; prefer env injection). Sets `loggedUserData` placeholder. | `$defaultParams`, `$stripeParams`, … | — | Whole app via `Yii::$app->params` |
| **stripe.php** | Alternate/template Stripe config with placeholder keys (not necessarily wired as primary). | — | — | Optional / reference |
| **test.php** / **test_db.php** | Test harness config (file mail transport, test DB). | — | — | Codeception / PHPUnit |
| **migrate-console.php** | Slim console app config for migration tooling. | — | `db.php`, `params.php` | Specialized migration runs |
| **__autocomplete.php** | IDE helper stubs for Yii properties. | — | — | Editor only |

### 3.3 Local configuration

| File | What it does | Key symbols | Depends on | Used by |
|------|----------------|-------------|------------|---------|
| **local-config/local.php** (not in repo) | Defines `DB_*`, `JWT_*`, `EMAIL_*`, `APP_ENV_VALUE`, etc. **Required** at runtime. | Defines | — | `config/constant.php`, `web/index.php` |
| **local-config/local.php-dist** | Example **template** for local defines (DB, MWS legacy fields, FTP placeholders). | — | — | Developers copying to `local.php` |

### 3.4 Global controllers (`controllers/`)

All API controllers below extend **`yii\rest\Controller`** unless noted. They are targeted by **`config/api-rules.php`**. They depend on **`Yii::$app->params['loggedUserData']`**, **`ApiResponse`**, models, and **`components/*`** helpers.

| File | What it does | Key `action*` methods | Depends on | Used by |
|------|----------------|----------------------|------------|---------|
| **AuthController.php** | Login, JWT refresh-style token, sign-up, verification, forgot/reset password, countries, shared filter data. | `actionLogin`, `actionUserToken`, `actionSignUp`, `actionCheckVerificationCode`, `actionForgotPassword`, `actionResetPassword`, `actionGetCountry`, `actionCheckMigrationStatus`, `actionFilterData` | `LoginForm`, `User`, `MailHelper`, `ApiResponse`, `jwtService` | Routes `api/v1/login`, `api/v1/user-token`, … |
| **UserController.php** | CRUD-ish user management, email check, marketplace default, sub-users, agency seller switching, invitation mail. | `actionIndex`, `actionStore`, `actionUpdate`, `actionDelete`, `actionSwitchUser`, `actionCheckEmail`, `actionDefaultMarketplace`, `actionGetAllSubUser`, `actionSwitchSubUser`, `actionClientInvitationMail`, `actionGetAllSeller` | `User`, `UserSearch`, `AgencySellerMapping`, helpers | `api/v1/user/*` |
| **UserSettingController.php** | SP-API / Amazon Advertising **credentials**, refresh tokens, AD profile save. | `actionUserCredentials`, `actionGenerateRefreshToken`, `actionUpdateSpCredential`, `actionGenerateAdRefreshToken`, `actionSaveAdProfile` | `UserCredentials`, `DbHelper`, `setDb` on tenant models | `api/v1/user-credential/*` |
| **MarketplaceController.php** | Marketplaces tied to credentials / region. | `actionGetMarketplaceByCredential`, `actionGetMarketplaceByRegion` | Marketplace helpers / models | `api/v1/marketplaces/*` |
| **SystemLogController.php** | Central and per-user system logs, scheduler listing, event names. | `actionCentralLogSystem`, `actionUserSystemLog`, `actionDataScheduler`, `actionEventNameList` | Log models, `DbHelper` / `setDb` | `api/v1/user/central-log-system`, … |
| **RecommendationAlertsController.php** | Recommendation alerts list, products, unread counts. | `actionIndex`, `actionProductList`, `actionUnreadNotification`, `actionUpdateUnreadNotification` | Alert models + `setDb` | `api/v1/recommendation-alerts/*` |
| **SubscriptionController.php** | Production Stripe: plans, checkout, webhooks, cancel/reactivate, billing portal, invoices, plan changes, add/check plan. | Many `action*` (see grep in repo) | `StripeService`, subscription models, `User` | `api/v1/subscription/*` (non-dev) |
| **DevSubscriptionController.php** | Parallel **test-mode** Stripe flows and diagnostic endpoints. | `actionDev*` set | `DevStripeService`, same domain models | `api/v1/subscription/dev/*` |
| **SiteController.php** | Classic **`yii\web\Controller`**: home, login page, contact, static pages, logout. | `actionIndex`, `actionLogin`, … | `LoginForm`, `ContactForm`, views | Browser routes outside `/api/v1` |
| **SubscriptionManagementController.php** | **`yii\web\Controller`**: HTML subscription management (AccessControl, **SubscriptionAccessMiddleware**). | `actionIndex`, `actionPlans`, `actionUpgrade`, … | `SubscriptionAccessControl`, views | Browser `/subscription-management/*` (views may be added per deployment) |

### 3.5 Global console commands (`commands/`)

| File | What it does | Key `action*` | Depends on | Used by |
|------|----------------|---------------|------------|---------|
| **DbController.php** | Per-user migration runner, raw query helper, credential/scheduler batch updates. | `actionRunUserMigration`, `actionRunQuery`, `actionUpdateCredentials`, `actionUpdateScheduler` | `DbHelper`, `User`, migrations | `schedule.php`, ops |
| **UserMigrationController.php** | Runs pending user migrations (used every minute in schedule). | `actionRun` | DB, migration logic | `schedule.php` |
| **SchedulerController.php** | Inserts SP / AD schedules for a user+marketplace. | `actionInsertSpSchedule`, `actionInsertAdSchedule` | Models / helpers | Manual / external triggers |
| **ProductReportController.php** | Syncs product images, stock, price for reporting. | `actionSyncImages`, `actionSyncProductStock`, `actionSyncProductPrice` | SP-API / product models | `schedule.php` |
| **HelloController.php** | Sample / diagnostics. | `actionIndex`, `actionCheckSpCred` | — | Developers |

### 3.6 Module class files (`modules/*/ *Module.php`)

| File | What it does | Key detail | Depends on | Used by |
|------|----------------|------------|------------|---------|
| **AdvertisingModule.php** | Sets `controllerNamespace` to `...controllers` (web) or `...commands` (console). | `init()` | Yii `Module` | `config/modules.php` |
| **ReportModule.php** | Same pattern for report web + console. | `init()` | Yii `Module` | `config/modules.php` |
| **TargetingModule.php** | Same pattern for targeting. | `init()` | Yii `Module` | `config/modules.php` |
| **ProductAnalyticsModule.php** | Web namespace `...controllers`; console namespace points to `commands` though **no `commands/` subtree** is present (reserved for future CLI). | `init()` | Yii `Module` | `config/modules.php` |

### 3.7 Module HTTP controllers

#### `modules/advertising/controllers/`

| File | Role | Representative actions |
|------|------|------------------------|
| **CampaignsController.php** | Campaign CRUD, suggestions, bulk updates, ASIN/file checks, filters, Amazon Ads calls. | `actionGetCreatedCampaigns`, `actionCreateCampaign`, `actionUpdateCampaign`, `actionGetBidSuggestions`, … |
| **PortfolioController.php** | Portfolios CRUD and portfolio campaigns. | `actionGetAllPortfolios`, `actionCreatePortfolio`, `actionUpdatePortfolio`, `actionPortfolioCampaigns` |
| **RuleManagementController.php** | Automation rules CRUD, logs, recommended events, status toggles. | `actionCreateRule`, `actionRuleList`, `actionAppliedRuleLogs`, … |
| **DashboardController.php** | Dashboard cards, trends, top terms, performance. | `actionDashboardCardData`, `actionDailyPerformanceTrend`, … |
| **CampaignsAnalyticsController.php** | Aggregated campaign tables + export. | `actionAllCampaignsData`, `actionCampaignReportExport`, … |
| **AdvertisingController.php** | Report type enum + **many Excel export** endpoints (SP/SB/SD/ST). | `actionGetType`, `actionSpCampaignsReportExport`, … |
| **KeywordTargetingController.php** | Search terms, positive/negative keyword creation via API. | `actionGetSearchTermList`, `actionCreateKeywords`, … |
| **KeywordController.php** | Keyword listing. | `actionIndex` |
| **PlacementController.php** | Placement listing for campaigns. | `actionGetPlacementList` |
| **AdGroupController.php** | Ad group listing and updates. | `actionGetAdGroupList`, `actionUpdateAdGroup` |
| **DayPartingController.php** | Day-parting configs, status, keyword lists, action logs. | `actionCreateConfiguration`, `actionUpdateConfiguration`, … |
| **DefaultController.php** | Module default route. | `actionIndex` |

**Depends on**: `AmazonAdvertisingHelper`, `SpApiHelper`, `LogHelper`, `DbHelper`, module **models** (often with **`DbConnection`**), `ApiResponse`, `Yii::$app->params['loggedUserData']`.  
**Used by**: `config/api-rules.php` routes prefixed with `advertising/`.

#### `modules/report/controllers/`

| File | Role | Actions |
|------|------|---------|
| **ReportController.php** | Product list for reporting UI + product report export. | `actionProductList`, `actionProductReportExport` |

**Depends on**: `ProductReportData`, `ProductReportDataSearch`, `setDb` with user `db_name`.  
**Used by**: `api/v1/report/*` routes.

#### `modules/targeting/controllers/`

| File | Role | Actions |
|------|------|---------|
| **TargetingController.php** | Keyword and search-term data, bid updates, product search terms. | `actionGetKeywordList`, `actionGetSearchTerm`, `actionUpdateKeywordBid`, `actionProductSearchTerm` |

**Depends on**: `AllTargetingList`, `AllSearchTermList`, JWT user data.  
**Used by**: `api/v1/targeting/*`.

#### `modules/productAnalytics/controllers/`

| File | Role | Actions |
|------|------|---------|
| **ProductDetailController.php** | Product analytics listing and product ads view. | `actionGetProduct`, `actionProductAds` |

**Depends on**: `ProductDetailFilter`, report + advertising models with `setDb`.  
**Used by**: `api/v1/product-analytics/*`.

### 3.8 Module console commands

| Path | Role | Key actions |
|------|------|-------------|
| **modules/advertising/commands/CampaignController.php** | Background campaign create/update, export request/download, brand campaigns, targeting sync. | `actionCreateCampaign`, `actionUpdateCampaign`, `actionRequestAllCampaignListExport`, … |
| **modules/advertising/commands/CampaignRulesController.php** | Rule schedule logs and **rule execution** batch jobs. | `actionCreateRuleScheduleLog`, `actionExecuteCampaignRule`, `actionCreateRuleLogs` |
| **modules/advertising/commands/DayPartingController.php** | Inserts day-parting processing logs. | `actionInsertLogs` |
| **modules/advertising/commands/KeywordTargetingController.php** | CLI keyword / negative keyword maintenance. | `actionCreateKeyword`, `actionCreateNegativeKeyword` |
| **modules/advertising/commands/LogController.php** | Advertising report log pipeline (create, process, hourly, timezone sync, reprocess). | `actionInsertLog`, `actionProcessLog`, `actionInsertLogHourly`, … |
| **modules/report/commands/LogController.php** | SP-API / financial report log pipeline, pending counts, schedule status. | `actionCreateReportLog`, `actionProcessLog`, `actionUpdatePendingCount`, … |
| **modules/targeting/commands/TargetingController.php** | Sync keyword and search term data for users. | `actionSyncKeywordData`, `actionSyncSearchTermData` |

**Used by**: `console/config/schedule.php`, manual `yii module/controller/action` invocations.

### 3.9 Amazon Advertising integration (`modules/advertising/components/`)

| Area | Files (summary) | Role |
|------|-----------------|------|
| **amazonAdvertising/** | `Client.php`, `CurlRequest.php`, `Regions.php`, `Versions.php` | Low-level HTTP + region/version metadata for Ads API. |
| **amazonAdvertisingApi/** | `AmazonAdvertisingService.php`, `AmazonAdvertisingHelper.php`, `Import*Report.php`, `StoreBrandsVideoAdvertising.php`, `SponsoredTelevision.php` | Higher-level API orchestration and report imports. |
| **Root components** | `CampaignHelper.php`, `CampaignRuleHelper.php` | Shared domain logic for campaigns and rules. |

**Depends on**: User credentials, marketplace context, tenant DB via models.  
**Used by**: Advertising controllers and console commands.

### 3.10 Shared components (`components/`)

| File | What it does | Used heavily by |
|------|----------------|-----------------|
| **JwtService.php** | Build/parse JWT; `getUserData()` → `User::findIdentityByAccessToken`. | `web.php`, `AuthController` |
| **JwtValidationData.php** | Validates `iss`, `aud`, `jti` against `JWT_*` constants. | `jwt` component config |
| **DbHelper.php** | Dynamic DB connections, legacy `userDbConnection`, `checkDbExists`, `tableExists`, `getDbName`. | `web.php` `beforeAction`, models using `DbConnection` trait |
| **response/ApiResponse.php** | Standard JSON payload shape (`code`, `status`, `message`, `data`, `error`). | Nearly all API controllers |
| **SpApiHelper.php** | Selling Partner API wrapper calls. | Campaigns, credentials, reports |
| **StripeService.php** / **DevStripeService.php** | Stripe API for prod vs dev flows. | `SubscriptionController`, `DevSubscriptionController` |
| **SubscriptionAccessControl.php** | Plan → modules/features/limits matrix; usage getters. | `SubscriptionAccessMiddleware`, `SubscriptionManagementController` |
| **SubscriptionAccessMiddleware.php** | Action filter enforcing subscription for selected actions. | `SubscriptionManagementController::behaviors` |
| **LogHelper.php**, **MailHelper.php**, **ReportHelper.php**, **MarketplaceHelper.php**, **CommonHelper.php**, **CurrencyHelper.php**, **DateHelper.php**, **StringHelper.php**, **CustomArrayHelper.php**, **ClimateHelper.php**, **AwsHelper.php**, **GetData.php**, **ExportData.php**, **ConsoleRunner.php**, **DbInstallation.php** | Cross-cutting logging, mail, exports, AWS, CLI runner, DB install utilities. | Controllers / commands as needed |
| **behaviors/CarbonBehavior.php**, **behaviors/PurifyBehavior.php** | Model behaviors (dates / HTML purify). | Selected models |
| **cashier/** | `Cashier`, `Billable`, `SubscriptionBuilder`, invoices, webhook controller, migrations | `User` model (`Billable`), subscription architecture |

### 3.11 Global models (`models/`)

| File | Purpose |
|------|---------|
| **User.php** | Central **`users`** AR + **`IdentityInterface`** + **`Billable`**; roles (`ROLE_*`), validation, credential helpers, Stripe fields. |
| **LoginForm.php** | Username/password login for `AuthController`. |
| **ContactForm.php** | Site contact form. |
| **UserSearch.php** | User grid search. |
| **RdsCredentials.php**, **ServerCredentials.php** | RDS / server credential rows for dynamic DB (legacy paths in `DbHelper::userDbConnection`). |
| **UserCredentials.php** (+ **Search**) | Amazon SP / AD API stored credentials. |
| **AgencySellerMapping.php** | Agency ↔ seller relationship. |
| **Country.php** | Country list. |
| **UserTimezone.php**, **AppConfiguration.php** | User timezone and app config rows. |
| **SystemEventsLog.php**, **SystemEventProcesses.php** (+ **Search** variants) | System event logging tables. |
| **UserSystemEventLog.php** (+ **Search**) | Per-user system logs. |
| **UserDataScheduler.php** (+ **Search**) | Scheduler rows driving report pipelines. |
| **AdminScheduler.php**, **AdminSystemEventProcesses.php** (+ **Search**) | Admin-side scheduling / processes. |
| **DbConnection.php** | **Trait**: static `setDb` / `getDb` → `DbHelper::getDynamicDbConnection`. |
| **ModelBehavior.php** | Shared AR behavior hook-in. |
| **SubscriptionPlan.php**, **UserSubscription.php**, **SubscriptionInvoice.php**, **SubscriptionUsage.php**, **StripeSubscription.php** | Subscription domain (some classes also use **`DbConnection`** where tenant-scoped). |
| **PaymentBillingNotification.php** (+ **Search**) | Billing notification records. |
| **ProductOfferData.php** (+ **Search**) | Product offer analytics storage. |
| **RecommendationAlertsHistory.php** | Recommendation alert history. |
| **DayPartingConfiguration.php**, **DayPartingData.php**, **DayPartingCampaign.php**, **DayPartingHistoryLog.php** (+ **Search** variants) | Day parting persistence. |
| **NegativeSellerFeedback.php** (+ **Search**) | Seller feedback tracking. |
| **AdvPerformanceReduced.php** (+ **Search**) | Reduced performance metrics. |
| **AcosIncreasingByHigherMargin.php** (+ **Search**) | ACOS anomaly tracking. |

**Pattern**: `*Search.php` pairs provide `search()` for `ActiveDataProvider` / filters in controllers.

### 3.12 Advertising module models (`modules/advertising/models/`)

These are mostly **`ActiveRecord`** entities (and matching **`*Search.php`**) for Amazon Ads **SP / SB / SBV / SD / ST** report tables, **campaigns**, **rules**, **dashboard** aggregates, and **filters**.

**Representative classes**

- **AdvertisingCampaigns.php** / **AdvertisingCampaignsSearch.php** — campaign rows and search.
- **AllCampaignList.php** / **AllCampaignListSearch.php** — consolidated campaign list for UI/API.
- **Dashboard.php** — dashboard queries (many `setDb` calls internally).
- **CampaignsAnalytics.php** — analytics aggregations + exports.
- **RuleManagement.php**, **MasterRuleData.php**, **AdvRuleExecutionLogs.php**, **AdvAppliedRuleLogs.php** (+ `*Search`) — rule engine storage.
- **Portfolio.php** — portfolio records + logic touching `loggedUserData`.

**Report-style AR classes** (typically `use DbConnection;` — dynamic tenant DB):  
`SpAdvertisedProductReport`, `SpCampaignAdGroupReport`, `SpCampaignPlacementReport`, `SpCampaignsReport`, `SpKeywordsReport`, `SpSearchTermReport`, `SpTargetingReport`, `SbCampaignsReport`, `SbAdGroupReport`, `SbCampaignPlacementReport`, `SbTargetingReport`, `SbvCampaignsReport`, `SdCampaignsReport`, `SdAdGroupReport`, `SdProductAdsReport`, `SdTargetingReport`, `StCampaignsReport`, `StTargetingReport`.

**Filter/helper models** (support queries, not always separate tables):  
`PlacementFilter`, `KeywordTargetingFilter`, `AdGroupFilter`.

**Full filename inventory (43 files)**  
`AdGroupFilter.php`, `AdvAppliedRuleLogs.php`, `AdvAppliedRuleLogsSearch.php`, `AdvRuleExecutionLogs.php`, `AdvRuleExecutionLogsSearch.php`, `AdvertisingCampaigns.php`, `AdvertisingCampaignsSearch.php`, `AllCampaignList.php`, `AllCampaignListSearch.php`, `CampaignsAnalytics.php`, `Dashboard.php`, `KeywordTargetingFilter.php`, `MasterRuleData.php`, `MasterRuleDataSearch.php`, `PlacementFilter.php`, `Portfolio.php`, `RuleManagement.php`, `RuleManagementSearch.php`, `SbAdGroupReport.php`, `SbCampaignPlacementReport.php`, `SbCampaignsReport.php`, `SbTargetingReport.php`, `SbTargetingReportSearch.php`, `SbvCampaignsReport.php`, `SdAdGroupReport.php`, `SdCampaignsReport.php`, `SdProductAdsReport.php`, `SdProductAdsReportSearch.php`, `SdTargetingReport.php`, `SdTargetingReportSearch.php`, `SpAdvertisedProductReport.php`, `SpAdvertisedProductReportSearch.php`, `SpCampaignAdGroupReport.php`, `SpCampaignPlacementReport.php`, `SpCampaignsReport.php`, `SpKeywordsReport.php`, `SpKeywordsReportSearch.php`, `SpSearchTermReport.php`, `SpSearchTermReportSearch.php`, `SpTargetingReport.php`, `SpTargetingReportSearch.php`, `StCampaignsReport.php`, `StTargetingReport.php`.

### 3.13 Other module models

| File | Module | Role |
|------|--------|------|
| **AllTargetingList.php**, **AllTargetingListSearch.php** | targeting | Keyword targeting listing. |
| **AllSearchTermList.php**, **AllSearchTermListSearch.php** | targeting | Search term listing. |
| **ProductReportData.php**, **ProductReportDataSearch.php** | report | Product-level report data. |
| **OrderReportData.php**, **OrderReportDataSearch.php** | report | Order-level report data. |
| **ProductDetailFilter.php** | productAnalytics | Filters for product detail API. |

### 3.14 Views, mail, widgets, web static

| Path | Role |
|------|------|
| **views/layouts/main.php**, **views/site/*.php** | Traditional Yii layout + pages (`SiteController`). |
| **mail/layouts/*.php**, **mail/subscription-welcome.php** | Email HTML/text layouts; welcome mail for subscriptions. |
| **widgets/Alert.php** | Flash message widget for classic views. |
| **web/.htaccess**, **web/css/site.css**, **web/robots.txt** | Front-controller routing, minimal CSS, robots. |

### 3.15 Tests (`tests/`)

Standard Yii2 + **Codeception** layout: `_bootstrap.php`, suite YAML files, `unit`, `functional`, `acceptance` tests for `LoginForm`, `User`, `ContactForm`, site flows. **Depends on** `config/test.php`.

### 3.16 Migrations (`migrations/`)

- **~110** PHP migration classes, mainly under **`migrations/user_migrations/`** (tenant-oriented tables: advertising entities, day parting, rules, reports, Stripe subscription tables, logs, etc.) and **`migrations/user_migrations/advertising/`** (additional Ads report schema).
- **Depends on**: Yii migration base classes, `DbHelper` / console DB connection when run.
- **Used by**: `DbController::actionRunUserMigration`, deployment processes.

### 3.17 Scheduling

| File | Role |
|------|------|
| **console/config/schedule.php** | Registers recurring **`yii`** commands: `user-migration/run`, report pending count + schedule status, `product-report/*`, advertising **campaign export** cycle, **campaign-rules**, **day-parting**, advertising log maintenance, per-user **report** and **advertising** log create/process cadence. |

**Depends on**: `User` query to enumerate active tenant users, `LogHelper`, `DbHelper`.

---

## 4. Request Flow (Important)

### 4.1 Step-by-step (HTTP API)

1. **Web server** routes the request to **`web/index.php`**.
2. **`local-config/local.php`** is loaded first (from **`web/index.php`** directly, then **`config/constant.php`** on config merge) so constants such as `DB_*`, `JWT_*`, and `EMAIL_*` exist.
3. **`web/index.php`** sets **`YII_DEBUG` / `YII_ENV`**, applies **CORS** headers, handles **OPTIONS** preflight exit, loads Composer autoload + **`Yii.php`**, loads **`config/web.php`**, instantiates **`yii\web\Application`** and calls **`run()`**.
4. **`yii\web\Request`** is populated; **`urlManager`** matches **`config/api-rules.php`** to a **`controller/action`** ID pair (e.g. `POST api/v1/login` → `auth/login`).
5. The application triggers **`on beforeAction`** from **`config/web.php`**:
   - **`JwtService::getUserData()`** reads `Authorization: Bearer …`, validates JWT, loads **`User`** via **`findIdentityByAccessToken`**.
   - For users who are **not** `ROLE_SUPER_ADMIN`, **`DbHelper::getDynamicDbConnection($userData->db_name)`** is stored into **`Yii::$app->params['loggedUserData']['userDbConnection']`** (fallback to default `db` on failure). Super-admin uses the default **`db`** connection object.
   - **CSRF validation** is disabled for controllers; **Cors** behavior is attached; **`JwtHttpBearerAuth`** runs with an **`optional`** list matching public or webhook-style actions.
6. Yii resolves the **controller class** (`app\controllers\...` or `app\modules\<module>\controllers\...`) and runs **`actionXyz()`**.
7. The action uses **models** (often after **`SomeModel::setDb($jwtUser['db_name'])`**) and **helpers** (`SpApiHelper`, `AmazonAdvertisingHelper`, etc.).
8. The action returns an **array** (JSON-serialized by Yii) or uses **`ApiResponse::getJson()`** shape; **`yii\web\Response`** sends **JSON** to the client.

### 4.2 Flow diagram

```mermaid
flowchart TD
  httpIn[HttpRequest]
  indexPhp[web/index.php]
  localCfg[local-config/local.php]
  webCfg[config/web.php]
  urlRules[urlManager api-rules.php]
  beforeAct[beforeAction JWT and loggedUserData]
  ctrl[Controller actionX]
  models[Models and helpers]
  jsonOut[JSON Response]

  httpIn --> indexPhp
  indexPhp --> localCfg
  indexPhp --> webCfg
  webCfg --> urlRules
  urlRules --> beforeAct
  beforeAct --> ctrl
  ctrl --> models
  models --> jsonOut
```

### 4.3 Console flow (for completeness)

1. **`yii`** loads **`config/console.php`** (no JWT stack).
2. **`controllerNamespace`** defaults to **`app\commands`** or module namespaces per **`AdvertisingModule::init()`** etc.
3. **`console/config/schedule.php`** (included by your deployment cron entry for omnilight scheduling) registers commands that invoke the same **models/helpers** as HTTP, but without `loggedUserData` — typically passing **`$userId`** arguments instead.

---

## 5. Key Relationships

- **`config/api-rules.php`** → **route** → **`controllers/*` or `modules/*/controllers/*`** → **`action*`** implementation.
- **`config/web.php`** `beforeAction` → **`JwtService`** + **`DbHelper`** → **`Yii::$app->params['loggedUserData']`** (`user`, `userDbConnection`).
- **Tenant data** → models using **`DbConnection` trait** → **`DbHelper::getDynamicDbConnection`** (connection per `db_name` with static cache).
- **Amazon Ads** → **`AmazonAdvertisingHelper` / `AmazonAdvertisingService`** → external HTTPS APIs; results persisted via **advertising module models**.
- **Amazon SP-API** → **`SpApiHelper`** → reports / listings synced into **report** and **product** models.
- **Stripe (HTTP)** → **`SubscriptionController` / `DevSubscriptionController`** → **`StripeService` / `DevStripeService`** → Stripe REST + webhooks updating **`User`** / subscription tables.
- **Stripe (HTML management UI)** → **`SubscriptionManagementController`** → **`SubscriptionAccessMiddleware`** → **`SubscriptionAccessControl`** (feature gating).
- **Automation** → **`console/config/schedule.php`** → **`yii advertising/...`**, **`yii report/...`**, **`yii product-report/...`**, **`yii user-migration/run`**, etc.

---

## 6. Database Interaction

- **Default connection**: **`config/db.php`** → **`Yii::$app->db`**, MySQL via PDO (`yii\db\Connection`). Used for **`User`** and other global tables.
- **Tenant connection**: **`DbHelper::getDynamicDbConnection($dbName)`** builds a **new** `yii\db\Connection` (cached per `db_name` in a static map) using the **same DB host/user/pass**, different **database name** — aligned with per-tenant MySQL schemas.
- **ActiveRecord**: Primary pattern across **`models/`** and **`modules/*/models/`**.
- **Search models**: Wrap `ActiveQuery` with filters for **`ActiveDataProvider`**.
- **Raw SQL**: Used in helpers (e.g. **`DbHelper::checkDbExists`** uses `SHOW TABLES LIKE ...`). Migrations use **`$this->createTable()`** etc.
- **Migrations**: **`migrations/user_migrations/**`** evolve tenant tables (advertising, reports, day parting, Stripe mirror tables, logs). Run contextually via **`DbController`** / **`UserMigrationController`**.
- **Legacy dynamic RDS path**: **`DbHelper::userDbConnection`** can still describe alternate host/credentials from **`RdsCredentials`** for certain user types; the **`beforeAction`** path favors **`getDynamicDbConnection`** for JWT-based API traffic.

---

## 7. Special Logic

### 7.1 Authentication and sessions

- **API**: Stateless **JWT** in **`Authorization`** header. **`JwtHttpBearerAuth`** is attached globally; the **`optional`** array in **`config/web.php`** lists many actions that skip bearer auth (login, sign-up, Stripe webhooks, many export callbacks, subscription public endpoints, selected dev routes).
- **`User::findIdentityByAccessToken`** reads the **`uid`** claim and loads **`users`** from the **default** database (users are not sharded per tenant DB in this flow).
- **Classic web**: **`SiteController`** / **`SubscriptionManagementController`** can use **session** + **`Yii::$app->user`** (`identityClass` = **`app\models\User`** in **`config/web.php`**).

### 7.2 Authorization and roles

- **`User::ROLE_SUPER_ADMIN`**, **`ROLE_USER`**, **`ROLE_SELLER`**, **`ROLE_ORGANIZATION`** drive branching (e.g. which DB connection is prepared in `beforeAction`, agency vs seller in **`AuthController`** / **`UserController`**).

### 7.3 Validation

- **Models**: Yii **`rules()`** on AR and Form models (`User`, `LoginForm`, etc.).
- **Controllers**: Manual checks on JSON bodies (`Json::decode` of `php://input`) where forms are not used.

### 7.4 CORS and CSRF

- **CORS** is applied in **`web/index.php`** and again via **`yii\filters\Cors`** in `beforeAction`.
- **CSRF** is explicitly **disabled** for web controllers in the same `beforeAction` closure (typical for token-based JSON APIs).

### 7.5 Subscription access matrix

- **`SubscriptionAccessControl`** embeds a **plan name → modules/features/limits`** map (Basic / Pro / …) and exposes helpers consumed by **`SubscriptionAccessMiddleware`** and **`SubscriptionManagementController`** to gate features and show usage.

### 7.6 Billing / Cashier

- **`Billable` trait** on **`User`** integrates **`components/cashier/`** (Stripe customer abstraction, invoice helpers, webhook controller class for cashier-style flows). Production vs dev Stripe keys are selected via **`params.php`** (ensure secrets are managed safely).

### 7.7 Critical operational paths

- **Report and advertising pipelines** depend on **console schedules** and correct **`User`** rows (`db_name`, `status`, `user_type`) — see **`console/config/schedule.php`**.
- **Tenant isolation** relies on disciplined use of **`Model::setDb($dbName)`** or models using the **`DbConnection`** trait; missing `setDb` on a tenant table would query the **wrong schema**.

---

*End of `server_explain.md`.*
