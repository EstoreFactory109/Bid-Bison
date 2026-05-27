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

# Event types this scheduler handles
SP_EVENT_TYPES = (constants.SP_REPORT, constants.FINANCIAL_REPORT, constants.CATALOG_REPORT)

LAMBDA_MAP = {
    constants.SP_REPORT:        constants.SP_REPORT_DOWNLOAD_LAMBDA,
    constants.FINANCIAL_REPORT: constants.FINANCIAL_REPORT_DOWNLOAD_LAMBDA,
    constants.CATALOG_REPORT:   constants.SP_REPORT_DOWNLOAD_LAMBDA,
}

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
        print(f"{log_prefix} Starting SP/Financial test scheduler for user_id: {TARGET_USER_ID}")

        master_engine = connect_to_db()

        users = master_engine.execute(text(f"""
            SELECT id, pending_reports, db_name, '' as host, '' as username, '' as password
            FROM users
            WHERE id = {TARGET_USER_ID}
        """)).fetchall()

        if not users:
            print(f"No user found with id={TARGET_USER_ID}")
            return

        event_types_sql = ", ".join(f"'{t}'" for t in SP_EVENT_TYPES)

        for user_record_id, pending_reports, db_name, host, username, password in users:
            print(f"Processing user_id={user_record_id}, db={db_name}, pending_reports={pending_reports}")

            user_engine = connect_to_db(username, password, host, '3306', db_name)
            print("User DB connected")

            # SP reports are single-phase — once dispatched, wait for DONE/FAILED
            completed_events = set()

            while True:
                exclude_sql = f"AND id NOT IN ({','.join(str(e) for e in completed_events)})" if completed_events else ""

                event = user_engine.execute(text(f"""
                    SELECT id, event_date, event_name, event_type, event_details,
                           retry_count, marketplace, marketplace_id
                    FROM system_event_processes
                    WHERE event_status = 'PENDING'
                    AND event_type IN ({event_types_sql})
                    AND retry_count < 3
                    AND status = 1
                    {exclude_sql}
                    ORDER BY priority, id ASC
                    LIMIT 1
                """)).fetchone()

                if not event:
                    print("No more PENDING SP/Financial/Catalog events for this user.")
                    break

                event_id, event_date, event_name, event_type, event_details, \
                    retry_count, marketplace_name, marketplace_id = event

                if event_details:
                    event_details = json.loads(event_details)

                update_record_event_status(user_engine, 'IN_PROGRESS', event_id)
                print(f"event_id={event_id}, event_type={event_type}, event_name={event_name}, marketplace={marketplace_name}")

                credentials = get_user_credentials(user_engine, event_type, marketplace_id)

                if not credentials:
                    print(f"No credentials found for event_id={event_id} (type={event_type}), skipping.")
                    completed_events.add(event_id)
                    update_record_event_status(user_engine, 'FAILED', event_id)
                    continue

                cred_id, refresh_token, client_id, client_secret, secret_key, access_key, role_arn = credentials

                credentials_dict = {
                    'refresh_token':     refresh_token,
                    'lwa_app_id':        client_id,
                    'lwa_client_secret': client_secret,
                    'aws_secret_key':    secret_key,
                    'aws_access_key':    access_key,
                    'role_arn':          role_arn,
                }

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
                    "credentials_dict": credentials_dict,
                }

                target_lambda = LAMBDA_MAP.get(event_type, constants.SP_REPORT_DOWNLOAD_LAMBDA)
                print(f"Invoking Lambda '{target_lambda}' for event_id={event_id}, type={event_type}")
                lambda_client.invoke(
                    FunctionName=target_lambda,
                    InvocationType='Event',
                    Payload=json.dumps(lambda_payload)
                )

                print(f"Lambda invoked. Waiting for event_id={event_id} to finish...")
                time.sleep(10)
                final_status = wait_for_event(user_engine, event_id)
                print(f"  event_id={event_id} done, status={final_status}")

                # SP reports are single-phase — mark done regardless of terminal or PENDING
                # (PENDING here means Lambda failed, will be retried on next run)
                completed_events.add(event_id)

            pending_left = get_pending_reports(user_engine)
            print(f"Done. Pending events remaining: {pending_left}")

            master_engine.execute(text(f"""
                UPDATE users SET pending_reports = {pending_left},
                updated_at = {datetime.now().timestamp()} WHERE id = {user_record_id}
            """))

            user_engine.dispose()

        master_engine.dispose()
        print("SP/Financial test scheduler finished.")

    except Exception as e:
        traceback.print_exc()
        print(f"Exception: {e}")
        with suppress(Exception):
            if event_id and user_engine:
                update_record_event_status(user_engine, 'FAILED', event_id)
                log_errors(user_engine, event_id, 'test_sp_scheduler', str(e))
            if user_engine:
                user_engine.dispose()
            if master_engine:
                master_engine.dispose()


if __name__ == '__main__':
    start_process()
