# Automation and Lambda Analysis Report

## Scope

This report was produced by analyzing the Bid-Bison repository locally. It covers:

- **`backend/`** — Node.js/Express API, BullMQ queues, workers, and the in-process scheduler service.
- **`scripts/`** — Python AWS Lambda handlers, scheduler processes that invoke Lambda, deployment helpers, and related shared modules.
- **Root deployment/config files** where needed to explain triggers: `docker-compose.yml`, `docker-compose.prod.yml`, `.github/workflows/deploy.yml`, `DEPLOY_EC2_DOCKER.md`, `backend/package.json`, `backend/src/server.ts`.

**`server/` was completely excluded** from analysis (not read, summarized, or referenced), including PHP Yii cron/schedule definitions and the `server` Docker services in compose files. Production compose and CI still deploy the PHP stack; that automation lives outside this report’s scope.

No application code was modified. This document contains no source code snippets.

---

## Executive Summary

| Category | Count | Notes |
|----------|------:|-------|
| Backend automation systems (distinct behaviors) | **12** | 4 recurring BullMQ schedules, 7 workers, Stripe webhooks, admin/API triggers, user DB migration |
| Backend cron/scheduled jobs (BullMQ `repeat`) | **4 job families** | Token refresh (2 credential types per marketplace), recommendations, rule evaluation, campaign sync |
| Backend queue/background workers | **7** | All start in the same Node process as the API |
| Lambda-related items in `scripts/` | **~20+** | 8 handlers, 4 long-running schedulers, deploy/local/test helpers, shared constants/helpers |
| Main production trigger risks | **3** | Node backend not in Docker/CI deploy; BullMQ timezone unspecified; Python schedulers/Lambda ops not defined in repo deploy files |

**Risks (high level):**

1. **Node `backend/` is not part of `docker-compose.prod.yml` or `.github/workflows/deploy.yml`.** Production EC2 deployment documented in `DEPLOY_EC2_DOCKER.md` only runs client, PHP `server`, nginx, Caddy, and MySQL. BullMQ automation in `backend/` will not run in that stack unless a separate deployment exists (not found in repository).
2. **Legacy report/day-parting/bid automation** is driven by Python schedulers under `scripts/schedulers/` invoking AWS Lambda asynchronously. How those schedulers run in production (systemd, cron, always-on VM) is **not found in repository**.
3. **`registerForUser` in `scheduler.service.ts` is never called** from other backend code; new users may not get repeat jobs until server restart unless marketplace credentials already existed at last `start()`.
4. **`report-sync` and `campaign-execution` queues have workers but no `add()` calls** in `backend/` — jobs never enqueue from application code found in the repo.

---

## Backend Cron Jobs and Automation

The Node backend does **not** use system cron, `node-cron`, or NestJS scheduling. Recurring work uses **BullMQ repeatable jobs** registered at startup by `schedulerService` in `backend/src/services/scheduler.service.ts`, started from `backend/src/server.ts` after the HTTP server listens. All workers are imported in `server.ts` and run **in-process** with the API (not separate containers or PM2 entries in this repo).

Redis connection: `backend/src/queues/redis.ts` (`REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`). MySQL: `backend/src/config/db.ts` plus per-tenant pools via `getTenantPool`.

---

### BullMQ Scheduler Service (Recurring Jobs)

**Location:**  
`backend/src/services/scheduler.service.ts` — `schedulerService.start()`, `scheduleTokenRefreshForAll()`, `scheduleRecommendationGeneration()`, `scheduleRuleEvaluation()`, `scheduleCampaignSync()`, `registerForUser()`.

**Purpose:**  
On backend startup, scans active users with tenant databases and active marketplaces, then registers repeatable BullMQ jobs per user/marketplace. Also removes stale token-refresh repeat entries from Redis before re-registering (avoids duplicate hourly fires after restarts).

**Trigger:**  
App startup — `backend/src/server.ts` calls `schedulerService.start()` after `app.listen()`.

**Schedule / Timing:**

| Job family | Cron pattern | Human-readable | Configurable via env? |
|------------|--------------|----------------|------------------------|
| SP-API token refresh | `{spMinute} * * * *` | Once per hour at a per-user/marketplace minute (0–59) | No — minute from `jitterMinute(userId:marketplaceId, 0)` |
| Advertising-API token refresh | `{adMinute} * * * *` | Once per hour, offset minute `jitterMinute(..., 30)` | No |
| Recommendation generation | `0 4 * * *` | Daily at 04:00 | No |
| Rule evaluation (dry_run) | `0 5 * * *` | Daily at 05:00 | No |
| Campaign sync | `0 9 * * *` | Daily at 09:00 (comment: matches legacy PHP schedule) | No |

**Timezone:** Not specified on BullMQ `repeat` options in `scheduler.service.ts`. **Assumption not documented in code** — typically server local time or BullMQ default; treat as **unclear**.

**Dev Behavior:**  
- Command: `pnpm dev` or `tsx watch src/server.ts` from `backend/` (`backend/package.json`).  
- Scheduler and workers start automatically with the dev server.  
- Requires MySQL and Redis; Redis connection failures log errors but API may still boot (`lazyConnect`, `retryStrategy` returns `null`).  
- No separate worker command.

