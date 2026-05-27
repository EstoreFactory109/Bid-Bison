# User Report Automation DB Flow Report

## Scope

This report is based on **code in `backend/` and `scripts/` only**. Docker files, docker-compose, deployment docs, EC2 guides, and CI/CD are **ignored** for conclusions.

The primary user report download pipeline for Advertising and SP reports is implemented in **Python schedulers + AWS Lambda handlers**, not in the Node backend’s BullMQ workers. The Node backend touches `system_event_processes` for other automation (for example campaign list sync) but does **not** enqueue or process the main advertising report download queue defined in `scripts/schedulers/main_adv_api.py`.

---

## Executive Summary

| Question | Answer (from code) |
|----------|-------------------|
| Does user report automation exist? | **Yes** — long-running Python schedulers poll master/user DBs and invoke Lambda handlers (or local handler via `run_lambda_local.py`). |
| Is backend dev server alone enough for reports? | **No.** `backend/src/server.ts` starts BullMQ jobs (token refresh, recommendations, rule evaluation, campaign sync) but **does not** run `main_adv_api.py` or download advertising reports. |
| Are separate scheduler scripts needed? | **Yes** for report request/download. At minimum `scripts/schedulers/main_adv_api.py` for Advertising reports; `main_sp_api.py` for SP reports; `main_dp_api.py` / `main_bid_api.py` for non-report automation. |
| Are Lambda functions required? | **Yes** for the default path: schedulers call `boto3` `lambda_client.invoke(..., InvocationType='Event')`. Local alternative: `run_lambda_local.py` calls `lambda_handler` in-process (no AWS invoke). |
| How to confirm DB save/download? | Check `system_event_processes.event_status`, `event_details.report_id`, report table row counts, and `users.pending_reports` on master DB (see Verification Queries). |
| Main risks | `update_count` never set `True` in schedulers so **batch `pending_reports` sync at end of scheduler cycle never runs**; events can stay **`IN_PROGRESS`** if Lambda fails; **`pending_reports > 0`** required but **initial increment not in backend/scripts**; advertising scheduler allows **5 async Lambdas per cycle** but only one `IN_PROGRESS` guard per user. |

---

## Automation Entry Points

| Script / Module | Purpose | Long-running or one-shot | Trigger (from code) | User selection | Event selection | Output / side effect |
|-----------------|---------|--------------------------|---------------------|----------------|-----------------|----------------------|
| `scripts/schedulers/main_adv_api.py` | Advertising report pipeline dispatcher | **Infinite loop** (`while True`, sleep 60s) | `python main_adv_api.py` when `__name__ == '__main__'` | `get_users_with_pending_events()` — `pending_reports > 0` AND `user_status = 0`, `ORDER BY updated_at` (`adv_helper.py`) | Up to **5** `PENDING` `Advertising Report` events, `retry_count < 3`, `status = 1`; skip if any `IN_PROGRESS` Advertising Report exists | Sets event `IN_PROGRESS`, async invoke `report_download_adv` Lambda |
| `scripts/schedulers/main_sp_api.py` | SP report dispatcher | Infinite loop, 60s | Manual start | `pending_reports > 0` (no `user_status` filter in `sp_helper.py`) | **1** `PENDING` `SP API Report` per user per cycle | Invoke `report_download_sp` Lambda |
| `scripts/schedulers/main_dp_api.py` | Day-parting execution | Infinite loop, 60s | Manual start | Same as adv (`adv_helper`) | `PENDING`, today’s date, `event_name = 'Day Parting Execution'`, `retry_count < 3`, `status = 1` | Invoke `day_parting` Lambda |
| `scripts/schedulers/main_bid_api.py` | Bid rule execution | Infinite loop, **15s** sleep | Manual start | Same as adv | `SCHEDULED`, `event_name = 'Rule Execution'`, `retry_count < 3`, `status = 1` | Invoke `bid_management` Lambda |
| `scripts/report download/report_download_adv/lambda_function.py` | Download/save Advertising reports | Per invoke (Lambda or local) | Scheduler async invoke or `run_lambda_local.py` | N/A (payload has `user_id`, `system_event_id`) | Reads event by ID from user DB | Amazon Ads API → delete/insert report tables → update `system_event_processes`; may update master `pending_reports` |
| `scripts/report download/report_download_sp/lambda_function.py` | Download/save SP reports | Per invoke | `main_sp_api` invoke | N/A | Event from payload | SP-API download → INSERT into SP report tables → event status |
| `scripts/report download/report_request/lambda_function.py` | Request SP report ID (phase 1) | Per invoke | **Not defined in code** (no scheduler calls this function name) | Single `user_id` + `system_event_id` in event | One event by ID | `request_sp_report_id()` → updates `event_details` / status |
| `scripts/schedulers/run_lambda_local.py` | Local adv pipeline without AWS | Optional loop per user/events | CLI | Same SQL as adv scheduler (or `--user` / `--event`) | Same filters | In-process `lambda_handler` |
| `backend/src/server.ts` + workers | Token refresh, recommendations, rules, campaign sync | Runs with API | `pnpm dev` / `node dist/server.js` | Active users with DB (scheduler service) | BullMQ repeat jobs — **not** advertising report events | Different tables/queues — **not** main report download path |
| `backend/src/workers/report-sync.worker.ts` | Normalize report rows in tenant DB | With API | BullMQ — **no enqueue in code** | N/A | N/A | Would update event if jobs existed — **dormant** |

