import os
import json
import boto3
import time
from datetime import datetime
from botocore.config import Config
from contextlib import suppress
from adv_helper import *
import traceback


config = Config(read_timeout=900)

lambda_client = boto3.client('lambda',
                             aws_access_key_id=os.environ['AWS_ACCESS_KEY'],
                             aws_secret_access_key=os.environ['AWS_SECRET_KEY'],
                             region_name=os.environ['REGION_NAME'],
                             config=config)

print("lambda_client--- : ", lambda_client)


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
        log_prefix = f"{datetime.now().strftime('%Y_%m_%d_%H_%M_%S')} |"
        print("Process started")

        master_engine = connect_to_db()
        users = get_users_with_pending_events(master_engine)
        print("users", users)
        if users:
            logging.info(f"{log_prefix} Users with pending reports found: {users}")
            print("Users with pending reports found: %s", users)
            for user_record_id, pending_reports, db_name, host, username, password in users:
                logging.info(f"{log_prefix} user_id: {user_record_id}")
                user_engine = None
                try:
                    temp = {}

                    user_engine = connect_to_db(username, password, host, '3306', db_name)
                    logging.info(f"{log_prefix} User DB connected")
                    print("User DB connected")

                    # ── Watchdog: reset Day Parting events stuck IN_PROGRESS > 30 min ──
                    reset_stuck_events(user_engine, event_name='Day Parting Execution')

                    event_sql, events = '', None

                    event_sql = f"""
                        SELECT id, event_date, event_name, event_type, event_details, retry_count, marketplace, marketplace_id
                        FROM system_event_processes
                        WHERE event_status='PENDING' AND DATE(event_date) = CURDATE() AND event_name='Day Parting Execution' AND retry_count<3 AND status=1
                        ORDER BY priority, id ASC
                    """

                    logging.info(event_sql)
                    print(event_sql)

                    if event_sql:
                        events = user_engine.execute(event_sql).fetchall()

                    if events:
                        logging.info(f"{log_prefix} User events found")
                        print("User events found")
                        for event_id, event_date, event_name, event_type, event_details, retry_count, \
                                marketplace_name, marketplace_id in events:

                            if event_details:
                                event_details = json.loads(event_details)

                            update_record_event_status(user_engine, 'IN_PROGRESS', event_id)
                            logging.info("event_id: %s", event_id)
                            print("event_id: %s", event_id)

                            lambda_payload = {
                                "system_event_id": event_id,
                                "user_id": str(user_record_id),
                                "user_db_details": {
                                    "host": os.environ.get("DB_HOST"),
                                    "user": os.environ.get("DB_USER"),
                                    "password": os.environ.get("DB_PASSWORD"),
                                    "database": db_name
                                },
                                "event_id": event_id,
                                "event_date": str(event_date),
                                "event_name": event_name,
                                "event_details": event_details,
                                "user_ad_details": {
                                    "refresh_token": "",
                                    "client_id": "",
                                    "client_secret": "",
                                    "profile_id": ""
                                }
                            }

                            credentials = get_user_credentials(user_engine, event_type, marketplace_id)

                            print("cred", credentials, event_type)
                            if credentials:
                                logging.info("User credentials found")
                                print("User credentials found")
                                cred_id, refresh_token, client_id, client_secret, profile_id, access_token, \
                                    region = credentials

                                lambda_payload['user_ad_details']['refresh_token'] = refresh_token
                                lambda_payload['user_ad_details']['client_id'] = client_id
                                lambda_payload['user_ad_details']['client_secret'] = client_secret
                                lambda_payload['user_ad_details']['profile_id'] = profile_id

                                logging.info(f"{log_prefix} lambda_payload")
                                print("lambda_payload", lambda_payload)
                                lambda_client.invoke(FunctionName='day_parting',
                                                     InvocationType='Event',
                                                     Payload=json.dumps(lambda_payload))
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
                logging.info("Updating pending report count: %s", user_pending_events_list)
                print("Updating pending report count: %s", user_pending_events_list)
                update_pending_events_count(master_engine, user_pending_events_list)
        else:
            logging.info("No user with pending reports found")
            logging.info("No user with pending reports found")
            time.sleep(30)

        logging.info(str(datetime.now()))
        print(str(datetime.now()))
    except Exception as e:
        traceback.print_exc()
        logging.info(f"{log_prefix} Exception occurred in start_process function: {e}")
        print("Exception occurred in start_process function: ", e)
        with suppress(Exception):
            update_user(master_engine, user_record_id, 0)
            update_pending_events_count(master_engine, user_pending_events_list)
            master_engine.dispose()
            if event_id:
                update_record_event_status(user_engine, 'FAILED', event_id, str(e))
                log_errors(user_engine, event_id, 'main_function', str(e))
            user_engine.dispose()
            logging.info("Closed all the connections")
    finally:
        # user_engine is already disposed inside the per-user inner finally block.
        # Only dispose master_engine here; guard with suppress so a missing
        # variable (e.g. connect_to_db() returned False) never masks the real error.
        with suppress(Exception):
            if master_engine:
                master_engine.dispose()


if __name__ == '__main__':
    import signal
    import sys

    def _handle_signal(sig, frame):
        print(f"\n[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] Shutdown signal received — exiting cleanly.")
        sys.exit(0)

    signal.signal(signal.SIGINT,  _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    # Day-parting is time-sensitive (bid changes need to fire on schedule)
    # 60s sleep is safe — query only matches today's PENDING events
    CYCLE_SLEEP = 60

    cycle = 0
    print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] Scheduler started (cycle interval: {CYCLE_SLEEP}s)")

    while True:
        cycle += 1
        print(f"\n{'─' * 55}")
        print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}]  CYCLE #{cycle}  (main_dp_api)")
        print(f"{'─' * 55}")
        try:
            start_process()
        except Exception as e:
            traceback.print_exc()
            print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] Unhandled error in cycle #{cycle}: {e}")
        print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] Cycle #{cycle} done — sleeping {CYCLE_SLEEP}s ...")
        time.sleep(CYCLE_SLEEP)
