"""
    This file fetches the user logs and calls the lambda function (Only for SP and Financial APIs)
"""
import os
import boto3
import time
from botocore.config import Config
from contextlib import suppress
from datetime import date, timedelta, datetime
from sp_helper import *
import traceback

# logging.basicConfig(level=logging.INFO,
#                     filename='logs/main_sp_api_{}.log'.format(date.today()),
#                     filemode='a',
#                     format='%(asctime)s - %(levelname)s - %(message)s')

config = Config(read_timeout=900)

lambda_client = boto3.client('lambda',
                             aws_access_key_id=os.environ['AWS_ACCESS_KEY'],
                             aws_secret_access_key=os.environ['AWS_SECRET_KEY'],
                             region_name=os.environ['REGION_NAME'],
                             config=config)


def start_process():
    """
        This is the main function which calls the AWS Lambda function and executes all the processes and fetches the
        report data and saves into the db
        If is_cron argument is passed then this function will execute as a cron otherwise, as a standalone script.

        Returns:
            Nothing
    """

    try:
        user_pending_events_list = []
        logging.info("Process started")
        print("Process started", datetime.now().strftime("%Y-%m-%d %H:%M:%S"))

        master_engine = connect_to_db()
        print("master engine", master_engine)
        users = get_users_with_pending_events(master_engine)
        print("users", users)

        if users:
            logging.info("Users with pending reports found: %s", users)
            print("Users with pending reports found: %s", users)
            for user_record_id, pending_reports, db_name, host, username, password, updated_at in users:
                logging.info("user_id: %s", user_record_id)
                print("user_id: %s", user_record_id)
                user_engine = None
                try:
                    temp = {}

                    user_engine = connect_to_db(username, password, host, 3306, db_name)
                    logging.info("User DB connected")
                    print("User DB connected")

                    # ── Watchdog: reset SP events stuck IN_PROGRESS > 30 min ──────────
                    reset_stuck_sp_events(user_engine)

                    event_sql, events = '', None
                    if not IS_TESTING:
                        # ── IN_PROGRESS guard (restored): skip this user if an SP event
                        # is already being processed to prevent concurrent Lambda races
                        # and duplicate delete-then-insert writes on SP report tables.
                        in_progress_count = user_engine.execute(f"""
                            SELECT COUNT(id) FROM system_event_processes
                            WHERE event_type='{constants.SP_REPORT}'
                              AND event_status='IN_PROGRESS'
                        """).fetchone()[0]

                        if not in_progress_count:
                            event_sql = f"""SELECT id, event_date, event_name, event_type, event_details, retry_count,
                                marketplace, marketplace_id FROM system_event_processes WHERE event_status='PENDING' AND
                                event_type='{constants.SP_REPORT}' AND retry_count<3 AND status=1 ORDER BY priority,
                                id ASC LIMIT 1"""
                        else:
                            logging.info("SP event already IN_PROGRESS for user %s — skipping", user_record_id)
                            print(f"SP event already IN_PROGRESS for user {user_record_id} — skipping")
                    else:
                        event_sql = f"""SELECT id, event_date, event_name, event_type, event_details, retry_count,
                        marketplace, marketplace_id FROM system_event_processes WHERE id=2"""

                    logging.info(event_sql)

                    if event_sql:
                        events = user_engine.execute(event_sql).fetchall()

                    print("event_sql  ------ : ", event_sql)
                    if events:
                        logging.info("User events found")
                        print("User events found")
                        for event_id, event_date, event_name, event_type, event_details, retry_count, \
                                marketplace_name, marketplace_id in events:
                            event_details = json.loads(event_details)

                            update_record_event_status(user_engine, 'IN_PROGRESS', event_id)
                            logging.info("event_id: %s", event_id)
                            print("event_id: %s", event_id)

                            credentials = get_user_credentials(user_engine, event_type, marketplace_id)
                            if credentials:
                                logging.info("User credentials found")
                                print("User credentials found")
                                cred_id, refresh_token, client_id, client_secret, secret_key, access_key, \
                                    role_arn = credentials

                                credentials_dict = {'refresh_token': refresh_token,
                                                    'lwa_app_id': client_id,
                                                    'lwa_client_secret': client_secret,
                                                    'aws_secret_key': secret_key,
                                                    'aws_access_key': access_key,
                                                    'role_arn': role_arn}

                                lambda_payload = {"event_date": str(event_date),
                                                  "user_id": user_record_id,
                                                  "system_event_id": event_id,
                                                  "username": os.environ.get("DB_USER"),
                                                  "password": os.environ.get("DB_PASSWORD"),
                                                  "host": os.environ.get("DB_HOST"),
                                                  "port": 3306,
                                                  "db_name": db_name,
                                                  "marketplace_id": marketplace_id,
                                                  "marketplace_name": marketplace_name,
                                                  "event_details": event_details,
                                                  "event_name": event_name,
                                                  "retry_count": retry_count,
                                                  "credentials_dict": credentials_dict}

                                print("lambda_payload----: ", lambda_payload)
                                logging.info('lambda_payload----: %s', lambda_payload)

                                # ── Phase routing ────────────────────────────────────────
                                # Phase 1: no report_id yet → call report_request Lambda to
                                #          obtain the SP report ID from Amazon and store it
                                #          in event_details.  Phase 1 sets event back to
                                #          PENDING so next cycle picks it up as Phase 2.
                                # Phase 2: report_id exists → download the completed report.
                                report_id = event_details.get('report_id') or event_details.get('report_document_id')
                                if not report_id:
                                    logging.info("No report_id — invoking Phase 1 (report_request)")
                                    print("No report_id — invoking Phase 1 (report_request)")
                                    lambda_client.invoke(
                                        FunctionName=constants.SP_REPORT_REQUEST_LAMBDA,
                                        InvocationType='Event',
                                        Payload=json.dumps(lambda_payload),
                                    )
                                else:
                                    logging.info("report_id present — invoking Phase 2 (report_download_sp)")
                                    print("report_id present — invoking Phase 2 (report_download_sp)")
                                    lambda_client.invoke(
                                        FunctionName=constants.SP_REPORT_DOWNLOAD_LAMBDA,
                                        InvocationType='Event',
                                        Payload=json.dumps(lambda_payload),
                                    )
                            else:
                                logging.info("User credentials not found")
                                print("User credentials not found")
                    else:
                        logging.info("No pending user events found")
                        print("No pending user events found")
                        time.sleep(2)

                    temp['record_id'] = user_record_id
                    temp['pending_events'] = get_pending_reports(user_engine)
                    user_pending_events_list.append(temp)

                    update_user(master_engine, user_record_id, 0)

                except Exception as user_err:
                    traceback.print_exc()
                    print(f"[SKIP] user_id={user_record_id} db={db_name} — {user_err}")
                    logging.warning("Skipping user %s (%s): %s", user_record_id, db_name, user_err)
                finally:
                    if user_engine:
                        user_engine.dispose()
                    time.sleep(2)

            # Always sync pending_reports on master DB after processing each cycle.
            # (Previously gated on `update_count` which was never set True — bug fixed.)
            if user_pending_events_list:
                print("Updating pending report count: %s", user_pending_events_list)
                update_pending_events_count(master_engine, user_pending_events_list)
        else:
            print("No user with pending reports found")
            time.sleep(5)
        print(datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
    except Exception as e:
        traceback.print_exc()
        print("Exception occurred in start_process function: ", e)
        with suppress(Exception):
            update_pending_events_count(master_engine, user_pending_events_list)
            master_engine.dispose()
            if event_id:
                update_record_event_status(user_engine, 'FAILED', event_id)
                log_errors(user_engine, event_id, 'main_sp_api', str(e))
            user_engine.dispose()
            print("Closed all the connections")


if __name__ == '__main__':
    import signal
    import sys

    def _handle_signal(sig, frame):
        print(f"\n[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] Shutdown signal received — exiting cleanly.")
        sys.exit(0)

    signal.signal(signal.SIGINT,  _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    CYCLE_SLEEP = 60  # seconds — lower = drains backlog faster

    cycle = 0
    print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] Scheduler started (cycle interval: {CYCLE_SLEEP}s)")

    while True:
        cycle += 1
        print(f"\n{'─' * 55}")
        print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}]  CYCLE #{cycle}  (main_sp_api)")
        print(f"{'─' * 55}")
        try:
            start_process()
        except Exception as e:
            traceback.print_exc()
            print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] Unhandled error in cycle #{cycle}: {e}")
        print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] Cycle #{cycle} done — sleeping {CYCLE_SLEEP}s ...")
        time.sleep(CYCLE_SLEEP)