---

## End-to-End Flow

### Advertising reports (primary path)

1. **Event exists** in tenant DB `system_event_processes` with `event_type = 'Advertising Report'`, `event_status = 'PENDING'`, `status = 1` (enabled flag), and `event_details` JSON (campaign_type, record_type/report_name, optional report_id, dates). **Creation of these rows is not implemented in `backend/` or scheduler code** — only `createEventProcess` is defined in `backend/src/repositories/advertising.repository.ts` with **no callers**; bulk insert template exists in `scripts/BID_Management/query_config.py` for bid flows, not wired in schedulers analyzed here.

2. **Master `users.pending_reports`** must be **> 0** for the user to be picked up (`adv_helper.get_users_with_pending_events`). How `pending_reports` is first incremented when events are created is **not defined in code** in `backend/` or `scripts/schedulers/` (Lambda `report_download_adv` and `report_request` can **decrease/sync** it after processing).

3. **`main_adv_api` cycle** connects to master DB, loads users ordered by **`users.updated_at` ASC** (oldest touch first).

4. For each user, connect to tenant DB (`users.db_name`). If **no** row with `event_type = 'Advertising Report'` AND `event_status = 'IN_PROGRESS'`, select up to **5** pending events: `ORDER BY priority, id ASC`.

5. For each selected event, re-check still `PENDING`, then **`update_record_event_status(..., 'IN_PROGRESS', event_id)`** (`adv_helper.py`).

6. Build payload (DB credentials from env, tokens from `user_credentials`) and **`lambda_client.invoke(FunctionName='report_download_adv', InvocationType='Event', ...)`** — fire-and-forget; scheduler does **not** wait for completion.

7. **`report_download_adv` Lambda** (or local handler): connect tenant DB → create Amazon report if `report_id` empty (set event back to **`PENDING`** with new `report_id` in `event_details`) → poll report status → download gzip/JSON → **`add_data_into_db`** → set `event_status` to **`DONE`**, **`NO_DATA`**, or **`FAILED`** (or **`PENDING`** if Amazon still processing).

8. On completion path, Lambda recalculates pending count in tenant DB (`COUNT` where `event_status IN ('PENDING','IN_PROGRESS')`) and **`update_pending_reports_count`** on master `users` (`helper.py` / end of `lambda_function.py`).

9. Scheduler per user calls **`update_user(master, user_id, 0)`** — sets **`user_status = 0`** and bumps **`updated_at`** (round-robin). Builds `pending_events` count in memory but **`update_pending_events_count` at end of cycle is never called** because **`update_count` stays `False`** in all `main_*.py` schedulers (confirmed: no assignment to `True` anywhere in `scripts/schedulers/`).

### SP reports

Same pattern with `main_sp_api.py`: **1 event per cycle**, invoke `report_download_sp`. IN_PROGRESS guard for SP is **commented out** in `main_sp_api.py`. Financial reports use constant `report_download_financial` in tests — handler source **not in repository**.

---

## User Targeting Logic