**Production Behavior:**  
**Not found in repository** for Node backend in Docker Compose or GitHub Actions. **Inferred:** if the backend runs as a single Node process anywhere, scheduler and workers co-start with that process. Evidence for PHP-only production deploy: `docker-compose.prod.yml`, `.github/workflows/deploy.yml`, `DEPLOY_EC2_DOCKER.md`.

**Dependencies:**  
MySQL (master + tenant DBs), Redis, `user_credentials` per tenant, `userRepository.findActiveWithDb()`.

**Step-by-Step Behavior:**  
1. Load active users with `db_name`.  
2. For each user, query distinct `marketplace_id` from `user_credentials` where `status = 1`.  
3. Purge existing token-refresh job schedulers in Redis.  
4. Enqueue repeatable jobs with stable `jobId`s from `makeMarketplaceJobId` / `makeDailyJobId` (`backend/src/utils/job-id.util.js`).  
5. Workers consume jobs when cron fires.

**Failure Handling / Logs:**  
Per-job registration failures logged with `logger.warn`; `Promise.allSettled` prevents one failure from blocking others. Scheduler start failure logged in `server.ts`.

**Risks / Unknowns:**  
- Multiple backend instances would each call `start()` and compete to register repeat jobs (mitigated somewhat by stable `jobId`s for token refresh purge logic).  
- `registerForUser()` **not invoked** elsewhere in repo — onboarding may miss schedules until restart.  
- Daily job times have no explicit timezone.

---

### Token Refresh Worker

**Location:**  
`backend/src/workers/token-refresh.worker.ts` — `tokenRefreshWorker`, `refreshToken()`. Queue: `backend/src/lib/queue.ts` (`QUEUE_NAMES.TOKEN_REFRESH`).

**Purpose:**  
Refreshes Amazon LWA access tokens for SP-API or Advertising-API credentials when expiry is within 30 minutes; updates `user_credentials.credential_details` in the tenant DB.

**Trigger:**  
BullMQ repeatable jobs from scheduler (hourly jitter); admin API `POST /api/v1/admin/sync/trigger` with `syncType: 'token'` (`backend/src/services/admin.service.ts`).

**Schedule / Timing:**  
See scheduler table above (hourly, per-marketplace jitter).

**Dev Behavior:**  
Starts with `pnpm dev`; needs Redis + tenant MySQL + valid credentials in DB.

**Production Behavior:**  
Same as backend process deployment (not in compose — see executive summary).

**Dependencies:**  
Redis, MySQL tenant DB, Amazon `api.amazon.com` OAuth token endpoint, env not required beyond DB/Redis for the worker itself (tokens stored in DB).

**Step-by-Step Behavior:**  
1. Load credential row for `credentialType` and `marketplaceId`.  
2. Skip if access token valid > 30 minutes.  
3. POST refresh to LWA with `node:https` (no connection pooling).  
4. UPDATE credential JSON with new token and expiry.

**Failure Handling / Logs:**  
Queue: 3 attempts, exponential backoff 10s (`queue.ts`). Benign failures (401 invalid grant/client) logged at debug and not retried as errors. Infra `ENOTFOUND` skipped quietly. Transient errors WARN until retries exhausted, then ERROR. Worker `error` events deduplicated in logs.

**Risks / Unknowns:**  
Invalid credentials fail softly (debug) — tokens may stay expired until manual fix.

---

### Recommendation Generation Worker

**Location:**  
`backend/src/workers/recommendation.worker.ts` — `recommendationWorker`, `runRecommendations()`. Queue: `QUEUE_NAMES.RECOMMENDATION`.

**Purpose:**  
Pulls campaign metrics snapshot (SP/SB/SD) for default date range, generates prioritized recommendations, inserts/updates `recommendation_alerts_history` in tenant DB.

**Trigger:**  
Repeatable job `0 4 * * *`; admin trigger `syncType: 'recommendation'`.

**Schedule / Timing:**  
Daily 04:00 (timezone unclear).

**Dev / Production:**  
Same pattern as token refresh worker.

**Dependencies:**  
Redis, MySQL, `advertisingRepository.getCampaignMetricsSnapshot`, recommendation utils.

**Step-by-Step Behavior:**  
Merge metrics per campaign → generate recommendations → INSERT … ON DUPLICATE KEY UPDATE per alert.

**Failure Handling / Logs:**  
3 attempts, 15s exponential backoff. Failed jobs ERROR logged. Per-row insert errors swallowed (`.catch(() => null)`).

**Risks / Unknowns:**  
Silent per-row insert failures; no alerting beyond logs.

---

### Rule Evaluation Worker (Dry Run)

**Location:**  
`backend/src/workers/rule-evaluation.worker.ts` — `ruleEvaluationWorker`, `runRuleEvaluation()`. Queue: `QUEUE_NAMES.RULE_EVALUATION`.

**Purpose:**  
Evaluates active `master_rule_data` / `rule_management` rules against campaign KPI snapshots; in default scheduled mode uses `mode: 'dry_run'` (logs matches, writes `adv_applied_rule_logs` with execution mode, does not mutate Amazon campaigns).

**Trigger:**  
Repeatable `0 5 * * *`; admin `syncType: 'rule'` (dry_run).

**Schedule / Timing:**  
Daily 05:00 (timezone unclear).

**Dependencies:**  
Redis, MySQL, rule engine util, advertising metrics snapshot.

