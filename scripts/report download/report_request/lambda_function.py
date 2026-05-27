import os
import time
from datetime import timedelta, datetime
from dateutil.parser import parse
from helper_lambda import *
from sp_api.api import *
from sp_api.base.marketplaces import Marketplaces


def lambda_handler(event, context):
    # event = {"user_id": 2, "system_event_id": 2}
    user_id = event.get('user_id')
    event_id = event.get('system_event_id')

    print('user_id: ', user_id)
    print('event_id: ', event_id)

    try:
        update_count, is_success = False, False

        master_engine = connect_to_db()

        user_data = master_engine.execute(
            text('SELECT users.id, users.db_name FROM users WHERE users.id=:uid'),
            {'uid': user_id},
        ).fetchone()
        if user_data:
            user_record_id, db_name = user_data
            # Credentials always come from environment — never from the DB row
            host = os.environ.get("host", "")
            username = os.environ.get("user", "")
            password = os.environ.get("password", "")

            user_engine = connect_to_db(username, password, host, str(3306), db_name)

            events = user_engine.execute(
                text('SELECT id, event_date, event_name, event_type, event_status, event_details, is_dependent, marketplace, marketplace_id FROM system_event_processes WHERE id=:eid'),
                {'eid': event_id},
            ).fetchone()
            if events:
                event_id, event_date, event_name, event_type, event_status, event_details, dependent_id, \
                    marketplace_name, marketplace_id = events

                credentials = get_user_credentials(user_engine, event_type, marketplace_id)

                for retry in range(2):
                    if event_type == constants.SP_REPORT:
                        if event_details:
                            event_details = json.loads(event_details)

                        # if event_details['report_name'] == 'GET_FBA_MYI_ALL_INVENTORY_DATA':
                        #     user_engine.execute(f"""UPDATE system_event_processes SET status=1 WHERE id={event_id} """)
                        #     is_success = True
                        #     break
                        # else:
                        if credentials and event_details:
                            cred_id, refresh_token, client_id, client_secret, secret_key, access_key, role_arn = \
                                credentials

                            credentials_dict = {'refresh_token': refresh_token,
                                                'lwa_app_id': client_id,
                                                'lwa_client_secret': client_secret,
                                                'aws_secret_key': secret_key,
                                                'aws_access_key': access_key,
                                                'role_arn': role_arn}
                            if request_sp_report_id(user_engine, credentials_dict, event_id, event_details,
                                                    marketplace_id, marketplace_name):
                                is_success = True
                                break
                        else:
                            print("User credentials or event_details are not found")
                            break
                    elif event_type in (constants.ADVERTISING_REPORT, constants.FINANCIAL_REPORT,
                                        constants.CATALOG_REPORT):
                        user_engine.execute(f"""UPDATE system_event_processes SET status=1, updated_at
                        ={(datetime.now() + timedelta(minutes=7)).timestamp()} WHERE id={event_id} """)

                        is_success = True
                        break
                    else:
                        print("Unknown report type")
                        break

                if not is_success:
                    update_record_event_status(user_engine, 'FAILED', event_id)
                    update_count = True

                update_user(master_engine, user_record_id, 0)

                if update_count:
                    master_engine.execute(f"""UPDATE users SET pending_reports={get_pending_reports(user_engine)} 
                    WHERE id={user_record_id} """)

                # user_engine.dispose()
            else:
                print("No pending user events found")
        else:
            print("No user with pending reports found")

        # master_engine.dispose()
        return is_success
    except Exception as e:
        print("Exception occurred in start_process function: ", e)
        try:
            master_engine.dispose()
            if event_id:
                update_record_event_status(user_engine, 'FAILED', event_id)
                log_errors(user_engine, event_id, 'report_request', str(e))
            user_engine.dispose()
            print("Closed all the connections")
        except Exception as cleanup_err:
            print("Warning: cleanup failed during error handling:", cleanup_err)

        return False
    finally:
        try:
            master_engine.dispose()
            user_engine.dispose()

            status = master_engine.pool.status()
            connections_in_pool = int(status.split("Connections in pool: ")[1].split()[0])
            if connections_in_pool != 0:
                master_engine.dispose()
            else:
                print(f"master_engine connection in pool is : {connections_in_pool}")

            status11 = user_engine.pool.status()
            connections_in_pool11 = int(status11.split("Connections in pool: ")[1].split()[0])
            if connections_in_pool11 != 0:
                user_engine.dispose()
            else:
                print(f"user_engine connection in pool is : {connections_in_pool11}")
        except Exception as e:
            print("issue in finally block", e)


def request_sp_report_id(user_engine, credentials_dict, event_id, event_details, marketplace_id, marketplace_name):
    """
        This function requests sp report id and saves the id into the db for further report fetching

        Args:
            user_engine: sqlalchemy object of user database
            credentials_dict: dict of SP credentials
            event_id: id of event record in MySQL
            event_details: event details in JSON format
            marketplace_id: marketplace id associated with the credentials
            marketplace_name: marketplace name associated with the credentials

        Returns:
            True if report id is generated else False
    """
    try:
        print("request_sp_report_id function gets called", event_details)

        is_success = False

        if event_details['report_name'] == 'GET_SALES_AND_TRAFFIC_REPORT':
            print("is sales and traffic report")

            report_options = {"dateGranularity": "DAY", "asinGranularity": "SKU"}
            res = Reports(credentials=credentials_dict,
                          marketplace=get_marketplace(marketplace_name.lower())) \
                .create_report(reportType=event_details['report_name'].upper(),
                               dataStartTime=parse(event_details['data_start_time']).isoformat(),
                               dataEndTime=parse(event_details['data_end_time']).isoformat(),
                               marketplaceIds=[marketplace_id],
                               reportOptions=report_options)
        else:
            print("Else Report Type")
            res = Reports(credentials=credentials_dict,
                          marketplace=get_marketplace(marketplace_name.lower())) \
                .create_report(reportType=event_details['report_name'].upper(),
                               dataStartTime=parse(event_details['data_start_time']).isoformat(),
                               dataEndTime=parse(event_details['data_end_time']).isoformat(),
                               marketplaceIds=[marketplace_id])
        print("response -------------:", res)
        if res and res.payload:
            report_id = res.payload.get('reportId', None)
            print("Report id: ", report_id)

            if report_id:
                event_details['report_id'] = report_id
                update_record_event_details(user_engine, event_details, 1, event_id)
                is_success = True
        elif res and res.errors:
            print(res)
            if res.errors[0].get('code') == 'QuotaExceeded':
                time.sleep(65)

                return request_sp_report_id(user_engine, credentials_dict, event_id, event_details, marketplace_id,
                                            marketplace_name)

        return is_success
    except Exception as e:
        print("Exception occurred in request_sp_report_id function: ", e)
        user_engine.execute(f"""UPDATE system_event_processes SET note='{json.dumps(str(e))}' WHERE id={event_id}""")
        return False