**Master database table:** `users` (model in `scripts/schedulers/models.py`, `backend/src/db/schema.ts`).

| Scheduler helper | Filter | Order | Meaning of “next user” |
|------------------|--------|-------|-------------------------|
| `adv_helper.get_users_with_pending_events` (adv, dp, bid) | `pending_reports > 0` AND `user_status = 0` | `ORDER BY users.updated_at` ASC | User least recently touched by `update_user` goes first |
| `sp_helper.get_users_with_pending_events` | `pending_reports > 0` only | No explicit ORDER in SQL | Database default order |

**After processing a user (adv/dp/bid):** `update_user(master_engine, user_record_id, 0)` sets `user_status = 0` and updates `updated_at` to now — user moves to **end** of queue on next cycle.

**Testing mode:** `IS_TESTING = False` in `adv_helper.py`; if set `True`, only `users.id = 2` is selected.

**Columns used:** `id`, `pending_reports`, `db_name`; host/user/password come from environment (`os.environ['host']`, `user`, `password`), not from `users` row (empty strings in SELECT).

---

## Event Processing Logic

**User database table:** `system_event_processes` (tenant DB; schema in `backend/src/migration/user_migrations/system_event_processes.ts`).

### Advertising (`main_adv_api.py`)

| Rule | Value |
|------|--------|
| `event_status` | `PENDING` to select; set `IN_PROGRESS` before invoke |
| `event_type` | `'Advertising Report'` (`constants.ADVERTISING_REPORT`) |
| `retry_count` | `< 3` |
| `status` (column) | `= 1` (active flag, not the same as `event_status`) |
| Order | `priority`, `id ASC` |
| Batch size | `LIMIT 5` |
| In-progress protection | No new batch if any `Advertising Report` has `event_status = 'IN_PROGRESS'` |
| Stuck behavior | If Lambda never finishes, guard blocks all new advertising dispatches for that user until `IN_PROGRESS` cleared manually or Lambda completes |

### SP (`main_sp_api.py`)

| Rule | Value |
|------|--------|
| `event_status` | `PENDING` |
| `event_type` | `'SP API Report'` |
| `retry_count` | `< 3` |
| `status` | `= 1` |
| Limit | **1** per cycle |
| IN_PROGRESS guard | Commented out — multiple IN_PROGRESS SP events possible |

### Day parting (`main_dp_api.py`)

`PENDING`, `DATE(event_date) = CURDATE()`, `event_name = 'Day Parting Execution'`, `retry_count < 3`, `status = 1`.

### Bid management (`main_bid_api.py`)

`event_status = 'SCHEDULED'` (not `PENDING`), `event_name = 'Rule Execution'`, `retry_count < 3`, `status = 1`.

### Status vocabulary (from helpers and types)

`event_status`: `PENDING`, `IN_PROGRESS`, `DONE`, `FAILED`, `NO_DATA`, and comments mention `IN_QUEUE`, `CANCELLED`, `SCHEDULED` (`adv_helper.py`, `backend/src/types/advertising.types.ts`).

`status` (integer column): `0` or `1` — schedulers require **`1`** for processing eligibility (`test_report_creation.py` documents enabling with `UPDATE ... SET status=1`).

---

## Report Request Logic

### Advertising reports

- **Request creation** happens **inside `report_download_adv`** when `report_id` is empty: `build_report_request_body` + `report_obj.post_report()` (`lambda_function.py`). On success, `event_details.report_id` saved and `event_status` set back to **`PENDING`** so scheduler picks it up again for download phase.
- **External API:** Amazon Advertising API via `python-amazon-ad-api` (SP_Report, SB_Report, SD_Report classes).
- **DB before download:** `event_details` JSON updated with `report_id`; `event_status` may be `PENDING` or `IN_PROGRESS` during scheduler/Lambda handoff.

### SP reports

- **Phase 1 (request):** `scripts/report download/report_request/lambda_function.py` — `request_sp_report_id()` for `SP API Report` — stores report ID in `event_details`. **Invoker not found in schedulers.**
- **Phase 2 (download):** `report_download_sp` Lambda — uses `report_id` / `report_document_id` from `event_details`, SP-API `Reports` API.
- **Advertising/Financial/Catalog in report_request:** only sets `status=1` and `updated_at` +7 minutes — does not request report in that handler.