**Step-by-Step Behavior:**  
Load master rules → sub-rules → for each campaign evaluate criteria → log dry-run matches → insert applied rule logs.

**Failure Handling / Logs:**  
3 attempts, 15s backoff. ERROR on job failure.

**Risks / Unknowns:**  
Scheduled jobs always `dry_run` — live rule application would require different enqueue path (not found on schedule).

---

### Campaign Sync Worker

**Location:**  
`backend/src/workers/campaign-sync.worker.ts` — `campaignSyncWorker`, `syncCampaigns()`. Queue: `QUEUE_NAMES.CAMPAIGN_SYNC`.

**Purpose:**  
Inserts a `system_event_processes` row for campaign list sync, fetches SP campaigns from Amazon Advertising API (`/sp/campaigns`), upserts into `all_campaign_list`.

**Trigger:**  
Repeatable `0 9 * * *`; admin `syncType: 'campaign'`.

**Schedule / Timing:**  
Daily 09:00 (timezone unclear).

**Dependencies:**  
Redis, MySQL, `AmazonAdvertisingClient`, Amazon Ads API.

**Step-by-Step Behavior:**  
Log system event → GET campaigns → normalize → INSERT/UPDATE `all_campaign_list`.

**Failure Handling / Logs:**  
3 attempts, 20s backoff. Row-level insert failures counted and WARN logged. API fetch failure WARN, may complete with zero upserts.

**Risks / Unknowns:**  
Only SP campaign list in this worker; SB/SD not synced here.

---

### User Database Migration Worker

**Location:**  
`backend/src/workers/user-db-migration.worker.ts`, queue `backend/src/queues/user-db-migration.queue.ts`, provisioner `backend/src/services/db-provisioner.service.ts`.

**Purpose:**  
Runs Drizzle/schema migrations on a newly created per-user database after signup or admin user creation.

**Trigger:**  
API-driven: `dbProvisionerService.provisionUserDb()` from `backend/src/services/auth.service.ts` and `backend/src/services/user-management.service.ts` after `CREATE DATABASE` and saving `db_name`. Not on a cron.

**Schedule / Timing:**  
Event-driven (user registration / provisioning).

**Dev Behavior:**  
Starts with backend dev server; requires Redis for queue (inline fallback if enqueue fails).

**Production Behavior:**  
Not found in Docker deploy files for Node backend.

**Dependencies:**  
MySQL (CREATE DATABASE permission on master pool), Redis, `userDbMigrationService`.

**Step-by-Step Behavior:**  
1. Create DB name and record in users table.  
2. Enqueue job `provision-user-db-migration` (5 attempts, exponential 5s).  
3. Worker runs migrations, sets `migration_status = 1` on success; `0` on retryable failure; `2` after all attempts fail.

**Failure Handling / Logs:**  
Inline migration fallback if Redis enqueue fails. Permanent failure status `2` after max attempts.

**Risks / Unknowns:**  
Duplicate provisioning guarded by `migration_status === 1` skip.

---

### Report Sync Worker (Dormant Queue)

**Location:**  
`backend/src/workers/report-sync.worker.ts`, queue `QUEUE_NAMES.REPORT_SYNC` in `backend/src/lib/queue.ts`.

**Purpose:**  
Normalizes rows from tenant report tables (`sp_targeting_report`, `sb_campaigns_report`, `sd_campaigns_report`) for a date/marketplace; updates `system_event_processes` to DONE/FAILED when `eventId` provided.

**Trigger:**  
Worker starts on server boot. **No `reportSyncQueue.add()` found in `backend/`** — jobs are never enqueued by application code in this repository.

**Schedule / Timing:**  
N/A unless external producer exists outside repo.

**Dev / Production:**  
Worker idle unless jobs added manually or by undocumented code path.

**Failure Handling / Logs:**  
5 attempts, 30s backoff; on failure increments `retry_count` and sets event FAILED if `eventId` set.

**Risks / Unknowns:**  
**Missing producer** — feature appears incomplete or triggered only from future/removed code.

---

### Campaign Execution Worker (Dormant Queue)

**Location:**  
`backend/src/workers/campaign-execution.worker.ts`, queue `QUEUE_NAMES.CAMPAIGN_EXECUTION`.

**Purpose:**  
Dry-run preview of campaign mutation actions; persists preview JSON to `adv_rule_execution_logs`. **Live mode throws** — not enabled.

**Trigger:**  
Worker on boot only. **No `campaignExecutionQueue.add()` found in `backend/`.**

**Schedule / Timing:**  
N/A.

**Failure Handling / Logs:**  
2 attempts, fixed 60s backoff.

**Risks / Unknowns:**  
Queue unused; live execution explicitly disabled in worker.

---

### Stripe Subscription Webhook Handler

**Location:**  
`backend/src/routes/subscription.routes.ts`, `backend/src/controllers/subscription.controller.ts`, `backend/src/services/subscription.service.ts` (`handleWebhook` and sub-handlers).

**Purpose:**  
Processes Stripe events to update user subscription state, plans, and payment status in MySQL when customers checkout, subscribe, cancel, or pay invoices.

**Trigger:**  
HTTP `POST /api/v1/subscription/webhook` from Stripe (external HTTP callback).

**Schedule / Timing:**  
Event-driven, not scheduled.

