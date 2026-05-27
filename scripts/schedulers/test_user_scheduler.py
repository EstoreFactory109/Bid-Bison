import os
import json
import boto3
import constants
import time
from datetime import datetime
from botocore.config import Config
from contextlib import suppress
from adv_helper import *
import traceback

# ─── Change this to target a specific user ───────────────────────────────────
TARGET_USER_ID = 181
# ─────────────────────────────────────────────────────────────────────────────

# Seconds to wait after Phase 1 (report created) before re-dispatching for Phase 2.
# Amazon typically prepares reports within 1-5 minutes.
PHASE2_DELAY = 180

TERMINAL_STATUSES = {'DONE', 'FAILED', 'CANCELLED', 'NO_DATA'}

config = Config(read_timeout=900)

lambda_client = boto3.client('lambda',
                             aws_access_key_id=os.environ['AWS_ACCESS_KEY'],
                             aws_secret_access_key=os.environ['AWS_SECRET_KEY'],
                             region_name=os.environ['REGION_NAME'],
                             config=config)


def wait_for_event(user_engine, event_id):
    """Poll until event leaves IN_PROGRESS. Returns final status string."""
    for _ in range(120):  # up to 20 min
        row = user_engine.execute(text(
            f"SELECT event_status FROM system_event_processes WHERE id = {event_id}"
        )).fetchone()
        status = row[0] if row else 'N/A'
        if status != 'IN_PROGRESS':
            return status
        print(f"  event_id={event_id} still IN_PROGRESS, waiting 10s...")
        time.sleep(10)
    return 'IN_PROGRESS'  # timed out