### Bid / day-parting

Not report-download pipelines; they invoke `bid_management` and `day_parting` Lambdas with rule/day-parting payloads (`main_bid_api.py`, `main_dp_api.py`).

### Retry and duplicates

- **Scheduler:** skips events with `retry_count >= 3`.
- **Lambda failure:** may increment `retry_count` and set `FAILED` or return to `PENDING` (advertising: Amazon still processing → `PENDING` without increment in that branch; hard failure increments retry).
- **Duplicate requests:** Advertising — if `report_id` already set, skips create step. **Duplicate downloads:** `add_data_into_db` for many report types **deletes** existing rows for same keys (example: `spCampaigns` deletes by `(report_date, campaign_id)` then `bulk_insert_mappings`) — **replace pattern**, not append-only.
- **Concurrent duplicate dispatch:** Up to 5 events per adv cycle can each get `IN_PROGRESS` + async Lambda — only one “wave” if none already IN_PROGRESS at cycle start; race possible if Lambdas slow and next cycle starts before prior complete.

---

## Report Download and Save Logic

### `report_download_adv` (`scripts/report download/report_download_adv/lambda_function.py`)

| Aspect | Behavior |
|--------|----------|
| Input event | `user_id`, `system_event_id`, DB connection fields, marketplace, OAuth fields, `campaign_type`, `report_name`, `report_id`, `event_date`, `event_details`, `retry_count` |
| Download | Poll report status; `requests.get` on gzip URL or API download helpers |
| Parse | JSON / gzip decompress |
| Tables | Mapped via `campaign_report_mapping` and `add_data_into_db` — examples: `advertising_campaigns_report`, `advertising_keywords_report`, SB/SD tables per `constants.SP_REPORT_TABLES` / SD/SB/SBV maps in `scripts/schedulers/constants.py` |
| Write mode | Delete-then-bulk-insert for many types; SQLAlchemy models in `models.py` |
| Success | `event_status` → `DONE` or `NO_DATA` via `update_system_event_table` |
| Failure | `FAILED`, note/traceback, `retry_count` increased; `log_errors` → `user_system_event_log` |
| Master sync | `get_pending_reports` + `update_pending_reports_count` on master `users` (non-critical try/except) |

### `report_download_sp` (`scripts/report download/report_download_sp/lambda_function.py`)

| Aspect | Behavior |
|--------|----------|
| Input | `credentials_dict`, `event_details` (report_name, report_id, report_document_id), tenant DB fields |
| Download | SP-API report document flow; long jobs **self-invoke** same Lambda (`_make_recursive_call`) |
| Tables | Many — `order_report_data`, `fba_*`, `product_report_data`, etc. (per report_name) |
| Complete | `update_record_event_status` → `DONE` / `FAILED` / intermediate statuses |
| On exception | `update_record_tries` → `PENDING` for retry |

### Node `report-sync` worker

Reads existing rows from `sp_targeting_report`, `sb_campaigns_report`, `sd_campaigns_report` — **does not download from Amazon**. **No job producer in code.**

---

## Database Tables

### Master DB Tables

#### `users`

| Aspect | Detail |
|--------|--------|
| Purpose | Tenant routing, work queue for schedulers |
| Important columns | `id`, `db_name`, `pending_reports`, `user_status`, `updated_at` |
| Read by | All `main_*.py` schedulers, Lambdas (master connection) |
| Written by | `update_user` (touch `user_status`, `updated_at`); `update_pending_events_count` / `update_pending_reports_count` (sync `pending_reports`) — **scheduler batch update broken**; Lambda can sync `pending_reports` |
| Success | `pending_reports` matches tenant count of PENDING+IN_PROGRESS; user processed rotates via `updated_at` |
| Failure | `pending_reports > 0` but no events processed — mismatch; `user_status` not 0 excludes user from adv/dp/bid queue |

#### `rds_credentials` (SP helper only)

Joined in unused `get_all_users` path in `sp_helper.py`; live schedulers use env vars for DB host/user/password.

### User DB Tables

#### `system_event_processes`