**Dev Behavior:**  
Runs with backend server; requires Stripe webhook secret and configured Stripe client (`backend/src/lib/stripe.client.ts`). Dev-only diagnostic routes under `subscription-dev.routes.ts` when `NODE_ENV !== 'production'`.

**Production Behavior:**  
Depends on Node backend being deployed and reachable by Stripe; not defined in PHP Docker compose.

**Dependencies:**  
Stripe API, MySQL `users` / subscription tables, `STRIPE_WEBHOOK_SECRET` (and related Stripe env — exact names in stripe client config).

**Step-by-Step Behavior:**  
Verify signature → dispatch by `event.type` → upsert subscription rows / update `stripe_status` / log unhandled types.

**Failure Handling / Logs:**  
Invalid signature → 400. Handler errors re-thrown so Stripe retries (non-2xx). Structured `logger.info` / `logger.error`.

**Risks / Unknowns:**  
Webhook URL and secrets for production not in repo (expected in deployment env).

---

### Admin Manual Sync Triggers

**Location:**  
`backend/src/routes/admin.routes.ts` — `POST /api/v1/admin/sync/trigger`; `backend/src/services/admin.service.ts` — `triggerSync()`.

**Purpose:**  
Allows super-admin to enqueue one-off token refresh, recommendation, rule evaluation, or campaign sync jobs for a specific user/marketplace.

**Trigger:**  
Authenticated admin API call.

**Schedule / Timing:**  
On demand.

**Dev / Production:**  
Requires running backend + Redis + admin JWT.

**Failure Handling / Logs:**  
Logs job id on success; HTTP 500 on failure.

---

### Worker Lock Utility (Unused)

**Location:**  
`backend/src/utils/worker-lock.util.ts` — `WorkerLock` class.

**Purpose:**  
Appears intended for distributed locking.

**Trigger:**  
**Not referenced** elsewhere in `backend/`.

**Risks / Unknowns:**  
Dead code — no effect on automation today.

---

## Lambda Scripts in `scripts/`

Python automation splits into: **(A) AWS Lambda handlers** invoked asynchronously, **(B) long-running scheduler scripts** that poll MySQL and invoke Lambda, **(C) deploy/test/local helpers**, **(D) shared modules**.

Common scheduler environment variables (from `scripts/schedulers/adv_helper.py`, `main_*.py`, `deploy_lambda.py`):  
`AWS_ACCESS_KEY`, `AWS_SECRET_KEY`, `REGION_NAME`, `user`, `password`, `host`, `port`, `database` (master DB). Lambda payloads also pass per-tenant DB connection fields.

Lambda function names referenced in `scripts/schedulers/constants.py` and invocations:

| Constant / invoke name | Typical role |
|------------------------|--------------|
| `report_download_adv` | Advertising report download |
| `report_download_sp` | SP-API report download |
| `report_download_financial` | Financial report download (handler source **not in repo**) |
| `day_parting` | Day-parting bid execution |
| `bid_management` | Bid management rules |
| `process_adv_logs` | New-flow log processor (handler disabled — see below) |

---

### Advertising Report Scheduler (`main_adv_api`)

**Location:**  
`scripts/schedulers/main_adv_api.py` — `start_process()`, `__main__` loop.

**Type:**  
Long-running scheduler (not a Lambda handler).

**Purpose:**  
Polls master DB for users with pending advertising reports; for each tenant loads up to 5 `PENDING` `Advertising Report` events; marks `IN_PROGRESS`; builds payload; invokes `report_download_adv` Lambda asynchronously (`InvocationType='Event'`).

**Trigger:**  
Manual/long-running process: infinite loop with `CYCLE_SLEEP = 60` seconds between cycles when run as `python main_adv_api.py`.

**Dev Behavior:**  
Run from `scripts/schedulers` with `.env` and dependencies in `scripts/schedulers/requirements.txt`. User terminal shows active `python .\main_adv_api.py`. Requires AWS credentials, MySQL, boto3.

**Production Behavior:**  
**Not found in repository** (no systemd/cron/compose entry). **Inferred:** must run on a host with network access to RDS and AWS Lambda (comments reference Linux server for deploy script).

**Inputs:**  
Master/users DB via `adv_helper.connect_to_db()`; event rows from `system_event_processes`; credentials from `get_user_credentials`.

**Outputs / Side Effects:**  
Lambda async invoke; DB status `IN_PROGRESS`; updates `users.pending_reports` counts.

**Step-by-Step Behavior:**  
1. Find users with pending reports.  
2. Connect tenant DB.  
3. Skip if another `IN_PROGRESS` advertising report exists (non-testing mode).  
4. Select pending events (retry_count < 3).  
5. Invoke Lambda with credentials and report metadata.  
6. Sleep between users and cycles.

**AWS Services / Permissions:**  
Lambda `InvokeFunction` on `report_download_adv`; credentials via env keys.

**Failure Handling / Logs:**  
File log `main_adv_api.log`; per-user exceptions skip user; cycle-level exception handling; failed events can be marked FAILED in except path (partial cleanup).

**Risks / Unknowns:**  
60s cycle can overlap Lambda runs; `IN_PROGRESS` guard reduces duplicate dispatch; timezone not applicable to scheduler interval.

---

### SP / Financial Report Scheduler (`main_sp_api`)

**Location:**  
`scripts/schedulers/main_sp_api.py`.

