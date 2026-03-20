import os
import json
import boto3
import constants
import time
from datetime import datetime
from botocore.config import Config
from contextlib import suppress
from datetime import date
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
        user_pending_events_list, update_count = [], False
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
                temp = {}

                user_engine = connect_to_db(username, password, host, '3306', db_name)
                logging.info(f"{log_prefix} User DB connected")
                print("User DB connected")

                event_sql, events = '', None
                if not IS_TESTING:
                    if user_engine.execute(f"""SELECT id from system_event_processes WHERE event_type = 
                    '{constants.ADVERTISING_REPORT}' AND event_status = 'IN_PROGRESS' """).fetchone() is None:
                        event_sql = f"""
                            SELECT id, event_date, event_name, event_type, event_details, retry_count, marketplace, marketplace_id 
                            FROM system_event_processes 
                            WHERE event_status='PENDING' AND event_type='{constants.ADVERTISING_REPORT}' AND retry_count<3 AND status=1
                            ORDER BY priority, id ASC 
                            LIMIT 1
                        """
                else:
                    event_sql = f"""
                        SELECT id, event_date, event_name, event_type, event_details, retry_count, marketplace, marketplace_id 
                        FROM system_event_processes 
                        WHERE id=95
                        LIMIT 1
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
                        if IS_TESTING:
                            event_status = True
                        else:
                            event_status = user_engine.execute(f"""SELECT id FROM system_event_processes WHERE 
                            event_status = 'PENDING' AND id = {event_id}""").fetchone()

                        if event_status:
                            if event_details:
                                event_details = json.loads(event_details)

                            update_record_event_status(user_engine, 'IN_PROGRESS', event_id)
                            logging.info("event_id: %s", event_id)
                            print("event_id: %s", event_id)

                            lambda_payload = {"event_date": str(event_date),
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
                                              "retry_count": retry_count}

                            credentials = get_user_credentials(user_engine, event_type, marketplace_id)

                            print("cred" ,credentials,event_type)
                            if credentials:
                                logging.info("User credentials found")
                                print("User credentials found")
                                if event_type == constants.ADVERTISING_REPORT:
                                    logging.info("Its Advertising report")
                                    print("Its Advertising report")
                                    campaign_type = event_details.get('campaign_type', "")
                                    report_name = event_details.get('record_type', "")
                                    report_id = event_details.get('report_id',"")
                                    is_search_term = event_details.get('is_search_term')

                                    cred_id, refresh_token, client_id, client_secret, profile_id, access_token, \
                                        region = credentials

                                    if is_search_term:
                                        report_name = 'search_term'

                                    lambda_payload['client_id'] = client_id
                                    lambda_payload['client_secret'] = client_secret
                                    lambda_payload['profile_id'] = profile_id
                                    lambda_payload['refresh_token'] = refresh_token
                                    lambda_payload['campaign_type'] = campaign_type
                                    lambda_payload['report_name'] = report_name
                                    lambda_payload['report_id'] = report_id
                                    lambda_payload['event_date'] = str(event_date)

                                    logging.info(f"{log_prefix} lambda_payload")
                                    print("lambda_payload", lambda_payload)
                                    lambda_client.invoke(FunctionName=constants.ADVERTISING_REPORT_DOWNLOAD_LAMBDA,
                                                         InvocationType='Event',
                                                         Payload=json.dumps(lambda_payload))

                                    # return
                                else:
                                    logging.info("Unknown report type")
                                    print("Unknown report type")
                            else:
                                logging.info("User credentials not found")
                                print("User credentials not found")
                        else:
                            logging.info("Event is in progress")
                            print("Event is in progress")
                else:
                    logging.info("No pending user events found")
                    print("No pending user events found")
                    time.sleep(2)

                temp['record_id'] = user_record_id
                temp['pending_events'] = get_pending_reports(user_engine)
                user_pending_events_list.append(temp)

                update_user(master_engine, user_record_id, 0)

                user_engine.dispose()
                time.sleep(5)

            if update_count:
                logging.info("Updating pending report count: %s", user_pending_events_list)
                print("Updating pending report count: %s", user_pending_events_list)
                update_pending_events_count(master_engine, user_pending_events_list)
        else:
            logging.info("No user with pending reports found")
            logging.info("No user with pending reports found")
            time.sleep(30)

    # time.sleep(30)
    # master_engine.dispose()
        logging.info(str(datetime.now()))
        print(str(datetime.now()))
    except Exception as e:
        traceback.print_exc()
        logging.info(f"{log_prefix} Exception occurred in start_process function: ", e)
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


if __name__ == '__main__':
    start_process()