| Aspect | Detail |
|--------|--------|
| Purpose | Job queue per tenant for reports, day parting, rules, sync |
| Important columns | `id`, `event_date`, `event_name`, `event_type`, `event_status`, `event_details` (JSON), `priority`, `retry_count`, `marketplace_id`, `status` (0/1 enable), `note`, `execution_time`, timestamps |
| Inserted by | **Not defined in schedulers/backend for advertising reports**; `backend` campaign-sync worker inserts `GET_ALL_CAMPAIGN_LIST` events; BID templates in `query_config.py` |
| Updated by | Schedulers (`IN_PROGRESS`), Lambdas (`DONE`/`FAILED`/`PENDING`/`NO_DATA`), `report_request` |
| Success | `event_status = 'DONE'` and populated report tables |
| Failure | `FAILED`, high `retry_count`, `note` with error, stuck `IN_PROGRESS` |

#### `user_credentials`

Read by `get_user_credentials` for Advertising-API / SP-API per `event_type` and `marketplace_id`. Missing row → scheduler skips invoke (credentials not found).

#### `user_system_event_log`

Error rows from `log_errors()` — `system_event_process_id`, `event_name`, `error_message`.

#### Advertising report tables (examples)

From `scripts/schedulers/constants.py` maps, including:

- `advertising_campaigns_report`, `advertising_keywords_report`, `advertising_ad_group_report`, `advertising_product_report`, `advertising_targets_report`, `advertising_search_term_report`
- `advertising_brands_*`, `advertising_display_*` for SB/SD

**Success:** new rows with recent `created_at` / `updated_at`, linked `system_event_process_id` where column exists.

**Failure:** empty table, event `FAILED` or `NO_DATA`.

#### SP report tables (examples)

From `SP_API_REPORT_TABLES` in constants — `fba_all_order_report_data`, `transaction_report_data`, `fba_manage_inventory`, etc.

---

## Dev Server Running 24x7

### Is running backend dev server alone enough?

**No (confirmed from code).** `backend/src/server.ts` does not import or run `main_adv_api.py`. BullMQ automation is a **different** pipeline.

### Which scripts must run separately?

For **advertising user reports** to flow 24x7:

1. **`python main_adv_api.py`** from `scripts/schedulers/` (infinite 60s loop).
2. **AWS Lambda `report_download_adv` deployed and reachable** with credentials in scheduler `.env`, **unless** using **`python run_lambda_local.py`** instead (in-process handler, still needs MySQL + Amazon API credentials).

Optional:

- `main_sp_api.py` for SP reports.
- `main_dp_api.py` / `main_bid_api.py` only if those event types are used.

### Which scripts loop forever?

`main_adv_api.py`, `main_sp_api.py`, `main_dp_api.py` — `while True` + sleep. `main_bid_api.py` — `while True` + `sleep(15)`.

### Lambda: local vs AWS?

| Mode | Evidence |
|------|----------|
| Default scheduler path | `boto3` async invoke to AWS (`main_adv_api.py`) |
| Local | `run_lambda_local.py` imports `lambda_handler` directly — **no AWS invoke** |

### Required environment / services

From `adv_helper.py` / schedulers: master DB (`user`, `password`, `host`, `port`, `database`), `AWS_ACCESS_KEY`, `AWS_SECRET_KEY`, `REGION_NAME`. Tenant DB uses same host/user/password with `db_name` from `users`.

### What DB rows should change over time?

- Events: `PENDING` → `IN_PROGRESS` → (`DONE` \| `FAILED` \| `NO_DATA` \| back to `PENDING` for report-id or Amazon-pending cases).
- Report tables: row counts grow or replace per date/campaign keys.
- Master `users.updated_at` changes each time user is touched; `pending_reports` should sync when Lambda completes (not reliably from scheduler batch).

### Logs

- Scheduler: `main_adv_api_{date}.log` file (`adv_helper.py` logging config), console cycle prints.
- Lambda: CloudWatch when on AWS; stdout when local.

### How to tell if automation stopped?

- No cycle prints / log growth from `main_adv_api.py`.
- All advertising events remain `PENDING` or stuck `IN_PROGRESS`.
- `users.pending_reports` unchanged while tenant DB still has PENDING events.

---

## Production Behavior From Code Only