**Type:**  
Long-running scheduler.

**Purpose:**  
Same pattern as advertising scheduler for SP API, Financial API, and Catalog report event types; invokes `report_download_sp` or `report_download_financial` per `scripts/schedulers/test_sp_scheduler.py` `LAMBDA_MAP`.

**Trigger:**  
`python main_sp_api.py` — loop `CYCLE_SLEEP = 60` seconds.

**Dev / Production:**  
Same as `main_adv_api`.

**Inputs / Outputs:**  
SP/Financial event types; Lambda payload with `credentials_dict` for SP paths.

**AWS Services:**  
Lambda invoke on `report_download_sp` / `report_download_financial`.

**Failure Handling / Logs:**  
Similar skip/logging pattern; 5s sleep when no users.

**Risks / Unknowns:**  
`report_download_financial` **handler not present in repository** — deploy/behavior of that function is external.

---

### Day Parting Scheduler (`main_dp_api`)

**Location:**  
`scripts/schedulers/main_dp_api.py`.

**Type:**  
Long-running scheduler.

**Purpose:**  
Finds pending day-parting events and invokes Lambda function name **`day_parting`** with user/ad credential payload.

**Trigger:**  
Loop `CYCLE_SLEEP = 60` seconds.

**Inputs:**  
Day-parting-related `system_event_processes` rows and credentials.

**Outputs:**  
Async Lambda invoke; pending report count updates.

**AWS Services:**  
Lambda `day_parting`.

**Risks / Unknowns:**  
Time-sensitive; comment in file notes 60s sleep is acceptable for same-day PENDING events.

---

### Bid Management Scheduler (`main_bid_api`)

**Location:**  
`scripts/schedulers/main_bid_api.py`.

**Type:**  
Long-running scheduler.

**Purpose:**  
Dispatches pending bid-management events to Lambda **`bid_management`**.

**Trigger:**  
`while True` with `sleep(15)` between cycles (faster than other schedulers).

**AWS Services:**  
Lambda `bid_management`.

**Risks / Unknowns:**  
15s interval increases overlap risk if Lambda runs are slow.

---

### Advertising Report Download Lambda (`report_download_adv`)

**Location:**  
`scripts/report download/report_download_adv/lambda_function.py` — `lambda_handler()`.

**Type:**  
Lambda handler.

**Purpose:**  
Downloads Amazon Advertising reports (SP/SB/SD and related types), creates report if `report_id` empty, handles PENDING report status by resetting event to PENDING for scheduler retry, decompresses and loads data into tenant MySQL tables, updates `system_event_processes` status.

**Trigger:**  
Async invoke from `main_adv_api` (and potentially other flows); can be run locally via `run_lambda_local.py`.

**Dev Behavior:**  
`scripts/schedulers/run_lambda_local.py` calls `lambda_handler` in-process with scheduler-equivalent payloads; needs `.env` in schedulers folder and pip packages listed in script docstring.

**Production Behavior:**  
Deployed AWS Lambda `report_download_adv`; code updates via `scripts/schedulers/deploy_lambda.py`.

**Inputs:**  
Event dict: `user_id`, `system_event_id`, DB host/user/password/db_name, marketplace fields, OAuth tokens, `campaign_type`, `report_name`, `report_id`, `event_date`, `event_details`, `retry_count`, optional `start_from_id`.

**Outputs / Side Effects:**  
Report data in tenant tables; event status DONE/FAILED/PENDING/NO_DATA; execution timing in `event_details`.

**Step-by-Step Behavior:**  
Connect tenant DB → ensure report id (create report + set PENDING if missing) → poll report status → download gzip/JSON → `add_data_into_db` → update event row.

**AWS Services:**  
May use boto3 in related helpers; primarily Amazon Advertising API and MySQL.

**Failure Handling / Logs:**  
Print/logging; retry via scheduler when status set back to PENDING; retry_count on hard failures; `RETRY_COUNT` from constants (3) used in related flows.

**Risks / Unknowns:**  
15-minute Lambda limit may require continuation pattern (less prominent than SP lambda self-invoke).

---

### SP Report Download Lambda (`report_download_sp`)

**Location:**  
`scripts/report download/report_download_sp/lambda_function.py`.

**Type:**  
Lambda handler.

**Purpose:**  
Downloads SP-API reports via `sp_api` library: checks document ID, fetches report data, loads into tenant tables, updates event status.

**Trigger:**  
Async invoke from `main_sp_api` (and catalog/financial mapping in tests).

**Inputs:**  
Similar connection fields plus `credentials_dict` for SP-API.

**Outputs:**  
Tenant SP report tables; event DONE/FAILED; may self-invoke via `_make_recursive_call` for long runs (>15 min) using `context.function_name`.

**AWS Services:**  
Lambda invoke (self-continuation), SP-API, MySQL.

**Failure Handling / Logs:**  
Exception path sets note, returns event to PENDING via `update_record_tries`; recursive invoke for chunk continuation.

**Risks / Unknowns:**  
Self-invoke can chain many Lambdas — watch concurrency and cost.

---

### Report Request Lambda (`report_request`)

**Location:**  
`scripts/report download/report_request/lambda_function.py`.

**Type:**  
Lambda handler.