def start_process():
    event_id = None
    user_engine = None
    master_engine = None

    try:
        log_prefix = f"{datetime.now().strftime('%Y_%m_%d_%H_%M_%S')} |"
        print(f"{log_prefix} Starting test scheduler for user_id: {TARGET_USER_ID}")

        master_engine = connect_to_db()

        users = master_engine.execute(text(f"""
            SELECT id, pending_reports, db_name, '' as host, '' as username, '' as password
            FROM users
            WHERE id = {TARGET_USER_ID}
        """)).fetchall()

        if not users:
            print(f"No user found with id={TARGET_USER_ID}")
            return

        for user_record_id, pending_reports, db_name, host, username, password in users:
            print(f"Processing user_id={user_record_id}, db={db_name}, pending_reports={pending_reports}")

            user_engine = connect_to_db(username, password, host, '3306', db_name)
            print("User DB connected")

            # completed_events: truly done — never re-dispatch
            # dispatched_at: event_id -> timestamp of last dispatch (for Phase 1 → Phase 2 delay)
            completed_events = set()
            dispatched_at = {}

            while True:
                now = time.time()

                # Events dispatched less than PHASE2_DELAY seconds ago — still waiting for Amazon
                waiting_ids = {
                    eid for eid, ts in dispatched_at.items()
                    if now - ts < PHASE2_DELAY
                } - completed_events

                skip_ids = completed_events | waiting_ids
                exclude_sql = f"AND id NOT IN ({','.join(str(e) for e in skip_ids)})" if skip_ids else ""

                event = user_engine.execute(text(f"""
                    SELECT id, event_date, event_name, event_type, event_details,
                           retry_count, marketplace, marketplace_id
                    FROM system_event_processes
                    WHERE event_status = 'PENDING'
                    AND event_type = '{constants.ADVERTISING_REPORT}'
                    AND retry_count < 3
                    AND status = 1
                    {exclude_sql}
                    ORDER BY priority, id ASC
                    LIMIT 1
                """)).fetchone()

                if not event:
                    if waiting_ids:
                        # Still have events waiting for Amazon to prepare reports — sleep until soonest one is ready
                        min_wait = int(PHASE2_DELAY - min(now - dispatched_at[eid] for eid in waiting_ids))
                        min_wait = max(10, min_wait)
                        print(f"{len(waiting_ids)} event(s) waiting for Amazon report — sleeping {min_wait}s...")
                        time.sleep(min_wait)
                        continue
                    print("No more PENDING advertising events for this user.")
                    break

                event_id, event_date, event_name, event_type, event_details, \
                    retry_count, marketplace_name, marketplace_id = event

                if event_details:
                    event_details = json.loads(event_details)

                update_record_event_status(user_engine, 'IN_PROGRESS', event_id)
                report_id = event_details.get('report_id', '') if isinstance(event_details, dict) else ''
                phase = "Phase 2 (download)" if report_id else "Phase 1 (create report)"
                print(f"event_id={event_id}, {phase}, event_name={event_name}, marketplace={marketplace_name}")

                credentials = get_user_credentials(user_engine, event_type, marketplace_id)

                if credentials:
                    cred_id, refresh_token, client_id, client_secret, profile_id, access_token, region = credentials

                    campaign_type = event_details.get('campaign_type', '') if isinstance(event_details, dict) else ''
                    report_name = event_details.get('record_type', '') if isinstance(event_details, dict) else ''
                    is_search_term = event_details.get('is_search_term') if isinstance(event_details, dict) else None

                    if is_search_term:
                        report_name = 'search_term'

                    lambda_payload = {
                        "event_date":       str(event_date),
                        "user_id":          user_record_id,
                        "system_event_id":  event_id,
                        "username":         os.environ.get("DB_USER"),
                        "password":         os.environ.get("DB_PASSWORD"),
                        "host":             os.environ.get("DB_HOST"),
                        "port":             3306,
                        "db_name":          db_name,
                        "marketplace_id":   marketplace_id,
                        "marketplace_name": marketplace_name,
                        "event_details":    event_details,
                        "event_name":       event_name,
                        "retry_count":      retry_count,
                        "client_id":        client_id,
                        "client_secret":    client_secret,
                        "profile_id":       profile_id,
                        "refresh_token":    refresh_token,
                        "campaign_type":    campaign_type,
                        "report_name":      report_name,
                        "report_id":        report_id,
                    }

                    print(f"Invoking Lambda for event_id={event_id}, report={report_name}, campaign={campaign_type}")
                    lambda_client.invoke(
                        FunctionName=constants.ADVERTISING_REPORT_DOWNLOAD_LAMBDA,
                        InvocationType='Event',
                        Payload=json.dumps(lambda_payload)
                    )
                    dispatched_at[event_id] = time.time()

                    print(f"Lambda invoked. Waiting for event_id={event_id} to finish...")
                    time.sleep(10)
                    final_status = wait_for_event(user_engine, event_id)
                    print(f"  event_id={event_id} done, status={final_status}")

                    if final_status in TERMINAL_STATUSES:
                        completed_events.add(event_id)
                    # If PENDING → Phase 1 just completed; dispatched_at tracks the delay for Phase 2
                else:
                    print(f"No credentials found for event_id={event_id}, skipping.")
                    completed_events.add(event_id)
                    update_record_event_status(user_engine, 'FAILED', event_id)

            pending_left = get_pending_reports(user_engine)
            print(f"Done. Pending events remaining: {pending_left}")

            master_engine.execute(text(f"""
                UPDATE users SET pending_reports = {pending_left},
                updated_at = {datetime.now().timestamp()} WHERE id = {user_record_id}
            """))

            user_engine.dispose()

        master_engine.dispose()
        print("Test scheduler finished.")

    except Exception as e:
        traceback.print_exc()
        print(f"Exception: {e}")
        with suppress(Exception):
            if event_id and user_engine:
                update_record_event_status(user_engine, 'FAILED', event_id)
                log_errors(user_engine, event_id, 'test_scheduler', str(e))
            if user_engine:
                user_engine.dispose()
            if master_engine:
                master_engine.dispose()


if __name__ == '__main__':
    start_process()