| Topic | Finding |
|-------|---------|
| What must run? | **Not defined in code** as a single production entrypoint. Code shows **manual/long-running Python processes** + **deployed AWS Lambdas**. |
| Schedulers started by backend? | **No** — no import or spawn from `backend/`. |
| Lambdas auto-deployed? | **No** — only `deploy_lambda.py` manual update for `report_download_adv`. |
| Production triggers visible | Infinite loops when scripts executed; Lambda **async Event** invocation; no EventBridge/cron definitions in `backend/` or `scripts/schedulers/`. |
| Backend report automation | `report-sync` worker **not wired**; `createEventProcess` **uncalled**. |

**Production behavior for keeping reports flowing: Not defined in code** beyond “operator runs scheduler scripts and Lambdas exist in AWS.”

---

## Verification Queries

Replace placeholders. Use master DB name from your `database` env var.

### Master database

**1. Users waiting to be processed (advertising schedulers)**

```sql
SELECT id, pending_reports, user_status, db_name, updated_at
FROM users
WHERE pending_reports > 0
  AND user_status = 0
ORDER BY updated_at ASC;
```

**2. Same order as `main_adv_api` targeting**

```sql
SELECT id, pending_reports, db_name, updated_at
FROM users
WHERE pending_reports > 0 AND user_status = 0
ORDER BY updated_at ASC;
```

**3. Users whose master `pending_reports` may be wrong**

Run inside **each tenant database** first:

```sql
SELECT COUNT(*) AS tenant_pending
FROM system_event_processes
WHERE event_status IN ('PENDING', 'IN_PROGRESS');
```

Compare to master:

```sql
SELECT id, pending_reports, db_name
FROM users
WHERE pending_reports > 0;
```

Mismatch when `pending_reports` ≠ tenant count (Lambda sync may not have run; scheduler batch sync is broken in code).

**4. Users excluded by `user_status`**

```sql
SELECT id, pending_reports, user_status, db_name
FROM users
WHERE pending_reports > 0 AND user_status <> 0;
```

### User database

Run inside the **user database** (`users.db_name` from master).

**5. Pending advertising events**

```sql
SELECT id, event_date, event_name, event_type, event_status, retry_count, priority, status, marketplace_id
FROM system_event_processes
WHERE event_status = 'PENDING'
  AND event_type = 'Advertising Report'
  AND retry_count < 3
  AND status = 1
ORDER BY priority, id ASC
LIMIT 20;
```

**6. Stuck in progress (blocks new adv batches)**

```sql
SELECT id, event_date, event_name, event_type, event_status, retry_count, updated_at, note
FROM system_event_processes
WHERE event_type = 'Advertising Report'
  AND event_status = 'IN_PROGRESS';
```

**7. Failed events**

```sql
SELECT id, event_date, event_name, event_type, event_status, retry_count, note, updated_at
FROM system_event_processes
WHERE event_status = 'FAILED'
ORDER BY updated_at DESC
LIMIT 50;
```

**8. Retry exhausted**

```sql
SELECT id, event_type, event_status, retry_count, note
FROM system_event_processes
WHERE retry_count >= 3
ORDER BY id DESC;
```

**9. Completed today**

```sql
SELECT id, event_type, event_name, event_status, event_date, execution_time, updated_at
FROM system_event_processes
WHERE event_status = 'DONE'
  AND DATE(event_date) = CURDATE();
```

**10. Advertising events by marketplace (inspect JSON details)**

```sql
SELECT id, marketplace_id, event_status,
       JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.campaign_type')) AS campaign_type,
       JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.record_type')) AS report_name,
       JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) AS report_id
FROM system_event_processes
WHERE event_type = 'Advertising Report'
ORDER BY id DESC
LIMIT 50;
```

**11. Recent saved report data (example: SP campaigns report)**

```sql
SELECT COUNT(*) AS rows, MAX(updated_at) AS last_updated
FROM advertising_campaigns_report
WHERE system_event_process_id = :event_id;
```

Adjust table name using `scripts/schedulers/constants.py` `SP_REPORT_TABLES` / SB / SD maps for other `report_name` values.

**12. Error log for an event**

```sql
SELECT * FROM user_system_event_log
WHERE system_event_process_id = :event_id
ORDER BY created_at DESC;
```

---

## Failure Scenarios and DB Symptoms