**Purpose:**  
Requests SP report IDs from Amazon for `SP_REPORT` events; marks some advertising/financial/catalog events as scheduled with delayed `updated_at` (7-minute offset) without downloading in this handler.

**Trigger:**  
**Not found in repository** — no scheduler in `scripts/schedulers/` invokes this function by name. Likely separate AWS trigger or manual invoke.

**Inputs:**  
`user_id`, `system_event_id`.

**Outputs:**  
SP report ID requested; event status updates; master `users.pending_reports` refresh.

**Risks / Unknowns:**  
**Production trigger not found in repo.**

---

### Day Parting Lambda (`day_parting`)

**Location:**  
`scripts/day_parting/lambda_function.py`.

**Type:**  
Lambda handler.

**Purpose:**  
Validates event date and schedule timing in marketplace timezone, loads day-parting rule, executes bid changes via Amazon Ads API, writes `day_parting_history_logs`, updates `system_event_processes`.

**Trigger:**  
Async invoke from `main_dp_api` (`FunctionName='day_parting'`).

**Inputs:**  
`system_event_id`, `user_id`, `user_ad_details`, marketplace fields (enriched from DB inside handler).

**Outputs:**  
Bid updates on Amazon; history logs; event DONE/FAILED.

**Timezone:**  
`America/Los_Angeles` default; marketplace map in `scripts/day_parting/config.py` via `MARKETPLACE_ID_TO_TIMEZONE`.

**Failure Handling / Logs:**  
Print-based; FAILED notes on validation failures; exception path updates event FAILED.

---

### Bid Management Lambda (`bid_management`)

**Location:**  
`scripts/BID_Management/lambda_function.py`.

**Type:**  
Lambda handler.

**Purpose:**  
Loads bid rules for an event, validates date/time in marketplace timezone, executes rule-driven bid changes on Amazon Advertising, logs execution details.

**Trigger:**  
Async invoke from `main_bid_api`.

**Timezone:**  
`America/Los_Angeles` default with marketplace overrides (same pattern as day parting).

**Failure Handling / Logs:**  
Print/traceback; updates system event status on failures.

---

### Advertising Report Download — Day Parting Variant (`report_download_adv_day_parting`)

**Location:**  
`scripts/report download/report_download_adv_day_parting/lambda_function.py`.

**Type:**  
Lambda handler (large module; also contains scheduler-like polling code in the same file for pending day-parting advertising events).

**Purpose:**  
Variant of advertising report download focused on day-parting report flows (`is_day_parting` events), similar report creation/download/DB load pipeline as `report_download_adv`.

**Trigger:**  
Commented invoke to `ADVERTISING_REPORT_DOWNLOAD_LAMBDA_DAY_PARTING` — **active scheduler invoke not found in repo**. `lambda_handler` is the AWS entry when deployed under whatever function name AWS uses for this package.

**Risks / Unknowns:**  
Dual role (scheduler snippet + handler) is unusual; production function name and trigger **not found in repository**.

---

### Process ADV Users Lambda (`process_adv_users`)

**Location:**  
`scripts/New flow/process_adv_users/lambda_function.py`.

**Type:**  
Lambda handler (orchestrator).

**Purpose:**  
Loads users from master DB in chunks of 20, builds payload list, invokes **`process_adv_logs`** Lambda asynchronously per chunk.

**Trigger:**  
**Not found in repository** (no scheduler references `process_adv_users` by name).

**Inputs:**  
Optional `user_id` in event to limit users.

**Outputs:**  
Downstream Lambda invokes; 10s sleep between chunks.

**AWS Services:**  
Lambda invoke on `process_adv_logs`.

---

### Process ADV Logs Lambda (`process_adv_logs`)

**Location:**  
`scripts/New flow/process_adv_logs/lambda_function.py`.

**Type:**  
Lambda handler (currently non-functional at entry).

**Purpose:**  
Intended to process advertising log events and call `report_download_adv` per event (class `process_adv_logs`).

**Trigger:**  
Would be invoked from `process_adv_users` — but **`lambda_handler` begins with `exit()`**, so deployed handler returns immediately without work.

**Risks / Unknowns:**  
**Disabled handler** — New flow pipeline appears abandoned or in development.

---

### Lambda Deploy Script (`deploy_lambda`)

**Location:**  
`scripts/schedulers/deploy_lambda.py`.

**Type:**  
Deployment / packaging script.

**Purpose:**  
Downloads current `report_download_adv` deployment zip from AWS, replaces listed Python source files with local versions from `scripts/report download/`, uploads patched zip via `update_function_code`.

**Trigger:**  
Manual: `python deploy_lambda.py` on a machine with boto3 and `.env` in schedulers directory.

**Production Behavior:**  
Directly mutates AWS Lambda `report_download_adv`.

**AWS Services / Permissions:**  
`lambda:GetFunction`, `lambda:UpdateFunctionCode`; read S3 pre-signed URL for existing package.

**Failure Handling:**  
Exits on missing local files; prints success message describing behavioral fixes.

---

### Local Lambda Runner (`run_lambda_local`)

**Location:**  
`scripts/schedulers/run_lambda_local.py`.

**Type:**  
Local test / invocation script.

**Purpose:**  
Replicates `main_adv_api` user/event selection but calls `report_download_adv.lambda_handler` in-process (no AWS invoke).

**Trigger:**  
CLI: `python run_lambda_local.py` with optional `--user` / `--event`.

