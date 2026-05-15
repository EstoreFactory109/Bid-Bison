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

config = Config(read_timeout=900)

lambda_client = boto3.client('lambda',
                             aws_access_key_id=os.environ['AWS_ACCESS_KEY'],
                             aws_secret_access_key=os.environ['AWS_SECRET_KEY'],
                             region_name=os.environ['REGION_NAME'],
                             config=config)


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

            while True:
                # Only dispatch if no IN_PROGRESS advertising report
                in_progress = user_engine.execute(text(f"""
                    SELECT id FROM system_event_processes
                    WHERE event_type = '{constants.ADVERTISING_REPORT}'
                    AND event_status = 'IN_PROGRESS'
                """)).fetchone()

                if in_progress:
                    print(f"Event {in_progress[0]} still IN_PROGRESS, waiting 10s...")
                    time.sleep(10)
                    continue

                event = user_engine.execute(text(f"""
                    SELECT id, event_date, event_name, event_type, event_details,
                           retry_count, marketplace, marketplace_id
                    FROM system_event_processes
                    WHERE event_status = 'PENDING'
                    AND event_type = '{constants.ADVERTISING_REPORT}'
                    AND retry_count < 3
                    AND status = 1
                    ORDER BY priority, id ASC
                    LIMIT 1
                """)).fetchone()

                if not event:
                    print("No more PENDING advertising events for this user.")
                    break

                event_id, event_date, event_name, event_type, event_details, \
                    retry_count, marketplace_name, marketplace_id = event

                if event_details:
                    event_details = json.loads(event_details)

                update_record_event_status(user_engine, 'IN_PROGRESS', event_id)
                print(f"event_id={event_id}, event_name={event_name}, marketplace={marketplace_name}")

                lambda_payload = {
                    "event_date": str(event_date),
                    "user_id": user_record_id,
                    "system_event_id": event_id,
                    "username": os.environ.get("user"),
                    "password": os.environ.get("password"),
                    "host": os.environ.get("host"),
                    "port": 3306,
                    "db_name": db_name,
                    "marketplace_id": marketplace_id,
                    "marketplace_name": marketplace_name,
                    "event_details": event_details,
                    "event_name": event_name,
                    "retry_count": retry_count
                }

                credentials = get_user_credentials(user_engine, event_type, marketplace_id)

                if credentials:
                    cred_id, refresh_token, client_id, client_secret, profile_id, access_token, region = credentials

                    campaign_type = event_details.get('campaign_type', "")
                    report_name = event_details.get('record_type', "")
                    report_id = event_details.get('report_id', "")
                    is_search_term = event_details.get('is_search_term')

                    if is_search_term:
                        report_name = 'search_term'

                    lambda_payload['client_id'] = client_id
                    lambda_payload['client_secret'] = client_secret
                    lambda_payload['profile_id'] = profile_id
                    lambda_payload['refresh_token'] = refresh_token
                    lambda_payload['campaign_type'] = campaign_type
                    lambda_payload['report_name'] = report_name
                    lambda_payload['report_id'] = report_id

                    print(f"Invoking Lambda for event_id={event_id}, report={report_name}, campaign={campaign_type}")
                    lambda_client.invoke(
                        FunctionName=constants.ADVERTISING_REPORT_DOWNLOAD_LAMBDA,
                        InvocationType='Event',
                        Payload=json.dumps(lambda_payload)
                    )
                    print(f"Lambda invoked. Sleeping 5s before next event...")
                    time.sleep(5)
                else:
                    print(f"No credentials found for event_id={event_id}, skipping.")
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