| Failure scenario | Likely DB symptom | Where to check | Status/count changes | Confidence |
|------------------|-------------------|----------------|----------------------|------------|
| Scheduler not running | Events stay `PENDING`, no new `IN_PROGRESS` | Tenant `system_event_processes` | No change | High |
| `pending_reports = 0` on master | User never selected | Master `users` | Events pending in tenant but user skipped | High |
| `user_status <> 0` | User skipped by adv/dp/bid | Master `users` | Same | High |
| Stuck `IN_PROGRESS` | No new adv events dispatched | Tenant events | One row `IN_PROGRESS` for long time | High |
| `retry_count >= 3` | Event never selected | Tenant events | `retry_count` 3+ | High |
| Missing credentials | Event set `IN_PROGRESS` then Lambda fails or scheduler never invokes | Tenant `user_credentials` | `IN_PROGRESS` or `FAILED` | High |
| Missing AWS env | Scheduler crashes on boto3 | Logs / no `IN_PROGRESS` | — | High |
| Empty `report_id` + create fails | `FAILED`, retry incremented | `event_details`, `event_status` | `FAILED` | High |
| Amazon report not ready | `PENDING` again, same `report_id` | `event_status`, `event_details` | Back to `PENDING` | High |
| Lambda timeout/crash | `IN_PROGRESS` stuck | Tenant events | No `DONE` | High |
| Scheduler `update_count` bug | `pending_reports` out of sync | Master vs tenant COUNT | Scheduler never batch-updates master | High (code) |
| `status = 0` on event | Event invisible to scheduler | `system_event_processes.status` | Stays `PENDING` | High |
| DB insert error | `FAILED` + `note`, `user_system_event_log` | Event + log table | `FAILED` | Medium |
| Duplicate partial data | Odd row counts after delete/insert failure | Report tables | Mixed old/new | Medium |
| Backend dev only | No report progress | — | Only unrelated BullMQ effects | High |

---

## Final Conclusion

### If dev scripts run 24x7, will reports continue to be requested, downloaded, and saved?

**Yes, in principle — if all of the following are true (confirmed from code):**

1. **`main_adv_api.py` (and/or `main_sp_api.py`) is running continuously** — the Node backend dev server does not substitute for this.
2. **Master `users.pending_reports > 0`** and **`user_status = 0`** for users you expect to process.
3. **Tenant events exist** with `event_type` appropriate to the scheduler, `event_status = 'PENDING'`, **`status = 1`**, **`retry_count < 3`**.
4. **Valid `user_credentials`** for the marketplace and API type.
5. **Either AWS Lambda is deployed and invoked** (`report_download_adv` / `report_download_sp`) **or** you use **`run_lambda_local.py`** for local handler execution.
6. **Amazon returns report data** — otherwise code sets `PENDING` (retry) or `NO_DATA` / `FAILED`.

Under those conditions, the code path is: scheduler marks **`IN_PROGRESS`** → downloader Lambda runs → **`add_data_into_db`** writes report tables → event becomes **`DONE`** (or other terminal status) → Lambda may refresh master **`pending_reports`**.

### What must be true?

- Long-running scheduler process, not just API server.
- MySQL master + tenant connectivity.
- AWS credentials for default path.
- Events pre-created with correct flags — **creation step not in `backend/` or scheduler code analyzed**.

### What is missing or unclear code-wise for production?

- **Production process supervisor** for schedulers: **Not defined in code**.
- **Initial `pending_reports` increment** when scheduling reports: **Not defined in code** in `backend/` or `scripts/schedulers/`.
- **Scheduler master `pending_reports` batch sync**: code present but **`update_count` never True** — likely bug; rely on Lambda-side sync instead.
- **Report event creation** for normal advertising downloads: **Not defined in code** outside excluded areas / bid templates.
- **`report_request` Lambda trigger**: **Not defined in code**.
- **Financial report Lambda handler**: **Not in repository**.
- **Node backend** does not participate in the main user report download loop.

**Operational answer:** Running **`main_adv_api.py` 24x7 with working Lambda (or `run_lambda_local.py`)** is what the code implements for continuous advertising report download and DB storage. Running **`pnpm dev` in `backend/` alone is not enough** for that pipeline, though it runs separate automation that does not replace this flow.