**Dev Behavior:**  
Primary local path to test full advertising report pipeline without deploying Lambda.

---

### Test Schedulers (`test_user_scheduler`, `test_sp_scheduler`)

**Location:**  
`scripts/schedulers/test_user_scheduler.py`, `scripts/schedulers/test_sp_scheduler.py`.

**Type:**  
Local test scripts.

**Purpose:**  
Targeted testing for one user (`TARGET_USER_ID`), invoke Lambda and poll event status until terminal state; `test_user_scheduler` supports two-phase report flow with `PHASE2_DELAY = 180` seconds.

**Trigger:**  
Manual CLI.

---

### Test Report Creation (`test_report_creation`)

**Location:**  
`scripts/schedulers/test_report_creation.py`.

**Type:**  
Local validation script (no Lambda execution).

**Purpose:**  
Validates credentials and Amazon report creation API without deploying or running Lambda.

**Trigger:**  
Manual CLI.

---

### Shared Constants and Helpers

**Location:**  
`scripts/schedulers/constants.py`, `scripts/report download/common_files/python/constants.py`, `helper.py`, `helper_lambda.py`, `models.py`, `adv_dp_helper.py`.

**Type:**  
Config / helper modules.

**Purpose:**  
Lambda names, report table mappings, DB helpers, SQLAlchemy models shared across handlers and schedulers.

**Trigger:**  
Imported by schedulers and Lambdas.

---

### Notification Mail Alert (`mail_alert`)

**Location:**  
`scripts/Notification/mail_alert.py`.

**Type:**  
Standalone batch script (**not** a Lambda handler).

**Purpose:**  
Iterates users and sends various email alerts (sales, feedback, buy box, etc.) using DB and HTTP helpers.

**Trigger:**  
`python mail_alert.py` via `__main__`.

**Note:**  
Included only because it lives under `scripts/`; it is **not** Lambda-related. No `lambda_handler`. Operational scheduling **not found in repository**.

---

## Dev vs Production Trigger Matrix

| Item | Type | Dev Trigger | Production Trigger | Schedule/Event | Separate Process? | Evidence File | Confidence |
|------|------|-------------|-------------------|----------------|-------------------|---------------|------------|
| BullMQ scheduler + 7 workers | Backend automation | `pnpm dev` / `node dist/server.js` auto-starts | **Not found** in Docker/CI | Cron via Redis: hourly jitter, 04:00, 05:00, 09:00 | No (same Node process) | `backend/src/server.ts`, `scheduler.service.ts` | High for dev; **Low** for prod deploy |
| Token refresh jobs | Scheduled queue | Same as backend | Same as backend if Node runs | Hourly per marketplace | No | `scheduler.service.ts`, `token-refresh.worker.ts` | High / prod N/A |
| Recommendation jobs | Scheduled queue | Same | Same | Daily 04:00 | No | `scheduler.service.ts`, `recommendation.worker.ts` | High / prod N/A |
| Rule evaluation jobs | Scheduled queue | Same | Same | Daily 05:00 dry_run | No | `scheduler.service.ts`, `rule-evaluation.worker.ts` | High / prod N/A |
| Campaign sync jobs | Scheduled queue | Same | Same | Daily 09:00 | No | `scheduler.service.ts`, `campaign-sync.worker.ts` | High / prod N/A |
| User DB migration | Queue on signup | API registration | Same if Node API used | User create event | No | `db-provisioner.service.ts`, `user-db-migration.worker.ts` | High |
| Report sync worker | Worker only | Starts with server | Same | None (no enqueue) | No | `report-sync.worker.ts` | High (dormant) |
| Campaign execution worker | Worker only | Starts with server | Same | None (no enqueue) | No | `campaign-execution.worker.ts` | High (dormant) |
| Stripe webhook | HTTP automation | POST to local API | Stripe → public URL | Stripe events | No | `subscription.routes.ts`, `subscription.service.ts` | Medium (URL not in repo) |
| Admin sync trigger | API | POST with admin JWT | Same | On demand | No | `admin.routes.ts`, `admin.service.ts` | High |
| `main_adv_api` | Python scheduler | `python main_adv_api.py` | **Not found** | 60s loop | **Yes** | `scripts/schedulers/main_adv_api.py` | High dev / **None** prod |
| `main_sp_api` | Python scheduler | `python main_sp_api.py` | **Not found** | 60s loop | **Yes** | `scripts/schedulers/main_sp_api.py` | Same |
| `main_dp_api` | Python scheduler | `python main_dp_api.py` | **Not found** | 60s loop | **Yes** | `scripts/schedulers/main_dp_api.py` | Same |
| `main_bid_api` | Python scheduler | `python main_bid_api.py` | **Not found** | 15s loop | **Yes** | `scripts/schedulers/main_bid_api.py` | Same |
| `report_download_adv` | Lambda | `run_lambda_local.py` or AWS | Async Lambda invoke | Per pending event | Lambda service | `lambda_function.py`, `main_adv_api.py` | High |
| `report_download_sp` | Lambda | AWS / tests | Async invoke | Per SP event | Lambda | `report_download_sp/lambda_function.py` | High |
| `report_download_financial` | Lambda | **No source in repo** | **Inferred** invoke from `main_sp_api` | Per event | Lambda | `constants.py`, `main_sp_api.py` | Medium (name only) |
| `day_parting` | Lambda | AWS / local payload tests | `main_dp_api` invoke | Per event | Lambda | `day_parting/lambda_function.py` | High |
| `bid_management` | Lambda | AWS | `main_bid_api` invoke | Per event | Lambda | `BID_Management/lambda_function.py` | High |
| `report_request` | Lambda | Manual? | **Not found** | Unknown | Lambda | `report_request/lambda_function.py` | Low |
| `process_adv_users` / `process_adv_logs` | Lambda chain | Local `__main__` samples | **Not found** | Unknown | Lambda | `New flow/*/lambda_function.py` | Low (disabled) |
| `deploy_lambda.py` | Deploy script | Manual python | Manual / ops | On demand | No (CI not wired) | `deploy_lambda.py` | High |

---

## Environment Variables and External Dependencies

### Node backend (`backend/`)

| Variable / dependency | Used by |
|----------------------|---------|
| `PORT` | HTTP server (`server.ts`, default 3000) |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_POOL_LIMIT` | MySQL master pool |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` | BullMQ (`queues/redis.ts`) |
| `JWT_SECRET`, `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_ID`, `NODE_ENV` | Auth |
| Stripe-related secrets | Subscription webhook (via `stripe.client.ts`) |
| Amazon LWA (tokens in DB, not env) | Token refresh worker |
| Amazon Advertising API (credentials in DB) | Campaign sync worker |
| **External:** MySQL, Redis, Amazon OAuth/API, Stripe | |

### Python schedulers (`scripts/schedulers/`)

| Variable | Used by |
|----------|---------|
| `AWS_ACCESS_KEY`, `AWS_SECRET_KEY`, `REGION_NAME` | boto3 Lambda client |
| `user`, `password`, `host`, `port`, `database` | Master MySQL (`adv_helper.py`) |
| Per-event DB fields in Lambda payload | Tenant MySQL inside Lambda |

### Python Lambdas (typical)

| Variable | Notes |
|----------|-------|
| `ACCESS_KEY` / `SECRET_KEY` or `AWS_*` | Set in Lambda console or bridged locally in `run_lambda_local.py` |
| `host`, `user`, `password` | Often from scheduler payload + Lambda env |
| Amazon Advertising / SP-API credentials | Usually in event payload from DB |

### External services (cross-cutting)

- **AWS Lambda** — report download, day parting, bid management  
- **Amazon SP-API & Advertising API**  
- **MySQL** (master + per-tenant databases)  
- **Redis** — Node backend queues only  
- **Stripe** — Node webhooks only  

---

## Missing or Unclear Items

1. **Node `backend/` production deployment** — No Dockerfile, compose service, or CI job; BullMQ automation may not run in documented EC2 Docker production.  
2. **Python scheduler production hosting** — `main_adv_api.py`, `main_sp_api.py`, `main_dp_api.py`, `main_bid_api.py` have no crontab/systemd/compose definitions in this repo (excluding `server/`).  
3. **BullMQ cron timezone** — Daily 04:00/05:00/09:00 and hourly patterns lack `tz` option.  
4. **`schedulerService.registerForUser`** — Never called; onboarding gap risk.  
5. **`report-sync` and `campaign-execution` queues** — No producers in codebase.  
6. **`report_download_financial` Lambda** — Referenced in constants and `main_sp_api`; **handler source not in repository**.  
7. **`report_download_adv_keywords`** — Named in `common_files/python/constants.py`; **no handler file in repository**.  
8. **`report_request` Lambda trigger** — No invoker found in `scripts/schedulers/`.  
9. **`process_adv_logs` Lambda** — `exit()` at start of handler; pipeline disabled.  
10. **`report_download_adv_day_parting`** — AWS function name and trigger unclear; partial scheduler code embedded in handler file.  
11. **EventBridge / API Gateway / SQS / DLQ** — **Not found in repository** for Lambda triggers (schedulers use direct `invoke`).  
12. **CloudWatch alarms / DLQ** — **Not found in repository**.  
13. **`WorkerLock`** — Unused.  
14. **`mail_alert.py`** — Operational schedule not documented in repo.

---

## Final Notes

Bid-Bison currently has **two parallel automation stacks**: a **modern Node + BullMQ + Redis** layer in `backend/` (token refresh, recommendations, dry-run rules, campaign list sync, user migrations, Stripe webhooks) and a **legacy Python scheduler + AWS Lambda** layer in `scripts/` (report downloads, day parting, bid management) that the active terminal session suggests is still run locally via `main_adv_api.py`.

The **documented production Docker path** (`docker-compose.prod.yml`, GitHub Actions, `DEPLOY_EC2_DOCKER.md`) deploys the **PHP `server/` stack only**, which this report intentionally excluded. Operators should treat Node and Python automation as **separate operational concerns**: confirm where the Node API runs, whether Redis is available, and how the four Python scheduler loops are kept alive in production.

Highest-impact clarifications for operations: **deploy Node backend + Redis with a single-instance or leader-election strategy for BullMQ repeat jobs**, **document timezone for daily jobs**, **wire or remove dormant queues (`report-sync`, `campaign-execution`)**, **call `registerForUser` after credential onboarding**, and **document systemd/cron (or equivalent) for Python schedulers and Lambda IAM/triggers** outside this repository.
