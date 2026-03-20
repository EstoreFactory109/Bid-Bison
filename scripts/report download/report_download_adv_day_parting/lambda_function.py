import logging

import constants
from adv_dp_helper import *
import os
import copy as cp
import json
import time
import traceback
import gzip
import boto3
import requests
from ad_api.api.sb.reports import Reports as SB_Report
from ad_api.api.sd.reports import Reports as SD_Report
from ad_api.api.sp.reports import Reports as SP_Report
# from ad_api.api import Exports
from ad_api.base import Marketplaces as AD_Marketplace
from ad_api.base.client import Client
from ad_api.api.attribution import Attribution
from ad_api.api import Invoices
# from ad_api.api.reports import Reports as SP_Report_V3
from ad_api.base import Marketplaces, sp_endpoint, ApiResponse, fill_query_params
from ad_api.base import Marketplaces
from collections import defaultdict
from constants import SD_CAMPAIGN, SB_CAMPAIGN, SBV_CAMPAIGN, \
    SP_CAMPAIGN, RETRY_COUNT, CHUNK_SIZE, AA_CAMPAIGN, ST_CAMPAIGN, IN_CAMPAIGN
from helper import (
    Session,
    connect_to_db,
    create_session,
    update_system_event_table,
    update_pending_reports_count,
    log_errors,
)
from datetime import datetime
from models import *
from sqlalchemy import delete, insert, func, text, update

ad_country_to_marketplace = {
    "A39IBJ37TRP1C6": AD_Marketplace.AU,
    "A2Q3Y263D00KWC": AD_Marketplace.BR,
    "A2EUQ1WTGCTBG2": AD_Marketplace.CA,
    "A13V1IB3VIYZZH": AD_Marketplace.FR,
    "A1PA6795UKMFR9": AD_Marketplace.DE,
    "APJ6JRA9NG5V4": AD_Marketplace.IT,
    "A1VC38T7YXB528": AD_Marketplace.JP,
    "A1AM78C64UM0Y8": AD_Marketplace.MX,
    "A1805IZSGTT6HS": AD_Marketplace.NL,
    "A19VAU5U5O7RUS": AD_Marketplace.SG,
    "A1RKKUPIHCS9HS": AD_Marketplace.ES,
    "A2VIGQ35RCS4UG": AD_Marketplace.AE,
    "A1F83G8C2ARO7P": AD_Marketplace.UK,
    "ATVPDKIKX0DER": AD_Marketplace.US,
}

PERFORMANCE_MATRIC = "Click-throughs,attributedDetailPageViewsClicks14d,attributedAddToCartClicks14d,attributedPurchases14d,unitsSold14d,attributedSales14d,attributedTotalDetailPageViewsClicks14d,attributedTotalAddToCartClicks14d,attributedTotalPurchases14d,totalUnitsSold14d,totalAttributedSales14d,brb_bonus_amount,kindleEditionNormalizedPagesRead14d,kindleEditionNormalizedPagesRoyalties14d"
PRODUCT_MATRIC = "attributedDetailPageViewsClicks14d,attributedAddToCartClicks14d,attributedPurchases14d,unitsSold14d,attributedSales14d,brandHaloDetailPageViewsClicks14d,brandHaloAttributedAddToCartClicks14d,brandHaloAttributedPurchases14d,brandHaloUnitsSold14d,brandHaloAttributedSales14d,attributedNewToBrandPurchases14d,attributedNewToBrandUnitsSold14d,attributedNewToBrandSales14d,brandHaloNewToBrandPurchases14d,brandHaloNewToBrandUnitsSold14d,brandHaloNewToBrandSales14d,kindleEditionNormalizedPagesRead14d,kindleEditionNormalizedPagesRoyalties14d"


@sp_endpoint('/reporting/reports/{}', method='GET')
def get_v3_report(self, reportId: str, **kwargs) -> ApiResponse:
    """
    Gets a previously requested report specified by identifier.

    :param self: self reference
    :param reportId: The report identifier
    :param kwargs: Extra params
    :return: ApiResponse
    """
    return self._request(fill_query_params(kwargs.pop('path'), reportId), params=kwargs)


def get_ad_list_data(user_session):
    data_dict = []
    try:

        data = user_session.execute(text(
            'SELECT CONCAT(ad_group_id, "-", campaign_id) AS ad_key, ad_type, landing_page_type, landing_page_url FROM ads_list WHERE ad_group_id <> "" AND campaign_id <> ""'))
        column_names = [desc[0] for desc in data.cursor.description]
        # for col_name in column_names:
        #     data_dict[col_name] = []
        rows = data.fetchall()
        for row in rows:
            result_dict = {}
            for i, value in enumerate(row):
                result_dict[column_names[i]] = value
            data_dict.append(result_dict)
    except Exception as e:
        data_dict = []
    return data_dict


def get_campaign_placement(user_session, rpt_type=""):
    data_dict = []
    result_dict = {}
    try:

        data = user_session.execute(
            text(
                f"SELECT campaign_id, optimization FROM campaigns_list WHERE ad_product = '{rpt_type}'"
            )
        )
        column_names = [desc[0] for desc in data.cursor.description]
        rows = data.fetchall()
        for row in rows:
            for i, value in enumerate(row):
                if column_names[i] == "optimization" and value:
                    result_dict[column_names[i]] = json.loads(value)
                else:
                    result_dict[column_names[i]] = value
            data_dict.append(cp.deepcopy(result_dict))
        result_dict = {}
        for idx, data in enumerate(data_dict):

            result_dict[data['campaign_id']] = str(result_dict[data['campaign_id']] + ", ") if result_dict.get(
                data['campaign_id']) else ""

            if x := data.get("optimization", {}).get("placementBidAdjustments", []):
                result_dict[data['campaign_id']] += ", ".join(
                    [y.get("placement", "") for y in x if isinstance(y, dict) and y.get("placement", "")]
                )
                # data_dict[idx]['optimization'] = ", ".join(
                #     [y.get("placement", "") for y in x if isinstance(y, dict) and y.get("placement", "")]
                # )
            else:
                result_dict[data['campaign_id']] += ""

            if result_dict[data['campaign_id']][-2:] == ", ":
                result_dict[data['campaign_id']] = result_dict[data['campaign_id']][:-2]

    except Exception as e:
        print(f"get_campaign_placement | {e}")
        result_dict = {}
    return result_dict


def set_targeting_type(data):
    data = str(data).strip().lower()

    if data.startswith("asin-expanded"):
        return "Product - Extended"
    elif data.startswith("asin="):
        return "Product - Exact"
    elif data.startswith("category="):
        return "Category"
    elif data.startswith("views="):
        return "Views"
    else:
        return "Keyword"


def db_details(system_event_id, user_id):
    user_pending_events_list, update_count = [], False
    # sys_event_id = event.get('system_event_id')
    # user_id = event.get('user_id')
    logging.info("Process started")
    log_prefix = f"{datetime.now().strftime('%Y_%m_%d_%H_%M_%S')} |"
    print("Process started")

    master_engine = connect_to_db()
    users = get_users_with_pending_events1(master_engine, user_id)
    print("users", users)
    if users:
        logging.info(f"{log_prefix} Users with pending reports found: {users}")
        print("Users with pending reports found: %s", users)
        for user_record_id, pending_reports, db_name, host, username, password in users:
            logging.info(f"{log_prefix} user_id: {user_record_id}")
            temp = {}

            user_engine = connect_to_db1(username, password, host, '3306', db_name)
            logging.info(f"{log_prefix} User DB connected")
            print("User DB connected")

            event_sql, events = '', None
            # if not IS_TESTING:
            #     if user_engine.execute(f"""SELECT id from system_event_processes WHERE event_type =
            #             '{constants.ADVERTISING_REPORT}' AND event_status = 'IN_PROGRESS' """).fetchone() is None:
            #         event_sql = f"""
            #                     SELECT id, event_date, event_name, event_type, event_details, retry_count, marketplace, marketplace_id, is_day_parting
            #                     FROM system_event_processes
            #                     WHERE event_status='PENDING' AND event_type='{constants.ADVERTISING_REPORT}' AND event_name != 'GET_ALL_CAMPAIGN_LIST' AND retry_count<3 AND status=1
            #                     AND is_day_parting = 1
            #                     ORDER BY priority, id ASC
            #                     LIMIT 1
            #                 """
            # else:
            event_sql = f"""
                        SELECT id, event_date, event_name, event_type, event_details, retry_count, marketplace, marketplace_id , is_day_parting
                        FROM system_event_processes 
                        WHERE id={system_event_id}
                        LIMIT 1
                    """

            logging.info(event_sql)
            print(event_sql)

            if event_sql:
                events = user_engine.execute(event_sql).fetchall()
            if events:
                logging.info(f"{log_prefix} User events found")
                print("User events found")
                for event_id, event_date, event_name, event_type, event_details, retry_count, marketplace_name, marketplace_id, is_day_parting in events:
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

                        print("cred", credentials, event_type)
                        if credentials:
                            logging.info("User credentials found")
                            print("User credentials found")
                            if event_type == constants.ADVERTISING_REPORT:
                                logging.info("Its Advertising report")
                                print("Its Advertising report")
                                campaign_type = event_details.get('campaign_type', "")
                                report_name = event_details.get('record_type', "")
                                report_id = event_details.get('report_id', "")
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

                                # lambda_client.invoke(
                                #     FunctionName=constants.ADVERTISING_REPORT_DOWNLOAD_LAMBDA_DAY_PARTING,
                                #     InvocationType='Event',
                                #     Payload=json.dumps(lambda_payload))

                                return lambda_payload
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


def lambda_handler(event: dict, context: object) -> bool:
    """
    Main entry point which is called by the AWS

    @return: bool

    """

    user_id_lam = event.get('user_id')
    system_event_id_lam = event.get('system_event_id')
    data_fun = db_details(system_event_id_lam, user_id_lam)
    print(data_fun)
    is_success, update_count, start_time = False, False, datetime.now()

    user_id = data_fun.get('user_id')
    event_id = data_fun.get('system_event_id')
    username = data_fun.get('username')
    password = data_fun.get("password")
    host = data_fun.get("host")
    port = data_fun.get("port")
    db_name = data_fun.get('db_name')
    marketplace_id = data_fun.get('marketplace_id')
    marketplace_name = data_fun.get('marketplace_name')
    event_details = data_fun.get('event_details')
    event_name = data_fun.get('event_name')
    client_id = data_fun.get('client_id')
    client_secret = data_fun.get('client_secret')
    profile_id = data_fun.get('profile_id')
    refresh_token = data_fun.get('refresh_token')
    retry_count = data_fun.get('retry_count')
    campaign_type = data_fun.get('campaign_type')
    report_name = data_fun.get('report_name')
    report_id = data_fun.get('report_id')
    event_date = data_fun.get('event_date')
    start_from_id = data_fun.get('start_from_id')
    processing_start_time = data_fun.get('processing_start_time')
    start_date = data_fun.get('event_details', {}).get("start_date")
    end_date = data_fun.get('event_details', {}).get("end_date")
    # campaign_type = event.get('event_details', {}).get("campaign_type")
    # report_id = event.get('event_details', {}).get("report_id")
    invoices_date = (start_date, end_date)
    flag = "FAILED"
    print('user_id: ', user_id)
    print('event_id: ', event_id)
    print('start_from_id: ', start_from_id)

    try:
        print("report_id-----------:", report_id)

        with connect_to_db(username, password, host, port, db_name) as user_engine:
            with create_session(user_engine) as user_session:
                try:
                    credentials = dict(refresh_token=refresh_token,
                                       client_id=client_id,
                                       client_secret=client_secret,
                                       profile_id=str(profile_id))

                    marketplace_obj = ad_country_to_marketplace.get(marketplace_id, Marketplaces.US)
                    print("campaign type------------", campaign_type)

                    report_obj = None
                    if campaign_type in [SD_CAMPAIGN, "SPONSORED_DISPLAY"]:
                        report_obj = SD_Report(credentials=credentials, marketplace=marketplace_obj)
                    elif campaign_type in [SB_CAMPAIGN, SBV_CAMPAIGN, "SPONSORED_BRANDS"]:
                        report_obj = SB_Report(credentials=credentials, marketplace=marketplace_obj)
                    elif campaign_type in [SP_CAMPAIGN, "SPONSORED_PRODUCTS"] or campaign_type in (
                            'sponsoredProducts', 'SPONSORED_PRODUCTS', 'SPONSORED_BRANDS'):
                        report_obj = SP_Report(credentials=credentials, marketplace=marketplace_obj)
                    elif campaign_type == ST_CAMPAIGN:
                        report_obj = Client(credentials=credentials, marketplace=marketplace_obj)
                    elif campaign_type == AA_CAMPAIGN:
                        report_obj = Attribution(credentials=credentials, marketplace=marketplace_obj)
                    elif campaign_type == IN_CAMPAIGN:
                        report_obj = Invoices(credentials=credentials, marketplace=marketplace_obj)
                    elif campaign_type == "GET_ALL_CAMPAIGN_LIST":
                        exit()
                        # report_obj = Exports(credentials=credentials, marketplace=marketplace_obj)

                    if report_obj:
                        print("report_obj---------------:", report_obj)
                        print("Advertising API is configured")
                        event_date = str(event_date).replace("-", '')

                        res, flag = get_adv_report_data(campaign_type, user_session, report_obj, marketplace_name,
                                                        marketplace_id, report_name, event_date, report_id, event_id,
                                                        event_name, context, user_id, profile_id, retry_count,
                                                        start_from_id=start_from_id, invoice_date=invoices_date)

                        if isinstance(res, int) and not isinstance(res, bool):
                            _make_recursive_call(event, context, res, str(start_time))
                            return False
                        elif res:
                            is_success = True
                    else:
                        print('Failed to initialise report object')

                    if is_success:
                        updated_values = {'event_status': flag,
                                          'updated_at': int(datetime.now().timestamp())}
                        update_count = True

                        where_condition = {'id': event_id}
                        update_system_event_table(user_session, updated_values, where_condition)
                    elif not is_success and (retry_count + 1 >= RETRY_COUNT):
                        updated_values = {'event_status': flag,
                                          'updated_at': int(datetime.now().timestamp())}
                        update_count = True

                        where_condition = {'id': event_id}
                        update_system_event_table(user_session, updated_values, where_condition)

                    # where_condition = {'id': event_id}
                    # update_system_event_table(user_session, updated_values, where_condition)

                    if update_count:
                        with connect_to_db() as master_engine:
                            with create_session(master_engine) as master_session:
                                count_query = user_session.query(func.count(SystemEventProcesses.id)) \
                                    .filter(SystemEventProcesses.event_status.in_(['PENDING', 'IN_PROGRESS']))
                                update_pending_reports_count(master_session, user_id, count_query.scalar())

                    end_time = datetime.now()
                    if processing_start_time:
                        try:
                            start_time = datetime.strptime(processing_start_time, '%Y-%m-%d %H:%M:%S.%f')
                        except ValueError:
                            start_time = datetime.strptime(processing_start_time, '%Y-%m-%d %H:%M:%S')

                    if event_details:
                        event_details['processing_start_time'], event_details['processing_end_time'] = str(
                            start_time), str(end_time)

                    updated_values = {'execution_time': (end_time - start_time).total_seconds(),
                                      'event_details': json.dumps(event_details)}
                    where_condition = {'id': event_id}
                    update_system_event_table(user_session, updated_values, where_condition)

                    with connect_to_db() as master_engine:
                        with create_session(master_engine) as master_session:
                            count_query = user_session.query(func.count(SystemEventProcesses.id)) \
                                .filter(SystemEventProcesses.event_status.in_(['PENDING', 'IN_PROGRESS']))
                            update_pending_reports_count(master_session, user_id, count_query.scalar())
                except Exception as e:
                    traceback.print_exc()
                    print(f"Exception occurred in lambda_handler function: {e}")
                    e_str = str(e)
                    cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                    print(cmd)
                    user_session.execute(text(cmd))
                    updated_values = {'event_status': 'PENDING',
                                      'retry_count': retry_count + 1,
                                      'updated_at': int(datetime.now().timestamp())}
                    where_condition = {'id': event_id}
                    update_system_event_table(user_session, updated_values, where_condition)
                    log_errors(user_session, event_id, event_name, str(e))
                    return False
        return is_success
    except Exception as e:
        traceback.print_exc()
        e_str = str(e)
        cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
        print(cmd)
        user_session.execute(text(cmd))
        print(f"Exception occurred in lambda_handler function: {e}")
        return False
    finally:
        try:
            if not master_engine.closed and user_engine.closed:
                try:
                    try:
                        status = master_engine.pool.status()
                        connections_in_pool = int(status.split("Connections in pool: ")[1].split()[0])
                    except Exception as e:
                        status = ''
                        connections_in_pool = 0
                    try:
                        user_status = user_engine.pool.status()
                        user_connections_in_pool = int(user_status.split("Connections in pool: ")[1].split()[0])
                    except Exception as e:
                        user_status = ''
                        user_connections_in_pool = 0

                    if connections_in_pool != 0 or user_connections_in_pool != 0:
                        master_engine.dispose()
                        user_engine.dispose()
                    else:
                        print(
                            f"Master Engine connection pool : {connections_in_pool} and User Engine connection pool :{user_connections_in_pool}")
                except Exception as e:
                    print(e)
            else:
                print(f"Master Engine and User Engine connection close...")
        except Exception as e:
            print("Error in finally", e)


def _make_recursive_call(event, context, processed_id, start_time):
    print("new function invoked")

    event['start_from_id'] = processed_id
    event['processing_start_time'] = start_time

    lambda_client = boto3.client('lambda')
    lambda_client.invoke(FunctionName=context.function_name,
                         InvocationType='Event',
                         Payload=json.dumps(event))
    return


def get_adv_report_status(user_session: Session, report_obj: SB_Report or SD_Report or SP_Report or Attribution,
                          event_id: int,
                          event_name: str, report_id: str, report_name: str, retry_count: int, event_date: str = "",
                          invoices_date: tuple = ()) -> dict:
    """
    This function checks the status of the report data using the given report id

    @param user_session: sqlalchemy dtabase object
    @param report_obj: Ad API report object
    @param event_id: event id
    @param event_name: event name
    @param report_id: report id
    @param report_name: report name
    @param retry_count: retry count of the log
    @return: dict

    """
    try:
        sponsor_event = [
            'sponsoredProducts', 'SPONSORED_PRODUCTS',
            'SPONSORED_BRANDS', 'SPONSORED_DISPLAY',
            'SPONSORED_TELEVISION'
        ]
        print("Inside get_adv_report_status function")
        report_status, tries = {}, 1
        while tries <= 3:
            print("Tried")
            print("report_id---------:", report_id)

            print("event_name---------:", event_name)

            if event_name in sponsor_event or report_name in ['sbPurchasedProduct', 'sdPurchasedProduct',
                                                              'spPurchasedProduct']:
                print("event_name--------------: ", event_name)
                print("report_id--------------: ", report_id)

                report_status = get_v3_report(report_obj, report_id)
            elif event_name == "AmazonAttribution":
                print("event_name--------------: ", event_name)
                print("report_id--------------: ", report_id)
                d_data = {
                    "reportType": report_name,
                    "endDate": event_date,
                    "metrics": PERFORMANCE_MATRIC if report_name == "PERFORMANCE" else PRODUCT_MATRIC,
                    "count": 10000,
                    "startDate": event_date
                }
                if report_name == "PERFORMANCE":
                    d_data['groupBy'] = "CAMPAIGN"
                report_status = \
                    report_obj.post_report(
                        body=d_data
                    )
                print(report_status)
            elif event_name == "Invoices":
                report_status = report_obj.list_invoices(count=100, startDate=invoices_date[0].replace("-", ""),
                                                         endDate=invoices_date[1].replace("-", ""))
            elif event_name == "GET_ALL_CAMPAIGN_LIST":
                report_status = report_obj.get_export(exportId=report_id, typeExport="campaigns")
            else:
                report_status = report_obj.get_report(reportId=report_id)
            print("-------")
            print(report_status)
            print("-------")

            if report_status.payload and (report_status.payload.get('status') in ['PENDING', 'PROCESSING']):
                return {"status": True, "location": "PENDING"}
            elif report_status.payload and (report_status.payload.get('status') in ['COMPLETED', 'SUCCESS']):
                print("report status--------: ", report_status)
                location = report_status.payload.get('location')
                if event_name in sponsor_event:
                    location = report_status.payload.get('url')
                    print("location", location)
                elif event_name == "GET_ALL_CAMPAIGN_LIST":
                    location = report_status.payload.get('url')
                return {"status": True, "location": location}

            elif report_status.payload and report_status.payload.get('status') == 'SUCCESS':
                return {"status": True, "location": report_status.payload.get('location')}

            elif report_status.payload and report_status.payload.get('status') == 'success':
                return {"status": True, "location": report_status.payload.get('payload')}

            elif report_name in ["PERFORMANCE", "PRODUCTS"] and report_status.payload:
                return {"status": True, "location": report_status.payload}

            tries += 1
            time.sleep(5)
        e_str = str(json.dumps(report_status.payload))
        cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
        print(cmd)
        user_session.execute(text(cmd))
        return {"status": False, "location": ""}
    except Exception as e:
        traceback.print_exc()
        print("exception in get_adv_report_status: ", e)
        log_errors(user_session, event_id, event_name, str(e))
        updated_values = {'event_status': 'PENDING',
                          'retry_count': retry_count + 1,
                          'updated_at': int(datetime.now().timestamp())}
        where_condition = {'id': event_id}
        update_system_event_table(user_session, updated_values, where_condition)
        e_str = str(e)
        cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
        print(cmd)
        user_session.execute(text(cmd))
        return {"status": False, "location": ""}


def get_adv_report_data(campaign_type: str, user_session: Session,

                        report_obj: SB_Report or SD_Report or SP_Report or Attribution,
                        marketplace_name: str, marketplace_id: str, report_name: str, event_date: str, report_id: str,
                        event_id: int, event_name: str, context, user_id: int, profile_id: str,
                        retry_count: int, start_from_id: int = None, invoice_date: int = ()) -> bool:
    """
    This function fetches the sd report data and saves to the database

    @param retry_count: retry count of the report
    @param campaign_type: name of the campaign
    @param user_session: sqlalchemy report object
    @param report_obj: Ad API report object
    @param marketplace_name: marketplace name
    @param marketplace_id: marketplace id
    @param report_name: report name
    @param event_date: event date
    @param report_id: report id
    @param event_id: event id
    @param event_name: event name
    @param user_id: user id
    @param profile_id: profile id
    @param start_from_id: start from id to resume data processing
    @return: bool if requestd successfully
    """
    flag = "FAILED"
    try:
        sponsor_event = [
            'sponsoredProducts', 'SPONSORED_PRODUCTS',
            'SPONSORED_BRANDS', 'SPONSORED_DISPLAY',
            'SPONSORED_TELEVISION'
        ]
        print("Inside get_adv_report_data function")
        print("report_name -------------------------", report_name)
        is_success = False

        sb_campaigns_list = user_session.execute(
            text("select campaign_id, ad_format from sb_campaigns_list")).fetchall()

        sb_campaigns_list = {key: value for key, value in sb_campaigns_list}

        response = get_adv_report_status(user_session, report_obj, event_id, event_name, report_id, report_name,
                                         retry_count, event_date, invoice_date)
        if response.get('status'):
            print("Report status is True")
            if response.get('location') in ["PENDING"]:
                flag = "PENDING"
                if retry_count < 2:
                    cmd = f"UPDATE system_event_processes SET event_status='PENDING', note='Report Status is Pending/PROCESSING' WHERE id={event_id}"
                else:
                    cmd = f"UPDATE system_event_processes SET event_status='FAILED', retry_count=retry_count+1, note='Report Status is Pending/PROCESSING' WHERE id={event_id}"
                print(cmd)
                user_session.execute(text(cmd))
                user_session.commit()
                is_success = True
                quit()
            elif response.get('location'):
                if event_name in sponsor_event or (report_name == 'sbPurchasedProduct'):
                    response = requests.get(response.get('location'))
                    if response.status_code == 200:
                        file_content = gzip.decompress(response.content)
                        print("file_content len : ", len(file_content))
                        # print("file content-------------: ", file_content)
                        data = json.loads(file_content)
                        if data:
                            # print("res data-----------------------", data)
                            is_success, flag = add_data_into_db(user_session, campaign_type, report_name, data,
                                                                event_date, event_id, event_name, marketplace_name,
                                                                marketplace_id,
                                                                context, user_id, profile_id, retry_count,
                                                                sb_campaigns_list,
                                                                start_from_id=start_from_id)

                        else:
                            print('No data received')
                            flag = "NO_DATA"
                            is_success = True
                elif event_name == 'AmazonAttribution':
                    data = response.get('location', {}).get('reports', [])
                    if data:
                        print("yes")
                        is_success, flag = add_data_into_db(user_session, campaign_type, report_name, data,
                                                            event_date, event_id, event_name, marketplace_name,
                                                            marketplace_id, context,
                                                            user_id, profile_id, retry_count, sb_campaigns_list,
                                                            start_from_id=start_from_id)
                        flag = "DONE"
                    else:
                        print('No data received')
                        flag = "NO_DATA"
                        is_success = True
                elif event_name == 'Invoices':
                    data = response.get('location', {}).get('invoiceSummaries', [])
                    if data:
                        print("yes")
                        is_success, flag = add_data_into_db(user_session, campaign_type, report_name, data,
                                                            event_date, event_id, event_name, marketplace_name,
                                                            marketplace_id, context,
                                                            user_id, profile_id, retry_count, sb_campaigns_list,
                                                            start_from_id=start_from_id)
                        flag = "DONE"
                    else:
                        print('No data received')
                        flag = "NO_DATA"
                        is_success = True
                else:
                    data = report_obj.download_report(url=response.get('location'), format='data')
                    print("res data---------------------", data)
                    if data.payload:
                        print("yes")
                        is_success, flag = add_data_into_db(user_session, campaign_type, report_name, data.payload,
                                                            event_date, event_id, event_name, marketplace_name,
                                                            marketplace_id,
                                                            context, user_id, profile_id, retry_count,
                                                            sb_campaigns_list,
                                                            start_from_id=start_from_id)
                        flag = "DONE"
                    else:
                        print('No data received')
                        flag = "NO_DATA"
                        is_success = True
            else:
                print("Data is blank")
                flag = "NO_DATA"
                is_success = True
        else:
            print("Report status is False")
            flag = "PENDING"
            updated_values = {'event_status': 'PENDING',
                              'retry_count': retry_count + 1,
                              'updated_at': int(datetime.now().timestamp())}
            where_condition = {'id': event_id}
            update_system_event_table(user_session, updated_values, where_condition)

        return is_success, flag
    except Exception as e:
        traceback.print_exc()
        print("Exception occurred in get_adv_report_data function: ", e)
        e_str = str(e)
        cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
        print(cmd)
        user_session.execute(text(cmd))
        updated_values = {'event_status': 'PENDING',
                          'retry_count': retry_count + 1,
                          'updated_at': int(datetime.now().timestamp())}
        where_condition = {'id': event_id}
        update_system_event_table(user_session, updated_values, where_condition)
        log_errors(user_session, event_id, event_name, str(e))
        return False, flag


def add_data_into_db(user_session: Session, campaign_type: str, report_name: str, data: list,
                     event_date: str, event_id: int, event_name: str, marketplace_name: str, marketplace_id: str,
                     context, user_id: int, profile_id: str, retry_count: int, sb_campaigns_list,
                     start_from_id: int = None):
    """
    This function adds the report data into the respective tables according to the given report type

    @param retry_count: retry count
    @param user_session: sqlalchemy session object
    @param campaign_type: campaign type
    @param report_name: report name
    @param data: report data
    @param event_date: event log date
    @param event_id: event id
    @param event_name: event name
    @param marketplace_name: marketplace name of the seller
    @param marketplace_id: marketplace id of the seller
    @param user_id: user id
    @param profile_id: seller's profile id
    @param start_from_id: id to resume the operation from
    @return: bool
    """
    try:
        is_success, no_data = False, True
        timeout_mili_seconds, index_start = 80000, 1
        values_list = []
        table_name = ''
        print("add_data_into_db ")
        print(campaign_type, SP_CAMPAIGN, report_name)
        if start_from_id is not None:
            print('start_from_id is not none')
            data = data[start_from_id:]
            index_start = start_from_id + 1

        if campaign_type in [SD_CAMPAIGN, "SPONSORED_DISPLAY"]:
            print('Its SD report')
            if report_name == 'sdCampaigns':
                print("record type is campaigns")
                table_name = AdvertisingDisplayCampaigns

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    # if res['impressions'] and int(res['impressions']) > 0:
                    no_data = False
                    user_session.execute(delete(table_name).
                                         where(table_name.report_date == event_date,
                                               table_name.campaign_id == res['campaignId']))
                    user_session.commit()

                    values_list.append({
                        'system_event_process_id': event_id,
                        'brand_id': 0,
                        'report_date': event_date,
                        'add_to_cart': res.get('addToCart'),
                        'add_to_cart_clicks': res.get('addToCartClicks'),
                        'add_to_cart_rate': res.get('addToCartRate'),
                        'add_to_cart_views': res.get('addToCartViews'),
                        'branded_searches': res.get('brandedSearches'),
                        'branded_searches_clicks': res.get('brandedSearchesClicks'),
                        'branded_searches_views': res.get('brandedSearchesViews'),
                        'branded_search_rate': res.get('brandedSearchRate'),
                        'campaign_budget_currency_code': res.get('campaignBudgetCurrencyCode'),
                        'campaign_id': res.get('campaignId'),
                        'campaign_name': res.get('campaignName'),
                        'clicks': res.get('clicks'),
                        'cost': res.get('cost'),
                        'detail_page_views': res.get('detailPageViews'),
                        'detail_page_views_clicks': '',
                        'e_cp_add_to_cart': res.get('eCPAddToCart'),
                        'e_cp_brand_search': res.get('eCPBrandSearch'),
                        'impressions': res.get('impressions'),
                        'impressions_views': res.get('impressionsViews'),
                        'lead_form_opens': '',
                        'leads': '',
                        'link_outs': '',
                        'new_to_brand_purchases': res.get('newToBrandPurchases'),
                        'new_to_brand_purchases_clicks': res.get('newToBrandPurchasesClicks'),
                        'new_to_brand_sales_clicks': res.get('newToBrandSalesClicks'),
                        'new_to_brand_units_sold': res.get('newToBrandUnitsSold'),
                        'new_to_brand_units_sold_clicks': res.get('newToBrandUnitsSoldClicks'),
                        'purchases': res.get('purchases'),
                        'purchases_clicks': res.get('purchasesClicks'),
                        'purchases_promoted_clicks': res.get('purchasesPromotedClicks'),
                        'sales': res.get('sales'),
                        'sales_clicks': res.get('salesClicks'),
                        'sales_promoted_clicks': res.get('salesPromotedClicks'),
                        'units_sold': res.get('unitsSold'),
                        'units_sold_clicks': res.get('unitsSoldClicks'),
                        'video_complete_views': res.get('videoCompleteViews'),
                        'video_first_quartile_views': res.get('videoFirstQuartileViews'),
                        'video_midpoint_views': res.get('videoMidpointViews'),
                        'video_third_quartile_views': res.get('videoThirdQuartileViews'),
                        'video_unmutes': res.get('videoUnmutes'),
                        'viewability_rate': res.get('viewabilityRate'),
                        'view_click_through_rate': res.get('viewClickThroughRate'),
                        'marketplace_id': marketplace_id,
                        'marketplace': marketplace_name,
                        'region': '',
                        'profile_id': profile_id,
                        'created_at': datetime.now().timestamp(),
                        'updated_at': datetime.now().timestamp(),
                        # 'system_event_process_id': event_id,
                        # 'report_date': event_date,
                        # 'brand_id': 0,
                        # 'add_to_cart': res.get("addToCart", ""),
                        # 'add_to_cart_clicks': res.get("addToCartClicks", ""),
                        # 'add_to_cart_rate': res.get("addToCartRate", ""),
                        # 'add_to_cart_views': res.get("addToCartViews", ""),
                        # 'branded_searches': res.get("brandedSearches", ""),
                        # 'branded_searches_clicks': res.get("brandedSearchesClicks", ""),
                        # 'branded_searches_views': res.get("brandedSearchesViews", ""),
                        # 'branded_search_rate': res.get("brandedSearchRate", ""),
                        # 'campaign_budget_currency_code': res.get("campaignBudgetCurrencyCode", ""),
                        # 'campaign_id': res.get("campaignId", ""),
                        # 'campaign_name': res.get("campaignName", ""),
                        # 'clicks': res.get("clicks", ""),
                        # 'cost': res.get("cost", ""),
                        # 'detail_page_views': res.get("detailPageViews", ""),
                        # 'detail_page_views_clicks': res.get("detailPageViewsClicks", ""),
                        # 'e_cp_add_to_cart': res.get("eCPAddToCart", ""),
                        # 'e_cp_brand_search': res.get("eCPBrandSearch", ""),
                        # 'impressions': res.get("impressions", ""),
                        # 'impressions_views': res.get("impressionsViews", ""),
                        # 'new_to_brand_purchases': res.get("newToBrandPurchases", ""),
                        # 'new_to_brand_purchases_clicks': res.get("newToBrandPurchasesClicks", ""),
                        # 'new_to_brand_sales_clicks': res.get("newToBrandSalesClicks", ""),
                        # 'new_to_brand_units_sold': res.get("newToBrandUnitsSold", ""),
                        # 'new_to_brand_units_sold_clicks': res.get("newToBrandUnitsSoldClicks", ""),
                        # 'purchases': res.get("purchases", ""),
                        # 'purchases_clicks': res.get("purchasesClicks", ""),
                        # 'purchases_promoted_clicks': res.get("purchasesPromotedClicks", ""),
                        # 'sales': res.get("sales", ""),
                        # 'sales_clicks': res.get("salesClicks", ""),
                        # 'sales_promoted_clicks': res.get("salesPromotedClicks", ""),
                        # 'units_sold': res.get("unitsSold", ""),
                        # 'units_sold_clicks': res.get("unitsSoldClicks", ""),
                        # 'video_complete_views': res.get("videoCompleteViews", ""),
                        # 'video_first_quartile_views': res.get("videoFirstQuartileViews", ""),
                        # 'video_midpoint_views': res.get("videoMidpointViews", ""),
                        # 'video_third_quartile_views': res.get("videoThirdQuartileViews", ""),
                        # 'video_unmutes': res.get("videoUnmutes", ""),
                        # 'viewability_rate': res.get("viewabilityRate", ""),
                        # 'view_click_through_rate': res.get("viewClickThroughRate", ""),
                        # 'marketplace_id': marketplace_id,
                        # 'marketplace': marketplace_name,
                        # 'profile_id': profile_id,
                        # 'created_at': datetime.now().timestamp(),
                        # 'updated_at': datetime.now().timestamp()
                        # # 'campaign_budget_amount': res.get("campaignBudgetAmount", ""),
                        # # 'campaign_status': res.get("campaignStatus", ""),
                        # # 'cost_type': res.get("costType", ""),
                        # # 'cumulative_reach': res.get("cumulativeReach", ""),
                        # # 'impressions_frequency_average': res.get("impressionsFrequencyAverage", ""),
                        # # 'new_to_brand_detail_page_view_clicks': res.get("newToBrandDetailPageViewClicks", ""),
                        # # 'new_to_brand_detail_page_view_rate': res.get("newToBrandDetailPageViewRate", ""),
                        # # 'new_to_brand_detail_page_views': res.get("newToBrandDetailPageViews", ""),
                        # # 'new_to_brand_detail_page_view_views':
                        # #     res.get("newToBrandDetailPageViewViews", ""),
                        # # 'new_to_brand_ecp_detail_page_view':
                        # #     res.get("newToBrandECPDetailPageView", ""),
                        # # 'new_to_brand_sales': res.get("newToBrandSales",""),
                    })

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'sdAdGroup':
                print("record type is sdAdGroup")
                table_name = SDAdGroupReport

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False
                        user_session.execute(delete(table_name).
                                             where(table_name.report_date == event_date,
                                                   table_name.campaign_id == res['campaignId']))
                        user_session.commit()

                        values_list.append({'system_event_process_id': event_id,
                                            'brand_id': '',
                                            'report_date': event_date,
                                            'add_to_cart': res.get('addToCart'),
                                            'add_to_cart_clicks': res.get('addToCartClicks'),
                                            'add_to_cart_rate': res.get('addToCartRate'),
                                            'add_to_cart_views': res.get('addToCartViews'),
                                            'ad_group_id': res.get('adGroupId'),
                                            'ad_group_name': res.get('adGroupName'),
                                            'bid_optimization': res.get('bidOptimization'),
                                            'branded_searches': res.get('brandedSearches'),
                                            'branded_searches_clicks': res.get('brandedSearchesClicks'),
                                            'branded_searches_views': res.get('brandedSearchesViews'),
                                            'branded_search_rate': res.get('brandedSearchRate'),
                                            'campaign_budget_currency_code': res.get('campaignBudgetCurrencyCode'),
                                            'campaign_id': res.get('campaignId'),
                                            'campaign_name': res.get('campaignName'),
                                            'clicks': res.get('clicks'),
                                            'cost': res.get('cost'),
                                            'detail_page_views': res.get('detailPageViews'),
                                            'detail_page_views_clicks': res.get('detailPageViewsClicks'),
                                            'e_cp_add_to_cart': res.get('eCPAddToCart'),
                                            'e_cp_brand_search': res.get('eCPBrandSearch'),
                                            'impressions': res.get('impressions'),
                                            'impressions_views': res.get('impressionsViews'),
                                            'lead_form_opens': res.get('leadFormOpens'),
                                            'leads': res.get('leads'),
                                            'link_outs': res.get('linkOuts'),
                                            'new_to_brand_purchases': res.get('newToBrandPurchases'),
                                            'new_to_brand_purchases_clicks': res.get('newToBrandPurchasesClicks'),
                                            'new_to_brand_sales': res.get('newToBrandSales'),
                                            'new_to_brand_sales_clicks': res.get('newToBrandSalesClicks'),
                                            'new_to_brand_units_sold': res.get('newToBrandUnitsSold'),
                                            'new_to_brand_units_sold_clicks': res.get('newToBrandUnitsSoldClicks'),
                                            'purchases': res.get('purchases'),
                                            'purchases_clicks': res.get('purchasesClicks'),
                                            'purchases_promoted_clicks': res.get('purchasesPromotedClicks'),
                                            'sales': res.get('sales'),
                                            'sales_clicks': res.get('salesClicks'),
                                            'sales_promoted_clicks': res.get('salesPromotedClicks'),
                                            'units_sold': res.get('unitsSold'),
                                            'units_sold_clicks': res.get('unitsSoldClicks'),
                                            'video_complete_views': res.get('videoCompleteViews'),
                                            'video_first_quartile_views': res.get('videoFirstQuartileViews'),
                                            'video_midpoint_views': res.get('videoMidpointViews'),
                                            'video_third_quartile_views': res.get('videoThirdQuartileViews'),
                                            'video_unmutes': res.get('videoUnmutes'),
                                            'viewability_rate': res.get('viewabilityRate'),
                                            'view_click_through_Rate': res.get('viewClickThroughRate'),
                                            'marketplace_id': marketplace_id,
                                            'marketplace': marketplace_name,
                                            'region': '',
                                            'profile_id': profile_id,
                                            'created_at': datetime.now().timestamp(),
                                            'updated_at': datetime.now().timestamp()})

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'sdPurchasedProduct':
                print("record type is adGroups")
                table_name = SdPurchasedProduct

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    no_data = False
                    user_session.execute(delete(table_name).
                                         where(table_name.report_date == event_date,
                                               table_name.campaign_id == res['campaignId']))
                    user_session.commit()

                    values_list.append({
                        'system_event_process_id': event_id,
                        'brand_id': '',
                        'report_date': event_date,
                        'ad_group_name': res.get('adGroupName'),
                        'ad_group_id': res.get('adGroupId'),
                        'asin_brand_halo': res.get('asinBrandHalo'),
                        'campaign_budget_currency_code': res.get('campaignBudgetCurrencyCode'),
                        'campaign_name': res.get('campaignName'),
                        'campaign_id': res.get('campaignId'),
                        'conversions_brand_halo': res.get('conversionsBrandHalo'),
                        'conversions_brand_halo_clicks': res.get('conversionsBrandHaloClicks'),
                        'promoted_asin': res.get('promotedAsin'),
                        'promoted_sku': res.get('promotedSku'),
                        'sales_brand_halo': res.get('salesBrandHalo'),
                        'sales_brand_halo_clicks': res.get('salesBrandHaloClicks'),
                        'units_sold_brand_halo': res.get('unitsSoldBrandHalo'),
                        'units_sold_brand_halo_clicks': res.get('unitsSoldBrandHaloClicks'),
                        'marketplace': marketplace_name,
                        'profile_id': profile_id,
                        'created_at': datetime.now().timestamp(),
                        'updated_at': datetime.now().timestamp()
                        # 'system_event_process_id': event_id,
                        #                 'report_date': event_date,
                        #                 'campaign_name': res['campaignName'],
                        #                 'campaign_id': res['campaignId'],
                        #                 'ad_group_id': res['adGroupId'],
                        #                 'ad_group_name': res['adGroupName'],
                        #                 'asin_brand_halo': res['asinBrandHalo'],
                        #                 'cost': res['cost'],
                        #                 'campaign_budget_currency_code': res['campaignBudgetCurrencyCode'],
                        #                 'conversions_brand_halo': res['conversionsBrandHalo'],
                        #                 'conversions_brand_halo_clicks': res['conversionsBrandHaloClicks'],
                        #                 'promoted_asin': res['promotedAsin'],
                        #                 'promoted_sku': res['promotedSku'],
                        #                 'sales_brand_halo': res['salesBrandHalo'],
                        #                 'sales_brand_halo_clicks':
                        #                     res['salesBrandHaloClicks'],
                        #                 'units_sold_brand_halo':
                        #                     res['unitsSoldBrandHalo'],
                        #                 'units_sold_brand_halo_clicks': res['unitsSoldBrandHaloClicks'],
                        #                 'marketplace_id': marketplace_id,
                        #                 'marketplace': marketplace_name,
                        #                 'profile_id': profile_id,
                        #                 'created_at': datetime.now().timestamp(),
                        #                 'updated_at': datetime.now().timestamp()
                    })

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'sdAdvertisedProduct':
                print("record type is productAds")
                table_name = AdvertisingDisplayProductAds

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False
                        user_session.execute(delete(table_name).
                                             where(table_name.report_date == event_date,
                                                   table_name.campaign_id == res['campaignId']))
                        user_session.commit()

                        values_list.append({'system_event_process_id': event_id,
                                            'report_date': event_date,
                                            'marketplace_id': marketplace_id,
                                            'brand_id': 0,
                                            'marketplace': marketplace_name,
                                            'profile_id': profile_id,
                                            'tactic_name': '',
                                            'tactic_type': '',
                                            'campaign_name': res['campaignName'],
                                            'campaign_id': res['campaignId'],
                                            'group_id': res['adGroupId'],
                                            'group_name': res['adGroupName'],
                                            'ad_id': res['adId'],
                                            'currency': res['currency'],
                                            'sku': res['sku'],
                                            'asin': res['asin'],
                                            'impressions': res['impressions'],
                                            'clicks': res['clicks'],
                                            'cost': res['cost'],
                                            'attributed_conversions1d': res['attributedConversions1d'],
                                            'attributed_conversions7d': res['attributedConversions7d'],
                                            'attributed_conversions14d': res['attributedConversions14d'],
                                            'attributed_conversions30d': res['attributedConversions30d'],
                                            'attributed_conversions_1d_same_sku': res['attributedConversions1dSameSKU'],
                                            'attributed_conversions_7d_same_sku': res['attributedConversions7dSameSKU'],
                                            'attributed_conversions_14d_same_sku':
                                                res['attributedConversions14dSameSKU'],
                                            'attributed_conversions_30d_same_sku':
                                                res['attributedConversions30dSameSKU'],
                                            'attributed_units_ordered1d': res['attributedUnitsOrdered1d'],
                                            'attributed_units_ordered7d': res['attributedUnitsOrdered7d'],
                                            'attributed_units_ordered14d': res['attributedUnitsOrdered14d'],
                                            'attributed_units_ordered30d': res['attributedUnitsOrdered30d'],
                                            'attributed_sales1d': res['attributedSales1d'],
                                            'attributed_sales7d': res['attributedSales7d'],
                                            'attributed_sales14d': res['attributedSales14d'],
                                            'attributed_sales30d': res['attributedSales30d'],
                                            'attributed_sales_1d_same_sku': res['attributedSales1dSameSKU'],
                                            'attributed_sales_7d_same_sku': res['attributedSales7dSameSKU'],
                                            'attributed_sales_14d_same_sku': res['attributedSales14dSameSKU'],
                                            'attributed_sales_30d_same_sku': res['attributedSales30dSameSKU'],
                                            'created_at': datetime.now().timestamp(),
                                            'updated_at': datetime.now().timestamp()})

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'asins':
                print("record type is asins")
                table_name = AdvertisingDisplayAsins

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)
                    if res['asin']:
                        no_data = False
                        user_session.execute(delete(table_name).
                                             where(table_name.report_date == event_date,
                                                   table_name.campaign_id == res['campaignId']))
                        user_session.commit()

                        values_list.append({'system_event_process_id': event_id,
                                            'brand_id': 0,
                                            'report_date': event_date,
                                            'tactic_name': '',
                                            'tactic_type': '',
                                            'campaign_name': res['campaignName'],
                                            'campaign_id': res['campaignId'],
                                            'group_id': res['adGroupId'],
                                            'group_name': res['adGroupName'],
                                            'currency': res['currency'],
                                            'sku': res['sku'],
                                            'asin': res['asin'],
                                            'other_asin': res['otherAsin'],
                                            'attributed_units_ordered1d_other_sku': res[
                                                'attributedUnitsOrdered1dOtherSKU'],
                                            'attributed_units_ordered7d_other_sku': res[
                                                'attributedUnitsOrdered7dOtherSKU'],
                                            'attributed_units_ordered14d_other_sku': res[
                                                'attributedUnitsOrdered14dOtherSKU'],
                                            'attributed_units_ordered30d_other_sku': res[
                                                'attributedUnitsOrdered30dOtherSKU'],
                                            'attributed_sales1d_other_sku': res['attributedSales1dOtherSKU'],
                                            'attributed_sales7d_other_sku': res['attributedSales7dOtherSKU'],
                                            'attributed_sales14d_other_sku': res['attributedSales14dOtherSKU'],
                                            'attributed_sales30d_other_sku': res['attributedSales30dOtherSKU'],
                                            'marketplace_id': marketplace_id,
                                            'marketplace': marketplace_name,
                                            'profile_id': profile_id,
                                            'created_at': datetime.now().timestamp(),
                                            'updated_at': datetime.now().timestamp()})

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'targets':
                print("record type is targets")
                table_name = AdvertisingDisplayTargets

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False
                        user_session.execute(delete(table_name).
                                             where(table_name.report_date == event_date,
                                                   table_name.campaign_id == res['campaignId']))
                        user_session.commit()

                        values_list.append({'system_event_process_id': event_id,
                                            'report_date': event_date,
                                            'marketplace_id': marketplace_id,
                                            'marketplace': marketplace_name,
                                            'profile_id': profile_id,
                                            'tactic_name': '',
                                            'tactic_type': '',
                                            'campaign_name': res['campaignName'],
                                            'campaign_id': res['campaignId'],
                                            'target_id': res['targetId'],
                                            'targeting_expression': res['targetingExpression'],
                                            'targeting_text': res['targetingText'],
                                            'targeting_type': res['targetingType'],
                                            'impressions': res['impressions'],
                                            'clicks': res['clicks'],
                                            'cost': res['cost'],
                                            'attributed_conversions1d': res['attributedConversions1d'],
                                            'attributed_conversions7d': res['attributedConversions7d'],
                                            'attributed_conversions14d': res['attributedConversions14d'],
                                            'attributed_conversions30d': res['attributedConversions30d'],
                                            'attributed_conversions_1d_same_sku': res['attributedConversions1dSameSKU'],
                                            'attributed_conversions_7d_same_sku': res['attributedConversions7dSameSKU'],
                                            'attributed_conversions_14d_same_sku':
                                                res['attributedConversions14dSameSKU'],
                                            'attributed_conversions_30d_same_sku':
                                                res['attributedConversions30dSameSKU'],
                                            'attributed_units_ordered1d': res['attributedUnitsOrdered1d'],
                                            'attributed_units_ordered7d': res['attributedUnitsOrdered7d'],
                                            'attributed_units_ordered14d': res['attributedUnitsOrdered14d'],
                                            'attributed_units_ordered30d': res['attributedUnitsOrdered30d'],
                                            'attributed_sales1d': res['attributedSales1d'],
                                            'attributed_sales7d': res['attributedSales7d'],
                                            'attributed_sales14d': res['attributedSales14d'],
                                            'attributed_sales30d': res['attributedSales30d'],
                                            'attributed_sales_1d_same_sku': res['attributedSales1dSameSKU'],
                                            'attributed_sales_7d_same_sku': res['attributedSales7dSameSKU'],
                                            'attributed_sales_14d_same_sku': res['attributedSales14dSameSKU'],
                                            'attributed_sales_30d_same_sku': res['attributedSales30dSameSKU'],
                                            'created_at': datetime.now().timestamp(),
                                            'updated_at': datetime.now().timestamp()})

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'sdTargeting':
                print("record type is sdTargeting")
                table_name = SDTargeting
                ad_list_data = get_ad_list_data(user_session)

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False
                        user_session.execute(delete(table_name).
                                             where(table_name.report_date == event_date,
                                                   table_name.campaign_id == res['campaignId']))
                        user_session.commit()
                        sip_medium = ''
                        sip_destination = ''
                        sip_destination_url = ''
                        for x in ad_list_data:
                            if x.get('ad_key', '') == str(res.get("adGroupId", "")) + "-" + str(
                                    res.get("campaignId", "")):
                                sip_medium = x.get('ad_type', '')
                                sip_destination = x.get('landing_page_type', '')
                                sip_destination_url = x.get('landing_page_url', '')
                                break
                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': '',
                            'report_date': event_date,
                            'add_to_cart': res.get('addToCart'),
                            'add_to_cart_clicks': res.get('addToCartClicks'),
                            'add_to_cart_rate': res.get('addToCartRate'),
                            'add_to_cart_views': res.get('addToCartViews'),
                            'ad_group_id': res.get('adGroupId'),
                            'ad_group_name': res.get('adGroupName'),
                            'branded_searches': res.get('brandedSearches'),
                            'branded_searches_clicks': res.get('brandedSearchesClicks'),
                            'branded_searches_views': res.get('brandedSearchesViews'),
                            'branded_search_rate': res.get('brandedSearchRate'),
                            'campaign_budget_currency_code': res.get('campaignBudgetCurrencyCode'),
                            'campaign_id': res.get('campaignId'),
                            'campaign_name': res.get('campaignName'),
                            'clicks': res.get('clicks'),
                            'cost': res.get('cost'),
                            'detail_page_views': res.get('detailPageViews'),
                            'detail_page_views_clicks': res.get('detailPageViewsClicks'),
                            'e_cp_add_to_cart': res.get('eCPAddToCart'),
                            'e_cp_brand_search': res.get('eCPBrandSearch'),
                            'impressions': res.get('impressions'),
                            'impressions_views': res.get('impressionsViews'),
                            'new_to_brand_purchases': res.get('newToBrandPurchases'),
                            'new_to_brand_purchases_clicks': res.get('newToBrandPurchasesClicks'),
                            'new_to_brand_sales': res.get('newToBrandSales'),
                            'new_to_brand_sales_clicks': res.get('newToBrandSalesClicks'),
                            'new_to_brand_units_sold': res.get('newToBrandUnitsSold'),
                            'new_to_brand_units_sold_clicks': res.get('newToBrandUnitsSoldClicks'),
                            'purchases': res.get('purchases'),
                            'purchases_clicks': res.get('purchasesClicks'),
                            'purchases_promoted_clicks': res.get('purchasesPromotedClicks'),
                            'sales': res.get('sales'),
                            'sales_clicks': res.get('salesClicks'),
                            'sales_promoted_clicks': res.get('salesPromotedClicks'),
                            'targeting_expression': res.get('targetingExpression'),
                            'targeting_id': res.get('targetingId'),
                            'targeting_text': res.get('targetingText'),
                            'units_sold': res.get('unitsSold'),
                            'units_sold_clicks': res.get('unitsSoldClicks'),
                            'video_complete_views': res.get('videoCompleteViews'),
                            'ad_keyword_status': res.get('adKeywordStatus'),
                            'video_first_quartile_views': '',
                            'video_midpoint_views': '',
                            'video_third_quartile_views': '',
                            'video_unmutes': '',
                            'view_ability_rate': '',
                            'view_click_through_rate': '',
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': datetime.now().timestamp(),
                            'updated_at': datetime.now().timestamp(),
                        })

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

        elif campaign_type in [SB_CAMPAIGN, 'SPONSORED_BRANDS']:
            print('Its SB report')
            if report_name == 'sbCampaigns':
                print("record type is campaign")
                table_name = SBCampaign

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    # if res['impressions'] and int(res['impressions']) > 0:
                    no_data = False
                    user_session.execute(delete(table_name).
                                         where(table_name.report_date == event_date,
                                               table_name.campaign_id == res['campaignId']))
                    user_session.commit()
                    # print(sb_campaigns_list)
                    values_list.append({'system_event_process_id': event_id,
                                        'report_date': event_date,
                                        'add_to_cart': res.get("addToCart", ""),
                                        'add_to_cart_clicks': res.get("addToCartClicks", ""),
                                        'add_to_cart_rate': res.get("addToCartRate", ""),
                                        'branded_searches': res.get('brandedSearches', ''),
                                        'branded_searches_clicks': res.get('brandedSearchesClicks', ''),
                                        'campaign_budget_amount': res.get('campaignBudgetAmount', ''),
                                        'campaign_budget_currency_code': res.get('campaignBudgetCurrencyCode', ''),
                                        'campaign_budget_type': res.get('campaignBudgetType', ''),
                                        'campaign_id': res.get('campaignId', ''),
                                        'campaign_name': res.get('campaignName', ''),
                                        'campaign_status': res.get('campaignStatus', ''),
                                        'clicks': res.get('clicks', ''),
                                        'cost': res.get('cost', ''),
                                        'cost_type': res.get('costType', ''),
                                        # 'ad_format': sb_campaigns_list.get(str(res.get('campaignId','')), ''),
                                        'detail_page_views': res.get(
                                            'detailPageViews', ''),
                                        'detail_page_views_clicks': res.get('detailPageViewsClicks', ''),
                                        'e_cp_add_to_cart': res.get('eCPAddToCart', ''),
                                        'impressions': res.get('impressions', ''),
                                        'new_to_brand_detail_page_view_rate': res.get(
                                            'newToBrandDetailPageViewRate', ''),
                                        'new_to_brand_detail_page_views': res.get('newToBrandDetailPageViews', ''),
                                        'new_to_brand_detail_page_views_clicks': res.get(
                                            'newToBrandDetailPageViewsClicks', ''),
                                        'new_to_brand_ecp_detail_page_view': res.get(
                                            'newToBrandECPDetailPageView', ''),
                                        'new_to_brand_purchases': res.get('newToBrandPurchases', ''),
                                        'new_to_brand_purchases_clicks': res.get(
                                            'newToBrandPurchasesClicks', ''),
                                        'new_to_brand_purchases_percentage': res.get(
                                            'newToBrandPurchasesPercentage', ''),
                                        'new_to_brand_purchases_rate': res.get(
                                            'newToBrandPurchasesRate', ''),
                                        'new_to_brand_sales': res.get('newToBrandSales', ''),
                                        'new_to_brand_sales_clicks': res.get('newToBrandSalesClicks', ''),
                                        'new_to_brand_sales_percentage': res.get('newToBrandSalesPercentage', ''),
                                        'new_to_brand_units_sold': res.get('newToBrandUnitsSold', ''),
                                        'new_to_brand_units_sold_clicks': res.get('newToBrandUnitsSoldClicks', ''),
                                        'new_to_brand_units_sold_percentage': res.get('newToBrandUnitsSoldPercentage',
                                                                                      ''),
                                        'purchases': res.get('purchases', ''),
                                        'purchases_clicks': res.get('purchasesClicks', ''),
                                        'purchases_promoted': res.get('purchasesPromoted', ''),
                                        'sales': res.get('sales', ''),
                                        'sales_clicks': res.get('salesClicks', ''),
                                        'sales_promoted': res.get('salesPromoted', ''),
                                        'top_of_search_impression_share': res.get('topOfSearchImpressionShare', ''),
                                        'units_sold': res.get('unitsSold', ''),
                                        'units_sold_clicks': res.get('unitsSoldClicks', ''),
                                        'video5_second_view_tate': res.get('video5SecondViewRate', ''),
                                        'video5_second_views': res.get('video5SecondViews', ''),
                                        'video_complete_views': res.get('videoCompleteViews', ''),
                                        'video_first_quartile_views': res.get('videoFirstQuartileViews', ''),
                                        'video_midpoint_views': res.get('videoMidpointViews', ''),
                                        'video_third_quartile_views': res.get('videoThirdQuartileViews', ''),
                                        'video_unmutes': res.get('videoUnmutes', ''),
                                        'viewability_rate': res.get('viewabilityRate', ''),
                                        'viewable_impressions': res.get('viewableImpressions', ''),
                                        'view_click_through_rate': res.get('viewClickThroughRate', ''),
                                        'marketplace_id': marketplace_id,
                                        'marketplace': marketplace_name,
                                        'profile_id': profile_id,
                                        'created_at': datetime.now().timestamp(),
                                        'updated_at': datetime.now().timestamp()})

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'sbAdGroup':
                print("record type is sbAdGroup")
                table_name = AdvertisingBrandsAdGroups

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False
                        user_session.execute(delete(table_name).
                                             where(table_name.report_date == event_date,
                                                   table_name.campaign_id == res['campaignId'],
                                                   table_name.ad_group_id == res['adGroupId']))
                        user_session.commit()

                        # values_list.append({'system_event_process_id': event_id,
                        #                     'report_date': event_date,
                        #                     'campaign_name': res['campaignName'],
                        #                     'campaign_id': res['campaignId'],
                        #                     'campaign_status': res['campaignStatus'],
                        #                     'campaign_budget': res['campaignBudget'],
                        #                     'campaign_budget_type': res['campaignBudgetType'],
                        #                     'group_id': res['adGroupId'],
                        #                     'group_name': res['adGroupName'],
                        #                     'clicks': res['clicks'],
                        #                     'impressions': res['impressions'],
                        #                     'cost': res['cost'],
                        #                     'attributed_detail_page_views_clicks_14d': res[
                        #                         'attributedDetailPageViewsClicks14d'],
                        #                     'attributed_sales_14d': res['attributedSales14d'],
                        #                     'attributed_sales_14d_same_sku': res['attributedSales14dSameSKU'],
                        #                     'attributed_conversions_14d': res['attributedConversions14d'],
                        #                     'attributed_conversions_14d_same_sku': res[
                        #                         'attributedConversions14dSameSKU'],
                        #                     'attributed_orders_new_to_brand_14d': res['attributedOrdersNewToBrand14d'],
                        #                     'attributed_orders_new_to_brand_percentage_14d': res[
                        #                         'attributedOrdersNewToBrandPercentage14d'],
                        #                     'attributed_order_rate_new_to_brand_14d': res[
                        #                         'attributedOrderRateNewToBrand14d'],
                        #                     'attributed_sales_new_to_brand_14d': res['attributedSalesNewToBrand14d'],
                        #                     'attributed_sales_new_to_brand_percentage_14d': res[
                        #                         'attributedSalesNewToBrandPercentage14d'],
                        #                     'attributed_units_ordered_new_to_brand_14d': res[
                        #                         'attributedUnitsOrderedNewToBrand14d'],
                        #                     'attributed_units_ordered_new_to_brand_percentage_14d': res[
                        #                         'attributedUnitsOrderedNewToBrandPercentage14d'],
                        #                     'units_sold_14d': res['unitsSold14d'],
                        #                     'dpv_14d': res['dpv14d'],
                        #                     'marketplace_id': marketplace_id,
                        #                     'created_at': datetime.now().timestamp(),
                        #                     'updated_at': datetime.now().timestamp()})
                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': '',
                            'report_date': event_date,
                            'add_to_cart': res.get('addToCart'),
                            'add_to_cart_clicks': res.get('addToCartClicks'),
                            'add_to_cart_rate': res.get('addToCartRate'),
                            'ad_group_name': res.get('adGroupName'),
                            'ad_group_id': res.get('adGroupId'),
                            'ad_status': res.get('adStatus'),
                            'branded_searches': res.get('brandedSearches'),
                            'branded_searches_clicks': res.get('brandedSearchesClicks'),
                            'campaign_budget_amount': res.get('campaignBudgetAmount'),
                            'campaign_budget_currency_code': res.get('campaignBudgetCurrencyCode'),
                            'campaign_budget_type': res.get('campaignBudgetType'),
                            'campaign_id': res.get('campaignId'),
                            'campaign_name': res.get('campaignName'),
                            'campaign_status': res.get('campaignStatus'),
                            'clicks': res.get('clicks'),
                            'cost': res.get('cost'),
                            'cost_type': res.get('costType'),
                            'detail_page_views': res.get('detailPageViews'),
                            'detail_page_views_clicks': res.get('detailPageViewsClicks'),
                            'e_cp_add_to_cart': res.get('eCPAddToCart'),
                            'impressions': res.get('impressions'),
                            'new_to_brand_detail_page_view_rate': res.get('newToBrandDetailPageViewRate'),
                            'new_to_brand_detail_page_views': res.get('newToBrandDetailPageViews'),
                            'new_to_brand_detail_page_views_clicks': res.get('newToBrandDetailPageViewsClicks'),
                            'new_to_brand_ecp_detail_page_view': res.get('newToBrandECPDetailPageView'),
                            'new_to_brand_purchases': res.get('newToBrandPurchases'),
                            'new_to_brand_purchases_clicks': res.get('newToBrandPurchasesClicks'),
                            'new_to_brand_purchases_percentage': res.get('newToBrandPurchasesPercentage'),
                            'new_to_brand_purchases_rate': res.get('newToBrandPurchasesRate'),
                            'new_to_brand_sales': res.get('newToBrandSales'),
                            'new_to_brand_sales_clicks': res.get('newToBrandSalesClicks'),
                            'new_to_brand_sales_percentage': res.get('newToBrandSalesPercentage'),
                            'new_to_brand_Units_sold': res.get('newToBrandUnitsSold'),
                            'new_to_brand_Units_sold_clicks': res.get('newToBrandUnitsSoldClicks'),
                            'new_to_brand_Units_sold_percentage': res.get('newToBrandUnitsSoldPercentage'),
                            'purchases': res.get('purchases'),
                            'purchases_clicks': res.get('purchasesClicks'),
                            'purchases_promoted': res.get('purchasesPromoted'),
                            'sales': res.get('sales'),
                            'sales_clicks': res.get('salesClicks'),
                            'sales_promoted': res.get('salesPromoted'),
                            'units_sold': res.get('unitsSold'),
                            'units_sold_clicks': res.get('unitsSoldClicks'),
                            'video5_second_view_rate': res.get('video5SecondViewRate'),
                            'video5_second_views': res.get('video5SecondViews'),
                            'video_complete_views': res.get('videoCompleteViews'),
                            'video_first_quartile_views': res.get('videoFirstQuartileViews'),
                            'video_midpoint_views': res.get('videoMidpointViews'),
                            'video_third_quartile_views': res.get('videoThirdQuartileViews'),
                            'video_unmutes': res.get('videoUnmutes'),
                            'viewability_rate': res.get('viewabilityRate'),
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'region': '',
                            'profile_id': profile_id,
                            'created_at': datetime.now().timestamp(),
                            'updated_at': datetime.now().timestamp()
                        })

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'sbPurchasedProduct':
                print("record type is sbPurchasedProduct")
                table_name = SBPurchasedProduct

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['purchased_asin']:
                        no_data = False
                        user_session.execute(delete(table_name).
                                             where(table_name.report_date == event_date,
                                                   table_name.campaign_id == res['campaignId'],
                                                   table_name.group_id == res['adGroupId']))
                        user_session.commit()

                        values_list.append({'system_event_process_id': event_id,
                                            'brand_id': 0,
                                            'report_date': event_date,
                                            'budget_currency': res['budgetCurrency'],
                                            'attribution_type': res['attributionType'],
                                            'purchased_asin': res['purchasedAsin'],
                                            'product_name': res['productName'],
                                            'product_category': res['productCategory'],
                                            'orders14d': res['orders14d'],
                                            'units_sold14d': res.get('unitsSold14d', 0),
                                            'new_to_brand_sales14d': res['newToBrandSales14d'],
                                            'new_to_brand_orders14d': res['newToBrandOrders14d'],
                                            'new_to_brand_purchases14d': res['newToBrandPurchases14d'],
                                            'new_to_brand_units_sold14d': res['newToBrandUnitsSold14d'],
                                            'new_to_brand_sales_percentage14d': res['newToBrandSalesPercentage14d'],
                                            'new_to_brand_orders_percentage14d': res['newToBrandOrdersPercentage14d'],
                                            'new_to_brand_purchases_percentage14d': res[
                                                'newToBrandPurchasesPercentage14d'],
                                            'new_to_brand_units_sold_percentage14d': res[
                                                'newToBrandUnitsSoldPercentage14d'],
                                            'sales14d': res['sales14d'],
                                            'campaign_budget_currency_code': res['campaignBudgetCurrencyCode'],
                                            'campaign_name': res['campaignName'],
                                            'ad_group_name': res['adGroupName'],
                                            'marketplace_id': marketplace_id,
                                            'marketplace': marketplace_name,
                                            'profile_id': profile_id,
                                            'created_at': datetime.now().timestamp(),
                                            'updated_at': datetime.now().timestamp()})

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'sbTargeting':
                print("record type is SBTargeting")
                table_name = SBTargeting

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['campaignId']:
                        no_data = False
                        user_session.execute(delete(table_name).
                                             where(table_name.report_date == event_date,
                                                   table_name.campaign_id == res['campaignId']))
                        user_session.commit()

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': res['brandId'],
                            'add_to_cart': res['addToCart'],
                            'add_to_cart_clicks': res['addToCartClicks'],
                            'add_to_cart_rate': res['addToCartRate'],
                            'ad_group_id': res['adGroupId'],
                            'ad_group_name': res['adGroupName'],
                            'branded_searches': res['brandedSearches'],
                            'branded_searches_clicks': res['brandedSearchesClicks'],
                            'campaign_budget_amount': res['campaignBudgetAmount'],
                            'campaign_budget_currency_code': res['campaignBudgetCurrencyCode'],
                            'campaign_budget_type': res['campaignBudgetType'],
                            'campaign_id': res['campaignId'],
                            'campaign_name': res['campaignName'],
                            'clicks': res['clicks'],
                            'campaign_status': res['campaignStatus'],
                            'units_sold': res['unitsSold'],
                            'cost': res['cost'],
                            'cost_type': res['costType'],
                            'detail_page_views': res['detailPageViews'],
                            'detail_page_views_clicks': res['detailPageViewsClicks'],
                            'e_cp_add_to_cart': res['eCpAddToCart'],
                            'impressions': res['impressions'],
                            'keyword_bid': res['keywordBid'],
                            'keyword_id': res['keywordId'],
                            'ad_keyword_status': res['adKeywordStatus'],
                            'keyword_text': res['keywordText'],
                            'keyword_type': res['keywordType'],
                            'match_type': res['matchType'],
                            'new_to_brand_detail_page_view_rate': res['newToBrandDetailPageViewRate'],
                            'new_to_brand_detail_page_views': res['newToBrandDetailPageViews'],
                            'new_to_brand_detail_page_views_clicks': res['newToBrandDetailPageViewsClicks'],
                            'new_to_brand_purchases': res['newToBrandPurchases'],
                            'new_to_brand_purchases_clicks': res['newToBrandPurchasesClicks'],
                            'new_to_brand_ecp_detail_page_view': res['newToBrandEcpDetailPageView'],
                            'new_to_brand_purchases_percentage': res['newToBrandPurchasesPercentage'],
                            'new_to_brand_purchases_rate': res['newToBrandPurchasesRate'],
                            'new_to_brand_sales': res['newToBrandSales'],
                            'new_to_brand_sales_clicks': res['newToBrandSalesClicks'],
                            'new_to_brand_sales_percentage': res['newToBrandSalesPercentage'],
                            'new_to_brand_units_sold': res['newToBrandUnitsSold'],
                            'new_to_brand_units_sold_clicks': res['newToBrandUnitsSoldClicks'],
                            'new_to_brand_units_sold_percentage': res['newToBrandUnitsSoldPercentage'],
                            'purchases': res['purchases'],
                            'purchases_clicks': res['purchasesClicks'],
                            'purchases_promoted': res['purchasesPromoted'],
                            'sales': res['sales'],
                            'sales_clicks': res['salesClicks'],
                            'sales_promoted': res['salesPromoted'],
                            'targeting_expression': res['targetingExpression'],
                            'targeting_id': res['targetingId'],
                            'targeting_text': res['targetingText'],
                            'targeting_type': res['targetingType'],
                            'top_of_search_impression_share': res['topOfSearchImpressionShare'],
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': datetime.now().timestamp(),
                            'updated_at': datetime.now().timestamp()
                        })

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'sbCampaignPlacement':
                print("record type is sbCampaignPlacement")
                table_name = SBCampaignPlacement

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['campaignId']:
                        no_data = False
                        user_session.execute(delete(table_name).
                                             where(table_name.report_date == event_date,
                                                   table_name.campaign_id == res['campaignId']))
                        user_session.commit()

                        values_list.append({
                            'system_event_process_id': None,
                            'brand_id': '',
                            'report_date': event_date,
                            'add_to_cart': res.get('addToCart'),
                            'add_to_cart_clicks': res.get('addToCartClicks'),
                            'add_to_cart_rate': res.get('addToCartRate'),
                            'branded_searches': res.get('brandedSearches'),
                            'branded_searches_clicks': res.get('brandedSearchesClicks'),
                            'campaign_budget_amount': res.get('campaignBudgetAmount'),
                            'campaign_budget_currency_code': res.get('campaignBudgetCurrencyCode'),
                            'campaign_budget_type': res.get('campaignBudgetType'),
                            'campaign_id': res.get('campaignId'),
                            'campaign_name': res.get('campaignName'),
                            'campaign_status': res.get('campaignStatus'),
                            'clicks': res.get('clicks'),
                            'cost': res.get('cost'),
                            'cost_type': res.get('costType'),
                            'detail_page_views': res.get('detailPageViews'),
                            'detail_page_views_clicks': res.get('detailPageViewsClicks'),
                            'e_cp_add_to_cart': res.get('eCPAddToCart'),
                            'impressions': res.get('impressions'),
                            'new_to_brand_detail_page_view_rate': res.get('newToBrandDetailPageViewRate'),
                            'new_to_brand_detail_page_views': res.get('newToBrandDetailPageViews'),
                            'new_to_brand_detail_page_views_clicks': res.get('newToBrandDetailPageViewsClicks'),
                            'new_to_brand_ecp_detail_page_view': res.get('newToBrandECPDetailPageView'),
                            'new_to_brand_purchases': res.get('newToBrandPurchases'),
                            'new_to_brand_purchases_clicks': res.get('newToBrandPurchasesClicks'),
                            'new_to_brand_purchases_percentage': res.get('newToBrandPurchasesPercentage'),
                            'new_to_brand_purchases_rate': res.get('newToBrandPurchasesRate'),
                            'new_to_brand_sales': res.get('newToBrandSales'),
                            'new_to_brand_sales_clicks': res.get('newToBrandSalesClicks'),
                            'new_to_brand_sales_percentage': res.get('newToBrandSalesPercentage'),
                            'new_to_brand_units_sold': res.get('newToBrandUnitsSold'),
                            'new_to_brand_units_sold_clicks': res.get('newToBrandUnitsSoldClicks'),
                            'new_to_brand_units_sold_percentage': res.get('newToBrandUnitsSoldPercentage'),
                            'purchases': res.get('purchases'),
                            'purchases_clicks': res.get('purchasesClicks'),
                            'purchases_promoted': res.get('purchasesPromoted'),
                            'sales': res.get('sales'),
                            'sales_clicks': res.get('salesClicks'),
                            'sales_promoted': res.get('salesPromoted'),
                            'units_sold': res.get('unitsSold'),
                            'units_sold_clicks': res.get('unitsSoldClicks'),
                            'video5_second_view_rate': res.get('video5SecondViewRate'),
                            'video5_second_views': res.get('video5SecondViews'),
                            'video_complete_views': res.get('videoCompleteViews'),
                            'video_first_quartile_views': res.get('videoFirstQuartileViews'),
                            'video_midpoint_views': res.get('videoMidpointViews'),
                            'video_third_quartile_views': res.get('videoThirdQuartileViews'),
                            'video_unmutes': res.get('videoUnmutes'),
                            'viewability_rate': res.get('viewabilityRate'),
                            'viewable_impressions': res.get('viewableImpressions'),
                            'view_click_through_rate': res.get('viewClickThroughRate'),
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': datetime.now().timestamp(),
                            'updated_at': datetime.now().timestamp()
                            # 'system_event_process_id': event_id,
                            # 'add_to_cart': res['addToCart'],
                            # 'add_to_cart_clicks': res['addToCartClicks'],
                            # 'add_to_cart_rate': res['addToCartRate'],
                            # 'branded_searches': res['brandedSearches'],
                            # 'branded_searches_clicks': res['brandedSearchesClicks'],
                            # 'campaign_budget_amount': res['campaignBudgetAmount'],
                            # 'campaign_budget_currency_code': res['campaignBudgetCurrencyCode'],
                            # 'campaign_budget_type': res['campaignBudgetType'],
                            # 'campaign_id': res['campaignId'],
                            # 'campaign_name': res['campaignName'],
                            # 'campaign_status': res['campaignStatus'],
                            # 'clicks': res['clicks'],
                            # 'cost': res['cost'],
                            # 'cost_type': res['costType'],
                            # 'detail_page_views': res['detailPageViews'],
                            # 'detail_page_views_clicks': res['detailPageViewsClicks'],
                            # 'e_cp_add_to_cart': res['eCpAddToCart'],
                            # 'impressions': res['impressions'],
                            # 'new_to_brand_detail_page_view_rate': res['newToBrandDetailPageViewRate'],
                            # 'new_to_brand_detail_page_views': res['newToBrandDetailPageViews'],
                            # 'new_to_brand_detail_page_views_clicks': res['newToBrandDetailPageViewsClicks'],
                            # 'new_to_brand_ecp_detail_page_view': res['newToBrandEcpDetailPageView'],
                            # 'new_to_brand_purchases': res['newToBrandPurchases'],
                            # 'new_to_brand_purchases_clicks': res['newToBrandPurchasesClicks'],
                            # 'new_to_brand_purchases_percentage': res['newToBrandPurchasesPercentage'],
                            # 'new_to_brand_purchases_rate': res['newToBrandPurchasesRate'],
                            # 'new_to_brand_sales': res['newToBrandSales'],
                            # 'new_to_brand_sales_clicks': res['newToBrandSalesClicks'],
                            # 'new_to_brand_sales_percentage': res['newToBrandSalesPercentage'],
                            # 'new_to_brand_units_sold': res['newToBrandUnitsSold'],
                            # 'new_to_brand_units_sold_clicks': res['newToBrandUnitsSoldClicks'],
                            # 'new_to_brand_units_sold_percentage': res['newToBrandUnitsSoldPercentage'],
                            # 'purchases': res['purchases'],
                            # 'purchases_clicks': res['purchasesClicks'],
                            # 'purchases_promoted': res['purchasesPromoted'],
                            # 'sales': res['sales'],
                            # 'sales_clicks': res['salesClicks'],
                            # 'sales_promoted': res['salesPromoted'],
                            # 'units_sold': res['unitsSold'],
                            # 'units_sold_clicks': res['unitsSoldClicks'],
                            # 'video5_second_view_tate': res['video5SecondViewTate'],
                            # 'video5_second_views': res['video5SecondViews'],
                            # 'video_complete_views': res['videoCompleteViews'],
                            # 'video_first_quartile_views': res['videoFirstQuartileViews'],
                            # 'video_midpoint_views': res['videoMidpointViews'],
                            # 'video_third_quartile_views': res['videoThirdQuartileViews'],
                            # 'video_unmutes': res['videoUnmutes'],
                            # 'viewability_rate': res['viewabilityRate'],
                            # 'viewable_impressions': res['viewableImpressions'],
                            # 'view_click_through_rate': res['viewClickThroughRate'],
                            # 'marketplace_id': marketplace_id,
                            # 'marketplace': marketplace_name,
                            # 'profile_id': profile_id,
                            # 'created_at': datetime.now().timestamp(),
                            # 'updated_at': datetime.now().timestamp()
                        })

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'keywords':
                print("record type is keywords")
                table_name = AdvertisingBrandsKeywords

                user_session.execute(delete(table_name).
                                     where(table_name.report_date == event_date))
                user_session.commit()

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({'system_event_process_id': event_id,
                                            'report_date': event_date,
                                            'campaign_name': res['campaignName'],
                                            'campaign_id': res['campaignId'],
                                            'campaign_status': res['campaignStatus'],
                                            'campaign_budget': res['campaignBudget'],
                                            'campaign_budget_type': res['campaignBudgetType'],
                                            'group_id': res['adGroupId'],
                                            'group_name': res['adGroupName'],
                                            'keyword_id': res['keywordId'],
                                            'keyword_text': res['keywordText'],
                                            'keyword_status': res['keywordStatus'],
                                            'keyword_bid': res['keywordBid'],
                                            'match_type': res['matchType'],
                                            'clicks': res['clicks'],
                                            'impressions': res['impressions'],
                                            'cost': res['cost'],
                                            'search_term_impression_rank': res['searchTermImpressionRank'],
                                            'targeting_expression': res['targetingExpression'],
                                            'targeting_text': res['targetingText'],
                                            'targeting_type': res['targetingType'],
                                            'attributed_detail_page_views_clicks_14d': res[
                                                'attributedDetailPageViewsClicks14d'],
                                            'attributed_sales_14d': res['attributedSales14d'],
                                            'attributed_sales_14d_same_sku': res['attributedSales14dSameSKU'],
                                            'attributed_conversions_14d': res['attributedConversions14d'],
                                            'attributed_conversions_14d_same_sku': res[
                                                'attributedConversions14dSameSKU'],
                                            'attributed_orders_new_to_brand_14d': res['attributedOrdersNewToBrand14d'],
                                            'attributed_orders_new_to_brand_percentage_14d': res[
                                                'attributedOrdersNewToBrandPercentage14d'],
                                            'attributed_order_rate_new_to_brand_14d': res[
                                                'attributedOrderRateNewToBrand14d'],
                                            'attributed_sales_new_to_brand_14d': res['attributedSalesNewToBrand14d'],
                                            'attributed_sales_new_to_brand_percentage_14d': res[
                                                'attributedSalesNewToBrandPercentage14d'],
                                            'attributed_units_ordered_new_to_brand_14d': res[
                                                'attributedUnitsOrderedNewToBrand14d'],
                                            'attributed_units_ordered_new_to_brand_percentage_14d': res[
                                                'attributedUnitsOrderedNewToBrandPercentage14d'],
                                            'units_sold_14d': res['unitsSold14d'],
                                            'dpv_14d': res['dpv_14d'],
                                            'marketplace_id': marketplace_id,
                                            'marketplace': marketplace_name,
                                            'created_at': datetime.now().timestamp(),
                                            'updated_at': datetime.now().timestamp()})

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'sbSearchTerm':

                print("record type is sbSearchTerm")
                table_name = SBSearchTremReport

                user_session.execute(delete(table_name).
                                     where(table_name.report_date == event_date))
                user_session.commit()

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'report_date': event_date,
                            'ad_group_name': res.get('adGroupName'),
                            'ad_group_id': res.get('adGroupId'),
                            'campaign_budget_amount': res.get('campaignBudgetAmount'),
                            'campaign_budget_currency_code': res.get('campaignBudgetCurrencyCode'),
                            'campaign_budget_type': res.get('campaignBudgetType'),
                            'campaign_id': res.get('campaignId'),
                            'campaign_name': res.get('campaignName'),
                            'campaign_status': res.get('campaignStatus'),
                            'clicks': res.get('clicks'),
                            'cost': res.get('cost'),
                            'cost_type': res.get('costType'),
                            'impressions': res.get('impressions'),
                            'keyword_bid': res.get('keywordBid'),
                            'keyword_id': res.get('keywordId'),
                            'keyword': res.get('keywordText'),
                            'match_type': res.get('matchType'),
                            'purchases': res.get('purchases'),
                            'purchases_clicks': res.get('purchasesClicks'),
                            'sales': res.get('sales'),
                            'sales_clicks': res.get('salesClicks'),
                            'search_term': res.get('searchTerm'),
                            'units_sold': res.get('unitsSold'),
                            'video5_second_view_rate': res.get('video5SecondViewRate'),
                            'video5_second_views': res.get('video5SecondViews'),
                            'video_complete_views': res.get('videoCompleteViews'),
                            'video_first_quartile_views': res.get('videoFirstQuartileViews'),
                            'video_midpoint_views': res.get('videoMidpointViews'),
                            'video_third_quartile_views': res.get('videoThirdQuartileViews'),
                            'video_unmutes': res.get('videoUnmutes'),
                            'view_ability_rate': res.get('viewabilityRate'),
                            'viewable_impressions': res.get('viewableImpressions'),
                            'view_click_through_rate': res.get('viewClickThroughRate'),
                            'marketplace_id': res.get('marketplaceId'),
                            'marketplace': res.get('marketplace'),
                            'region': res.get('region', ''),
                            'profile_id': res.get('profileId'),
                            'created_at': datetime.now().timestamp(),
                            'updated_at': datetime.now().timestamp()
                            # 'system_event_process_id': event_id,
                            # 'brand_id': 0,
                            # 'report_date': event_date,
                            # 'ad_group_name': res.get('adGroupName'),
                            # 'ad_group_id': res.get('adGroupId'),
                            # 'campaign_budget_amount': res.get('campaignBudgetAmount'),
                            # 'campaign_budget_currency_code': res.get('campaignBudgetCurrencyCode'),
                            # 'campaign_budget_type': res.get('campaignBudgetType'),
                            # 'campaign_id': res.get('campaignId'),
                            # 'campaign_name': res.get('campaignName'),
                            # 'campaign_status': res.get('campaignStatus'),
                            # 'clicks': res.get('clicks', 0),
                            # 'cost': res.get('cost', 0),
                            # 'cost_type': res.get('costType'),
                            # 'impressions': res.get('impressions', 0),
                            # 'keyword_bid': res.get('keywordBid', 0),
                            # 'keyword_id': res.get('keywordId'),
                            # 'keyword': res.get('keyword', ''),
                            # 'match_type': res.get('matchType'),
                            # 'purchases': res.get('purchases', 0),
                            # 'purchases_clicks': res.get('purchasesClicks', 0),
                            # 'sales': res.get('sales', 0),
                            # 'sales_clicks': res.get('salesClicks', 0),
                            # 'search_term': res.get('searchTerm'),
                            # 'units_sold': res.get('unitsSold', 0),
                            # 'video_5_second_view_rate': res.get('video5SecondViewRate', 0),
                            # 'video_5_second_views': res.get('video5SecondViews', 0),
                            # 'video_complete_views': res.get('videoCompleteViews', 0),
                            # 'video_first_quartile_views': res.get('videoFirstQuartileViews', 0),
                            # 'video_midpoint_views': res.get('videoMidpointViews', 0),
                            # 'video_third_quartile_views': res.get('videoThirdQuartileViews', 0),
                            # 'video_unmutes': res.get('videoUnmutes', 0),
                            # 'view_ability_rate': res.get('viewabilityRate', 0),
                            # 'viewable_impressions': res.get('viewableImpressions', 0),
                            # 'view_click_through_rate': res.get('viewClickThroughRate', 0),
                            #
                            # 'marketplace_id': res.get('marketplaceId'),
                            # 'marketplace': res.get('marketplace'),
                            # 'region': res.get('region', ''),
                            # 'profile_id': res.get('profileId'),
                            # 'created_at': datetime.now().timestamp(),
                            # 'updated_at': datetime.now().timestamp(),
                        })

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            # elif report_name == 'sbPurchasedProduct':
            #     print("record type is sbTargeting")
            #     table_name = SBPurchasedProduct

            #     user_session.execute(delete(table_name).
            #                          where(table_name.report_date == event_date))
            #     user_session.commit()

            #     for index, field in enumerate(data, index_start):
            #         res = defaultdict(str, field)

            #         if res:
            #             no_data = False

            #             values_list.append({
            #                 "system_event_process_id": event_id,
            #                 "report_date": event_date,
            #                 "attribution_type": res['attributionType'],
            #                 "purchased_asin": res['purchasedAsin'],
            #                 "product_name": res['productName'],
            #                 "product_category": res['productCategory'],
            #                 "orders14d": res['orders14d'],
            #                 "units_sold14d": res['unitsSold14d'],
            #                 "new_to_brand_sales14d": res['newToBrandSales14d'],
            #                 "new_to_brand_orders14d": res['newToBrandOrders14d'],
            #                 "new_to_brand_purchases14d": res['newToBrandPurchases14d'],
            #                 "new_to_brand_units_sold14d": res['newToBrandUnitsSold14d'],
            #                 "new_to_brand_sales_percentage14d": res['newToBrandSalesPercentage14d'],
            #                 "new_to_brand_orders_percentage14d": res['newToBrandOrdersPercentage14d'],
            #                 "new_to_brand_purchases_percentage14d": res['newToBrandPurchasesPercentage14d'],
            #                 "new_to_brand_units_sold_percentage14d": res['newToBrandUnitsSoldPercentage14d'],
            #                 "sales14d": res['sales14d'],
            #                 "campaign_budget_currency_code": res['campaignBudgetCurrencyCode'],
            #                 "campaign_name": res['campaignName'],
            #                 "ad_group_name": res['adGroupName'],
            #                 'profile_id': profile_id,
            #                 'marketplace_id': marketplace_id,
            #                 'marketplace': marketplace_name,
            #                 'created_at': datetime.now().timestamp(),
            #                 'updated_at': datetime.now().timestamp()})

            #         if values_list and index % CHUNK_SIZE == 0:
            #             try:
            #                 print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
            #                 user_session.execute(insert(table_name).values(values_list))
            #                 user_session.commit()
            #                 values_list, start_from_id = [], index
            #             except Exception as e:
            #                 print(e)
            #                 e_str = str(e)
            #                 cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
            #                 print(cmd)
            #                 user_session.execute(text(cmd))
            #                 log_errors(user_session, event_id, event_name, str(e))
            #                 break
            #         # if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
            #         #     print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
            #         #     user_session.execute(insert(table_name).values(values_list))
            #         #     user_session.commit()
            #         #     return start_from_id

        elif campaign_type == SBV_CAMPAIGN:
            print('Its SBV report')
            if report_name == 'campaigns':
                print("record type is campaign")
                table_name = AdvertisingBrandsVideoCampaigns

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False
                        user_session.execute(delete(table_name).
                                             where(table_name.report_date == event_date,
                                                   table_name.campaign_id == res['campaignId']))
                        user_session.commit()

                        values_list.append(({'system_event_process_id': event_id,
                                             'report_date': event_date,
                                             'campaign_name': res['campaignName'],
                                             'campaign_id': res['campaignId'],
                                             'campaign_status': res['campaignStatus'],
                                             'campaign_budget': res['campaignBudget'],
                                             'campaign_budget_type': res['campaignBudgetType'],
                                             'clicks': res['clicks'],
                                             'impressions': res['impressions'],
                                             'cost': res['cost'],
                                             'attributed_sales_14d': res['attributedSales14d'],
                                             'attributed_sales_14d_same_sku': res['attributedSales14dSameSKU'],
                                             'attributed_conversions_14d': res['attributedConversions14d'],
                                             'attributed_conversions_14d_same_sku': res[
                                                 'attributedConversions14dSameSKU'],
                                             'profile_id': profile_id,
                                             'marketplace': marketplace_name,
                                             'marketplace_id': marketplace_id,
                                             'created_at': datetime.now().timestamp(),
                                             'updated_at': datetime.now().timestamp()}))

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

        elif campaign_type in [SP_CAMPAIGN, "SPONSORED_PRODUCTS"] or campaign_type == "sponsoredProducts":
            print('Its SP report')
            if report_name == 'spCampaigns':
                print("record type is spCampaigns DayParting")
                table_name = SPCampaignsDayParting

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    # if res['impressions'] and int(res['impressions']) > 0:
                    no_data = False
                    # user_session.execute(delete(table_name).
                    #                      where(table_name.report_date == event_date,
                    #                            table_name.campaign_id == res['campaignId']))
                    # user_session.commit()

                    values_list.append({
                        'system_event_process_id': event_id,
                        'brand_id': '0',
                        'report_date': datetime.now(),
                        'campaign_name': res.get('campaignName', ''),
                        'campaign_id': res.get('campaignId', ''),
                        'campaign_status': res.get('campaignStatus', ''),
                        'campaign_budget_amount': res.get('campaignBudgetAmount', ''),
                        'campaign_budget_type': res.get('campaignBudgetType', ''),
                        'campaign_rule_based_budget_amount': res.get('campaignRuleBasedBudgetAmount', ''),
                        'campaign_applicable_budget_rule_id': res.get('campaignApplicableBudgetRuleId', ''),
                        'campaign_applicable_budget_rule_name': res.get('campaignApplicableBudgetRuleName', ''),
                        'campaign_budget_currency_code': res.get('campaignBudgetCurrencyCode', ''),
                        'impressions': res.get('impressions', ''),
                        'clicks': res.get('clicks', ''),
                        'cost': res.get('cost', ''),
                        'purchases1d': res.get('purchases1d', ''),
                        'purchases7d': res.get('purchases7d', ''),
                        'purchases14d': res.get('purchases14d', ''),
                        'purchases30d': res.get('purchases30d', ''),
                        'purchases_same_sku1d': res.get('purchasesSameSku1d', ''),
                        'purchases_same_sku7d': res.get('purchasesSameSku7d', ''),
                        'purchases_same_sku14d': res.get('purchasesSameSku14d', ''),
                        'purchases_same_sku30d': res.get('purchasesSameSku30d', ''),
                        'units_sold_clicks1d': res.get('unitsSoldClicks1d', ''),
                        'units_sold_clicks7d': res.get('unitsSoldClicks7d', ''),
                        'units_sold_clicks14d': res.get('unitsSoldClicks14d', ''),
                        'units_sold_clicks30d': res.get('unitsSoldClicks30d', ''),
                        'sales1d': res.get('sales1d', ''),
                        'sales7d': res.get('sales7d', ''),
                        'sales14d': res.get('sales14d', ''),
                        'sales30d': res.get('sales30d', ''),
                        'attributed_sales_same_sku1d': res.get('attributedSalesSameSku1d', ''),
                        'attributed_sales_same_sku7d': res.get('attributedSalesSameSku7d', ''),
                        'attributed_sales_same_sku14d': res.get('attributedSalesSameSku14d', ''),
                        'attributed_sales_same_sku30d': res.get('attributedSalesSameSku30d', ''),
                        'units_sold_same_sku1d': res.get('unitsSoldSameSku1d', ''),
                        'units_sold_same_sku7d': res.get('unitsSoldSameSku7d', ''),
                        'units_sold_same_sku14d': res.get('unitsSoldSameSku14d', ''),
                        'units_sold_same_sku30d': res.get('unitsSoldSameSku30d', ''),
                        'kindle_edition_normalized_pages_read14d': res.get('kindleEditionNormalizedPagesRead14d', ''),
                        'kindle_edition_normalized_pages_royalties_14d': res.get(
                            'kindleEditionNormalizedPagesRoyalties14d', ''),
                        'campaign_bidding_strategy': res.get('campaignBiddingStrategy', ''),
                        'cost_per_click': res.get('costPerClick', ''),
                        'click_through_rate': res.get('clickThroughRate', ''),
                        'marketplace_id': marketplace_id,
                        'marketplace': marketplace_name,
                        'spend': res.get('spend', ''),
                        'profile_id': profile_id,
                        'created_at': datetime.now().timestamp(),
                        'updated_at': datetime.now().timestamp()
                    })

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'adGroups':
                print("record type is spAdGroups")
                table_name = SPCampaignAdGroup

                user_session.execute(delete(table_name).
                                     where(table_name.report_date == event_date,
                                           table_name.marketplace_id == marketplace_id))
                user_session.commit()

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'report_date': event_date,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'brand_id': res['brandId'],
                            'campaign_name': res['campaignName'],
                            'campaign_id': res['campaignId'],
                            'campaign_status': res['campaignStatus'],
                            'campaign_budget_amount': res['campaignBudgetAmount'],
                            'campaign_budget_type': res['campaignBudgetType'],
                            'campaign_rule_based_budget_amount': res['campaignRuleBasedBudgetAmount'],
                            'campaign_applicable_budget_rule_id': res['campaignApplicableBudgetRuleId'],
                            'campaign_applicable_budget_rule_name': res['campaignApplicableBudgetRuleName'],
                            'campaign_budget_currency_code': res['campaignBudgetCurrencyCode'],
                            'impressions': res['impressions'],
                            'ad_group_name': res['adGroupName'],
                            'ad_group_id': res['adGroupId'],
                            'ad_status': res['adStatus'],
                            'clicks': res['clicks'],
                            'cost': res['cost'],
                            'purchases1d': res['purchases1d'],
                            'purchases7d': res['purchases7d'],
                            'purchases14d': res['purchases14d'],
                            'purchases30d': res['purchases30d'],
                            'purchases_same_sku1d': res['purchasesSameSku1d'],
                            'purchases_same_sku7d': res['purchasesSameSku7d'],
                            'purchases_same_sku14d': res['purchasesSameSku14d'],
                            'purchases_same_sku30d': res['purchasesSameSku30d'],
                            'units_sold_clicks1d': res['unitsSoldClicks1d'],
                            'units_sold_clicks7d': res['unitsSoldClicks7d'],
                            'units_sold_clicks14d': res['unitsSoldClicks14d'],
                            'units_sold_clicks30d': res['unitsSoldClicks30d'],
                            'sales1d': res['sales1d'],
                            'sales7d': res['sales7d'],
                            'sales14d': res['sales14d'],
                            'sales30d': res['sales30d'],
                            'attributed_sales_same_sku1d': res['attributedSalesSameSku1d'],
                            'attributed_sales_same_sku7d': res['attributedSalesSameSku7d'],
                            'attributed_sales_same_sku14d': res['attributedSalesSameSku14d'],
                            'attributed_sales_same_sku30d': res['attributedSalesSameSku30d'],
                            'units_sold_same_sku1d': res['unitsSoldSameSku1d'],
                            'units_sold_same_sku7d': res['unitsSoldSameSku7d'],
                            'units_sold_same_sku14d': res['unitsSoldSameSku14d'],
                            'units_sold_same_sku30d': res['unitsSoldSameSku30d'],
                            'kindle_edition_normalized_pages_read14d': res['kindleEditionNormalizedPagesRead14d'],
                            'kindle_edition_normalized_pages_royalties_14d': res[
                                'kindleEditionNormalizedPagesRoyalties14d'],
                            'campaign_bidding_strategy': res['campaignBiddingStrategy'],
                            'cost_per_click': res['costPerClick'],
                            'click_through_rate': res['clickThroughRate'],
                            'spend': res['spend'],
                            'profile_id': profile_id,
                            'created_at': int(datetime.now().timestamp()),
                            'updated_at': int(datetime.now().timestamp())
                        })

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'campaignPlacement':
                print("record type is campaignPlacement")
                table_name = SPCampaignPlacement

                user_session.execute(delete(table_name).
                                     where(table_name.report_date == event_date,
                                           table_name.marketplace_id == marketplace_id))
                user_session.commit()

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({'system_event_process_id': event_id,
                                            'brand_id': 0,
                                            'report_date': event_date,
                                            'marketplace_id': marketplace_id,
                                            'marketplace': marketplace_name,
                                            'campaign_name': res['campaignName'],
                                            'campaign_id': res['campaignId'],
                                            'campaign_status': res['campaignStatus'],
                                            'campaign_budget_amount': res['campaignBudgetAmount'],
                                            'campaign_budget_type': res['campaignBudgetType'],
                                            'campaign_rule_based_budget_amount': res['campaignRuleBasedBudgetAmount'],
                                            'campaign_applicable_budget_rule_id': res['campaignApplicableBudgetRuleId'],
                                            'campaign_applicable_budget_rule_name': res[
                                                'campaignApplicableBudgetRuleName'],
                                            'campaign_budget_currency_code': res['campaignBudgetCurrencyCode'],
                                            'placement_classification': res['placementClassification'],
                                            'impressions': res['impressions'],
                                            'clicks': res['clicks'],
                                            'cost': res['cost'],
                                            'purchases1d': res['purchases1d'],
                                            'purchases7d': res['purchases7d'],
                                            'purchases14d': res['purchases14d'],
                                            'purchases30d': res['purchases30d'],
                                            'purchases_same_sku1d': res['purchasesSameSku1d'],
                                            'purchases_same_sku7d': res['purchasesSameSku7d'],
                                            'purchases_same_sku14d': res['purchasesSameSku14d'],
                                            'purchases_same_sku30d': res['purchasesSameSku30d'],
                                            'units_sold_clicks1d': res['unitsSoldClicks1d'],
                                            'units_sold_clicks7d': res['unitsSoldClicks7d'],
                                            'units_sold_clicks14d': res['unitsSoldClicks14d'],
                                            'units_sold_clicks30d': res['unitsSoldClicks30d'],
                                            'sales1d': res['sales1d'],
                                            'sales7d': res['sales7d'],
                                            'sales14d': res['sales14d'],
                                            'sales30d': res['sales30d'],
                                            'attributed_sales_same_sku1d': res['attributedSalesSameSku1d'],
                                            'attributed_sales_same_sku7d': res['attributedSalesSameSku7d'],
                                            'attributed_sales_same_sku14d': res['attributedSalesSameSku14d'],
                                            'attributed_sales_same_sku30d': res['attributedSalesSameSku30d'],
                                            'units_sold_same_sku1d': res['unitsSoldSameSku1d'],
                                            'units_sold_same_sku7d': res['unitsSoldSameSku7d'],
                                            'units_sold_same_sku14d': res['unitsSoldSameSku14d'],
                                            'units_sold_same_sku30d': res['unitsSoldSameSku30d'],
                                            'kindle_edition_normalized_pages_read14d': res[
                                                'kindleEditionNormalizedPagesRead14d'],
                                            'kindle_edition_normalized_pages_royalties_14d': res[
                                                'kindleEditionNormalizedPagesRoyalties14d'],
                                            'campaign_bidding_strategy': res['campaignBiddingStrategy'],
                                            'cost_per_click': res['costPerClick'],
                                            'click_through_rate': res['clickThroughRate'],
                                            'spend': res['spend'],
                                            'profile_id': profile_id,
                                            'created_at': int(datetime.now().timestamp()),
                                            'updated_at': int(datetime.now().timestamp())})

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    # if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                    #     print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                    #     user_session.execute(insert(table_name).values(values_list))
                    #     user_session.commit()
                    #     return start_from_id

            elif report_name == 'spAdvertisedProduct':
                print("record type is spAdvertisedProduct")
                table_name = SPAdvertisedProduct

                user_session.execute(delete(table_name).
                                     where(table_name.report_date == event_date,
                                           table_name.marketplace_id == marketplace_id))
                user_session.commit()

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({'system_event_process_id': event_id,
                                            'brand_id': 0,
                                            'report_date': event_date,
                                            'marketplace_id': marketplace_id,
                                            'marketplace': marketplace_name,
                                            'impressions': res['impressions'],
                                            'clicks': res['clicks'],
                                            'cost_per_click': res['costPerClick'],
                                            'click_through_rate': res['clickThroughRate'],
                                            'cost': res['cost'],
                                            'spend': res['spend'],
                                            'purchases1d': res['purchases1d'],
                                            'purchases7d': res['purchases7d'],
                                            'purchases14d': res['purchases14d'],
                                            'purchases30d': res['purchases30d'],
                                            'purchases_same_sku1d': res['purchasesSameSku1d'],
                                            'purchases_same_sku7d': res['purchasesSameSku7d'],
                                            'purchases_same_sku14d': res['purchasesSameSku14d'],
                                            'purchases_same_sku30d': res['purchasesSameSku30d'],
                                            'units_sold_clicks1d': res['unitsSoldClicks1d'],
                                            'units_sold_clicks7d': res['unitsSoldClicks7d'],
                                            'units_sold_clicks14d': res['unitsSoldClicks14d'],
                                            'units_sold_clicks30d': res['unitsSoldClicks30d'],
                                            'sales1d': res['sales1d'],
                                            'sales7d': res['sales7d'],
                                            'sales14d': res['sales14d'],
                                            'sales30d': res['sales30d'],
                                            'attributed_sales_same_sku1d': res['attributedSalesSameSku1d'],
                                            'attributed_sales_same_sku7d': res['attributedSalesSameSku7d'],
                                            'attributed_sales_same_sku14d': res['attributedSalesSameSku14d'],
                                            'attributed_sales_same_sku30d': res['attributedSalesSameSku30d'],
                                            'units_sold_same_sku1d': res['unitsSoldSameSku1d'],
                                            'units_sold_same_sku7d': res['unitsSoldSameSku7d'],
                                            'units_sold_same_sku14d': res['unitsSoldSameSku14d'],
                                            'units_sold_same_sku30d': res['unitsSoldSameSku30d'],
                                            'kindle_edition_normalized_pages_read14d': res[
                                                'kindleEditionNormalizedPagesRead14d'],
                                            'kindle_edition_normalized_pages_royalties_14d': res[
                                                'kindleEditionNormalizedPagesRoyalties14d'],
                                            'sales_other_sku7d': res['salesOtherSku7d'],
                                            'units_sold_other_sku7d': res['unitsSoldOtherSku7d'],
                                            'acos_clicks7d': res['acosClicks7d'],
                                            'acos_clicks14d': res['acosClicks14d'],
                                            'roas_clicks7d': res['roasClicks7d'],
                                            'roas_clicks14d': res['roasClicks14d'],
                                            'campaign_budget_currency_code': res['campaignBudgetCurrencyCode'],
                                            'portfolio_id': res['portfolioId'],
                                            'campaign_name': res['campaignName'],
                                            'campaign_id': res['campaignId'],
                                            'campaign_status': res['campaignStatus'],
                                            'campaign_budget_amount': res['campaignBudgetAmount'],
                                            'campaign_budget_type': res['campaignBudgetType'],
                                            'ad_group_name': res['adGroupName'],
                                            'ad_group_id': res['adGroupId'],
                                            'ad_id': res['adId'],
                                            'advertised_asin': res['advertisedAsin'],
                                            'advertised_sku': res['advertisedSku'],
                                            'profile_id': profile_id,
                                            'created_at': datetime.now().timestamp(),
                                            'updated_at': datetime.now().timestamp()})

                        # if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'spTargeting':
                print("record type is spTargeting")
                table_name = SPTargeting

                user_session.execute(delete(table_name).
                                     where(table_name.report_date == event_date,
                                           table_name.marketplace_id == marketplace_id))
                user_session.commit()

                ad_list_data = get_ad_list_data(user_session)
                campaign_placement = get_campaign_placement(user_session, rpt_type="SPONSORED_PRODUCTS")

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False
                        # sip_medium = ''
                        # sip_destination = ''
                        # sip_destination_url = ''
                        # for x in ad_list_data:
                        #     if x.get('ad_key', '') == str(res.get("adGroupId", "")) + "-" + str(res.get("campaignId", "")):
                        #         sip_medium = x.get('ad_type', '')
                        #         sip_destination = x.get('landing_page_type', '')
                        #         sip_destination_url = x.get('landing_page_url', '')
                        #         break
                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'report_date': event_date,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'impressions': res['impressions'],
                            'clicks': res['clicks'],
                            'cost_per_click': res['costPerClick'],
                            'click_through_rate': res['clickThroughRate'],
                            'cost': res['cost'],
                            'purchases1d': res['purchases1d'],
                            'purchases7d': res['purchases7d'],
                            'purchases14d': res['purchases14d'],
                            'purchases30d': res['purchases30d'],
                            'purchases_same_sku1d': res['purchasesSameSku1d'],
                            'purchases_same_sku7d': res['purchasesSameSku7d'],
                            'purchases_same_sku14d': res['purchasesSameSku14d'],
                            'purchases_same_sku30d': res['purchasesSameSku30d'],
                            'units_sold_clicks1d': res['unitsSoldClicks1d'],
                            'units_sold_clicks7d': res['unitsSoldClicks7d'],
                            'units_sold_clicks14d': res['unitsSoldClicks14d'],
                            'units_sold_clicks30d': res['unitsSoldClicks30d'],
                            'sales1d': res['sales1d'],
                            'sales7d': res['sales7d'],
                            'sales14d': res['sales14d'],
                            'sales30d': res['sales30d'],
                            'attributed_sales_same_sku1d': res['attributedSalesSameSku1d'],
                            'attributed_sales_same_sku7d': res['attributedSalesSameSku7d'],
                            'attributed_sales_same_sku14d': res['attributedSalesSameSku14d'],
                            'attributed_sales_same_sku30d': res['attributedSalesSameSku30d'],
                            'units_sold_same_sku1d': res['unitsSoldSameSku1d'],
                            'units_sold_same_sku7d': res['unitsSoldSameSku7d'],
                            'units_sold_same_sku14d': res['unitsSoldSameSku14d'],
                            'units_sold_same_sku30d': res['unitsSoldSameSku30d'],
                            'kindle_edition_normalized_pages_read14d': res[
                                'kindleEditionNormalizedPagesRead14d'],
                            'kindle_edition_normalized_pages_royalties_14d': res[
                                'kindleEditionNormalizedPagesRoyalties14d'],
                            'sales_other_sku7d': res['salesOtherSku7d'],
                            'units_sold_other_sku7d': res['unitsSoldOtherSku7d'],
                            'acos_clicks7d': res['acosClicks7d'],
                            'acos_clicks14d': res['acosClicks14d'],
                            'roas_clicks7d': res['roasClicks7d'],
                            'roas_clicks14d': res['roasClicks14d'],
                            'keyword_id': res['keywordId'],
                            'keyword': res['keyword'],
                            'campaign_budget_currency_code': res['campaignBudgetCurrencyCode'],
                            'portfolio_id': res['portfolioId'],
                            'campaign_name': res['campaignName'],
                            'campaign_id': res['campaignId'],
                            'campaign_status': res['campaignStatus'],
                            'campaign_budget_amount': res['campaignBudgetAmount'],
                            'campaign_budget_type': res['campaignBudgetType'],
                            'keyword_bid': res['keywordBid'],
                            'ad_group_name': res['adGroupName'],
                            'ad_group_id': res['adGroupId'],
                            'keyword_type': res['keywordType'],
                            'match_type': res['matchType'],
                            'targeting': res['targeting'],
                            # "sip_targeting_type": set_targeting_type(res.get("targeting", "")),
                            # "sip_medium": sip_medium,
                            # "sip_destination": sip_destination,
                            # "sip_destination_url": sip_destination_url,
                            # "sip_placement": campaign_placement.get(str(res['campaignId'])) if campaign_placement.get(str(res['campaignId'])) else "",
                            # 'top_of_search_impression_share': res['topOfSearchImpressionShare'],
                            # 'ad_keyword_status': res.get('adKeywordStatus',None),
                            'profile_id': profile_id,
                            'created_at': datetime.now().timestamp(),
                            'updated_at': datetime.now().timestamp()})

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'spPurchasedProduct':
                print("record type is spPurchasedProduct")
                table_name = SPPurchasedProduct

                user_session.execute(delete(table_name).
                                     where(table_name.report_date == event_date,
                                           table_name.marketplace_id == marketplace_id))
                user_session.commit()

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)
                    # print("response of spPurchasedProduct----------------", res)

                    if res:
                        no_data = False

                        values_list.append({'system_event_process_id': event_id,
                                            'brand_id': 0,
                                            'report_date': event_date,
                                            'marketplace_id': marketplace_id,
                                            'marketplace': marketplace_name,
                                            'purchases1d': res['purchases1d'],
                                            'purchases7d': res['purchases7d'],
                                            'purchases14d': res['purchases14d'],
                                            'purchases30d': res['purchases30d'],
                                            'sales1d': res['sales1d'],
                                            'sales7d': res['sales7d'],
                                            'sales14d': res['sales14d'],
                                            'sales30d': res['sales30d'],
                                            'kindle_edition_normalized_pages_read14d': res[
                                                'kindleEditionNormalizedPagesRead14d'],
                                            'kindle_edition_normalized_pages_royalties_14d': res[
                                                'kindleEditionNormalizedPagesRoyalties14d'],
                                            'sales_other_sku7d': res['salesOtherSku7d'],
                                            'units_sold_other_sku7d': res['unitsSoldOtherSku7d'],
                                            'keyword_id': res['keywordId'],
                                            'keyword': res['keyword'],
                                            'campaign_budget_currency_code': res['campaignBudgetCurrencyCode'],
                                            'portfolio_id': res['portfolioId'],
                                            'campaign_name': res['campaignName'],
                                            'campaign_id': res['campaignId'],
                                            'ad_group_name': res['adGroupName'],
                                            'ad_group_id': res['adGroupId'],
                                            'keyword_type': res['keywordType'],
                                            'match_type': res['matchType'],
                                            'advertised_asin': res['advertisedAsin'],
                                            'purchased_asin': res['purchasedAsin'],
                                            'advertised_sku': res['advertisedSku'],
                                            'units_sold_other_sku1d': res['unitsSoldOtherSku1d'],
                                            'units_sold_other_sku14d': res['unitsSoldOtherSku14d'],
                                            'units_sold_other_sku30d': res['unitsSoldOtherSku30d'],
                                            'sales_other_sku1d': res['salesOtherSku1d'],
                                            'sales_other_sku14d': res['salesOtherSku14d'],
                                            'sales_other_sku30d': res['salesOtherSku30d'],
                                            'units_sold_clicks1d': res['unitsSoldClicks1d'],
                                            'units_sold_clicks7d': res['unitsSoldClicks7d'],
                                            'units_sold_clicks14d': res['unitsSoldClicks14d'],
                                            'units_sold_clicks30d': res['unitsSoldClicks30d'],
                                            'purchases_other_sku1d': res['purchasesOtherSku1d'],
                                            'purchases_other_sku7d': res['purchasesOtherSku7d'],
                                            'purchases_other_sku14d': res['purchasesOtherSku14d'],
                                            'purchases_other_sku30d': res['purchasesOtherSku30d'],
                                            'profile_id': profile_id,
                                            'created_at': int(datetime.now().timestamp()),
                                            'updated_at': int(datetime.now().timestamp())})
                        print("value list of data--------", values_list)

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'keywords':
                print("record type is keywords")
                table_name = SPKeywords

                user_session.execute(delete(table_name).
                                     where(table_name.report_date == event_date,
                                           table_name.marketplace_id == marketplace_id))
                user_session.commit()

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({'system_event_process_id': event_id,
                                            'brand_id': 0,
                                            'report_date': event_date,
                                            'marketplace_id': marketplace_id,
                                            'marketplace': marketplace_name,
                                            'impressions': res['impressions'],
                                            'clicks': res['clicks'],
                                            'cost_per_click': res['costPerClick'],
                                            'click_through_rate': res['clickThroughRate'],
                                            'cost': res['cost'],
                                            'purchases1d': res['purchases1d'],
                                            'purchases7d': res['purchases7d'],
                                            'purchases14d': res['purchases14d'],
                                            'purchases30d': res['purchases30d'],
                                            'purchases_same_sku1d': res['purchasesSameSku1d'],
                                            'purchases_same_sku7d': res['purchasesSameSku7d'],
                                            'purchases_same_sku14d': res['purchasesSameSku14d'],
                                            'purchases_same_sku30d': res['purchasesSameSku30d'],
                                            'units_sold_clicks1d': res['unitsSoldClicks1d'],
                                            'units_sold_clicks7d': res['unitsSoldClicks7d'],
                                            'units_sold_clicks14d': res['unitsSoldClicks14d'],
                                            'units_sold_clicks30d': res['unitsSoldClicks30d'],
                                            'sales1d': res['sales1d'],
                                            'sales7d': res['sales7d'],
                                            'sales14d': res['sales14d'],
                                            'sales30d': res['sales30d'],
                                            'attributed_sales_same_sku1d': res['attributedSalesSameSku1d'],
                                            'attributed_sales_same_sku7d': res['attributedSalesSameSku7d'],
                                            'attributed_sales_same_sku14d': res['attributedSalesSameSku14d'],
                                            'attributed_sales_same_sku30d': res['attributedSalesSameSku30d'],
                                            'units_sold_same_sku1d': res['unitsSoldSameSku1d'],
                                            'units_sold_same_sku7d': res['unitsSoldSameSku7d'],
                                            'units_sold_same_sku14d': res['unitsSoldSameSku14d'],
                                            'units_sold_same_sku30d': res['unitsSoldSameSku30d'],
                                            'kindle_edition_normalized_pages_read14d': res[
                                                'kindleEditionNormalizedPagesRead14d'],
                                            'kindle_edition_normalized_pages_royalties_14d': res[
                                                'kindleEditionNormalizedPagesRoyalties14d'],
                                            'sales_other_sku7d': res['salesOtherSku7d'],
                                            'units_sold_other_sku7d': res['unitsSoldOtherSku7d'],
                                            'acos_clicks7d': res['acosClicks7d'],
                                            'acos_clicks14d': res['acosClicks14d'],
                                            'roas_clicks7d': res['roasClicks7d'],
                                            'roas_clicks14d': res['roasClicks14d'],
                                            'keyword_id': res['keywordId'],
                                            'keyword': res['keyword'],
                                            'campaign_budget_currency_code': res['campaignBudgetCurrencyCode'],
                                            'portfolio_id': res['portfolioId'],
                                            'campaign_name': res['campaignName'],
                                            'campaign_id': res['campaignId'],
                                            'campaign_status': res['campaignStatus'],
                                            'campaign_budget_amount': res['campaignBudgetAmount'],
                                            'campaign_budget_type': res['campaignBudgetType'],
                                            'keyword_bid': res['keywordBid'],
                                            'ad_group_name': res['adGroupName'],
                                            'ad_group_id': res['adGroupId'],
                                            'keyword_type': res['keywordType'],
                                            'match_type': res['matchType'],
                                            'targeting': res['targeting'],
                                            'profile_id': res['profile_id'],
                                            'created_at': int(datetime.now().timestamp()),
                                            'updated_at': int(datetime.now().timestamp())})

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'spSearchTerm':
                print("record type is spSearchTerm")
                table_name = SPSearchTerm

                user_session.execute(delete(table_name).
                                     where(table_name.report_date == event_date,
                                           table_name.marketplace_id == marketplace_id))
                user_session.commit()

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({'system_event_process_id': event_id,
                                            'brand_id': 0,
                                            'report_date': event_date,
                                            'marketplace_id': marketplace_id,
                                            'marketplace': marketplace_name,
                                            'impressions': res['impressions'],
                                            'clicks': res['clicks'],
                                            'cost_per_click': res['costPerClick'],
                                            'click_through_rate': res['clickThroughRate'],
                                            'cost': res['cost'],
                                            'purchases1d': res['purchases1d'],
                                            'purchases7d': res['purchases7d'],
                                            'purchases14d': res['purchases14d'],
                                            'purchases30d': res['purchases30d'],
                                            'purchases_same_sku1d': res['purchasesSameSku1d'],
                                            'purchases_same_sku7d': res['purchasesSameSku7d'],
                                            'purchases_same_sku14d': res['purchasesSameSku14d'],
                                            'purchases_same_sku30d': res['purchasesSameSku30d'],
                                            'units_sold_clicks1d': res['unitsSoldClicks1d'],
                                            'units_sold_clicks7d': res['unitsSoldClicks7d'],
                                            'units_sold_clicks14d': res['unitsSoldClicks14d'],
                                            'units_sold_clicks30d': res['unitsSoldClicks30d'],
                                            'sales1d': res['sales1d'],
                                            'sales7d': res['sales7d'],
                                            'sales14d': res['sales14d'],
                                            'sales30d': res['sales30d'],
                                            'attributed_sales_same_sku1d': res['attributedSalesSameSku1d'],
                                            'attributed_sales_same_sku7d': res['attributedSalesSameSku7d'],
                                            'attributed_sales_same_sku14d': res['attributedSalesSameSku14d'],
                                            'attributed_sales_same_sku30d': res['attributedSalesSameSku30d'],
                                            'units_sold_same_sku1d': res['unitsSoldSameSku1d'],
                                            'units_sold_same_sku7d': res['unitsSoldSameSku7d'],
                                            'units_sold_same_sku14d': res['unitsSoldSameSku14d'],
                                            'units_sold_same_sku30d': res['unitsSoldSameSku30d'],
                                            'kindle_edition_normalized_pages_read14d': res[
                                                'kindleEditionNormalizedPagesRead14d'],
                                            'kindle_edition_normalized_pages_royalties_14d': res[
                                                'kindleEditionNormalizedPagesRoyalties14d'],
                                            'sales_other_sku7d': res['salesOtherSku7d'],
                                            'units_sold_other_sku7d': res['unitsSoldOtherSku7d'],
                                            'acos_clicks7d': res['acosClicks7d'],
                                            'acos_clicks14d': res['acosClicks14d'],
                                            'roas_clicks7d': res['roasClicks7d'],
                                            'roas_clicks14d': res['roasClicks14d'],
                                            'keyword_id': res['keywordId'],
                                            'keyword': res['keyword'],
                                            'campaign_budget_currency_code': res['campaignBudgetCurrencyCode'],
                                            'portfolio_id': res['portfolioId'],
                                            'search_term': res['searchTerm'],
                                            'campaign_name': res['campaignName'],
                                            'campaign_id': res['campaignId'],
                                            'campaign_status': res['campaignStatus'],
                                            'campaign_budget_amount': res['campaignBudgetAmount'],
                                            'campaign_budget_type': res['campaignBudgetType'],
                                            'keyword_bid': res['keywordBid'],
                                            'ad_group_name': res['adGroupName'],
                                            'ad_group_id': res['adGroupId'],
                                            'keyword_type': res['keywordType'],
                                            'match_type': res['matchType'],
                                            'targeting': res['targeting'],
                                            'ad_keyword_status': res['adKeywordStatus'],
                                            'profile_id': profile_id,
                                            'created_at': int(datetime.now().timestamp()),
                                            'updated_at': int(datetime.now().timestamp())})

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

        elif campaign_type == ST_CAMPAIGN:
            print('Its ST report')

            if report_name == 'stCampaigns':
                print("record type is stCampaigns")
                table_name = STCampaignsReport

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    # if res['impressions'] and int(res['impressions']) > 0:
                    no_data = False
                    user_session.execute(delete(table_name).
                                         where(table_name.report_date == event_date,
                                               table_name.campaign_id == res['campaignId']))
                    user_session.commit()

                    values_list.append({'system_event_process_id': event_id,
                                        'report_date': event_date,
                                        # 'brand_id': 0,
                                        'add_to_cart': res.get("addToCart", ""),
                                        'add_to_cart_clicks': res.get("addToCartClicks", ""),
                                        # 'add_to_cart_rate': res.get("addToCartRate", ""),
                                        'add_to_cart_views': res.get("addToCartViews", ""),
                                        'branded_searches': res.get("brandedSearches", ""),
                                        'branded_searches_clicks': res.get("brandedSearchesClicks", ""),
                                        'branded_searches_views': res.get("brandedSearchesViews", ""),
                                        'clicks': res.get("clicks", ""),
                                        'cost': res.get("cost", ""),
                                        'click_through_rate': res.get("clickThroughRate", ""),
                                        'cost_per_thousand_impressions': res.get("costPerThousandImpressions", ""),
                                        'detail_page_views': res.get("detailPageViews", ""),
                                        'detail_page_views_clicks': res.get("detailPageViewsClicks", ""),
                                        'detail_page_views_views': res.get("detailPageViewsViews", ""),
                                        'impressions': res.get("impressions", ""),
                                        'new_to_brand_detail_page_views_clicks': res.get(
                                            'newToBrandDetailPageViewsClicks', ''),
                                        'new_to_brand_detail_page_views': res.get("newToBrandDetailPageViews", ""),
                                        'new_to_brand_detail_page_view_views':
                                            res.get("newToBrandDetailPageViewViews", ""),
                                        'new_to_brand_purchases': res.get("newToBrandPurchases", ""),
                                        'new_to_brand_purchases_clicks': res.get("newToBrandPurchasesClicks", ""),
                                        'new_to_brand_purchases_views': res.get("newToBrandPurchasesViews", ""),
                                        'new_to_brand_sales': res.get("newToBrandSales", ""),
                                        'new_to_brand_sales_clicks': res.get("newToBrandSalesClicks", ""),
                                        'new_to_brand_sales_views': res.get("newToBrandSalesViews", ""),
                                        'portfolio_id': res.get("portfolioId", ""),
                                        'purchases': res.get("purchases", ""),
                                        'purchases_clicks': res.get("purchasesClicks", ""),
                                        'purchases_views': res.get("purchasesViews", ""),
                                        'roas': res.get("roas", ""),
                                        'sales': res.get("sales", ""),
                                        'sales_clicks': res.get("salesClicks", ""),
                                        'sales_views': res.get("salesViews", ""),
                                        'units_sold': res.get("unitsSold", ""),
                                        'units_sold_clicks': res.get("unitsSoldClicks", ""),
                                        'units_sold_views': res.get("unitsSoldViews", ""),
                                        'video_complete_views': res.get("videoCompleteViews", ""),
                                        'video_first_quartile_views': res.get("videoFirstQuartileViews", ""),
                                        'video_midpoint_views': res.get("videoMidpointViews", ""),
                                        'video_third_quartile_views': res.get("videoThirdQuartileViews", ""),
                                        'campaign_id': res.get("campaignId", ""),
                                        'campaign_name': res.get("campaignName", ""),
                                        'campaign_status': res.get("campaignStatus", ""),
                                        'campaign_budget_amount': res.get("campaignBudgetAmount", ""),
                                        'campaign_budget_type': res.get('campaignBudgetType', ''),
                                        'campaign_budget_currency_code': res.get("campaignBudgetCurrencyCode", ""),
                                        'marketplace_id': marketplace_id,
                                        'marketplace': marketplace_name,
                                        'profile_id': profile_id,
                                        'created_at': datetime.now().timestamp(),
                                        'updated_at': datetime.now().timestamp()})

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

            elif report_name == 'stTargeting':
                print("record type is stCampaigns")
                table_name = STTargeting

                for index, field in enumerate(data, index_start):
                    res = defaultdict(str, field)

                    # if res['impressions'] and int(res['impressions']) > 0:
                    no_data = False
                    user_session.execute(delete(table_name).
                                         where(table_name.report_date == event_date,
                                               table_name.campaign_id == res['campaignId']))
                    user_session.commit()
                    sip_medium = ''
                    sip_destination = ''
                    sip_destination_url = ''
                    for x in ad_list_data:
                        if x.get('ad_key', '') == str(res.get("adGroupId", "")) + "-" + str(res.get("campaignId", "")):
                            sip_medium = x.get('ad_type', '')
                            sip_destination = x.get('landing_page_type', '')
                            sip_destination_url = x.get('landing_page_url', '')
                            break

                    values_list.append({'system_event_process_id': event_id,
                                        'report_date': event_date,
                                        "add_to_cart": res["addToCart"],
                                        "add_to_cart_clicks": res["addToCartClicks"],
                                        "brand_id": res["brandId"],
                                        "add_to_cart_views": res["addToCartViews"],
                                        "branded_searches": res["brandedSearches"],
                                        "branded_searches_clicks": res["brandedSearchesClicks"],
                                        "branded_searches_views": res["brandedSearchesViews"],
                                        "clicks": res["clicks"],
                                        "click_through_rate": res["clickThroughRate"],
                                        "cost": res["cost"],
                                        "cost_per_thousand_impressions": res["costPerThousandImpressions"],
                                        "detail_page_views": res["detailPageViews"],
                                        "detail_page_views_clicks": res["detailPageViewsClicks"],
                                        "detail_page_views_views": res["detailPageViewsViews"],
                                        "impressions": res["impressions"],
                                        "keyword": res["keyword"],
                                        "keyword_bid": res["keywordBid"],
                                        "keyword_id": res["keywordId"],
                                        "keyword_type": res["keywordType"],
                                        "match_type": res["matchType"],
                                        "new_to_brand_detail_page_views_clicks": res["newToBrandDetailPageViewsClicks"],
                                        "new_to_brand_detail_page_views": res["newToBrandDetailPageViews"],
                                        "new_to_brand_detail_page_view_views": res["newToBrandDetailPageViewViews"],
                                        "new_to_brand_purchases": res["newToBrandPurchases"],
                                        "new_to_brand_purchases_clicks": res["newToBrandPurchasesClicks"],
                                        "new_to_brand_purchases_views": res["newToBrandPurchasesViews"],
                                        "new_to_brand_sales": res["newToBrandSales"],
                                        "new_to_brand_sales_clicks": res["newToBrandSalesClicks"],
                                        "new_to_brand_sales_views": res["newToBrandSalesViews"],
                                        "portfolio_id": res["portfolioId"],
                                        "purchases": res["purchases"],
                                        "purchases_clicks": res["purchasesClicks"],
                                        "purchases_views": res["purchasesViews"],
                                        "roas": res["roas"],
                                        "sales": res["sales"],
                                        "sales_clicks": res["salesClicks"],
                                        "sales_views": res["salesViews"],
                                        "targeting_text": res["targetingText"],
                                        "sip_targeting_type": set_targeting_type(res.get("targetingText", "")),
                                        "sip_medium": sip_medium,
                                        "sip_destination": sip_destination,
                                        "units_sold": res["unitsSold"],
                                        "units_sold_clicks": res["unitsSoldClicks"],
                                        "units_sold_views": res["unitsSoldViews"],
                                        "video_complete_views": res["videoCompleteViews"],
                                        "video_first_quartile_views": res["videoFirstQuartileViews"],
                                        "video_midpoint_views": res["videoMidpointViews"],
                                        "video_third_quartile_views": res["videoThirdQuartileViews"],
                                        "ad_keyword_status": res["adKeywordStatus"],
                                        'marketplace_id': marketplace_id,
                                        'marketplace': marketplace_name,
                                        'profile_id': profile_id,
                                        'created_at': datetime.now().timestamp(),
                                        'updated_at': datetime.now().timestamp()})

                    if values_list and index % CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_session.execute(insert(table_name).values(values_list))
                            user_session.commit()
                            values_list, start_from_id = [], index
                        except Exception as e:
                            print(e)
                            e_str = str(e)
                            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                            print(cmd)
                            user_session.execute(text(cmd))
                            log_errors(user_session, event_id, event_name, str(e))
                            break
                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        return start_from_id

        elif campaign_type == "GET_ALL_CAMPAIGN_LIST":
            print('Its ST report')

            print("record type is GET_ALL_CAMPAIGN_LIST")
            table_name = ExportCampaignList

            for index, field in enumerate(data, index_start):
                res = defaultdict(str, field)

                # if res['impressions'] and int(res['impressions']) > 0:
                no_data = False
                user_session.execute(delete(table_name).
                                     where(table_name.campaign_id == res['campaignId']))
                user_session.commit()

                values_list.append({
                    'ad_type': res.get("adProduct", None),
                    'campaign_id': res.get("campaignId", None),
                    'portfolio_id': res.get("portfolioId", None),
                    'campaign_name': res.get("name", None),
                    'start_date': res.get("startDate", None),
                    'end_date': res.get("endDate", None),
                    'state': res.get("PAUSED", None),
                    'delivery_status': res.get("deliveryStatus", None),
                    'bid_strategy': res.get("optimization", {}).get("bidStrategy", None),
                    'placement_bid_adjustments': json.dumps(
                        res.get("optimization", {}).get("placementBidAdjustments", {})),
                    'recurrence_time_period': res.get("budgetCaps", {}).get("recurrenceTimePeriod", None),
                    'budget_currency': res.get("budgetCaps", {}).get("budgetValue", {}).get("monetaryBudget", {}).get(
                        "currencyCode", None),
                    'budget_amount': res.get("budgetCaps", {}).get("budgetValue", {}).get("monetaryBudget", {}).get(
                        "amount", None),
                    'budget_type': res.get("budgetCaps", {}).get("budgetType", None),
                    'targeting_settings': res.get("targetingSettings", None),
                    'creation_date_time': res.get("creationDateTime", None),
                    'last_updated_date_time': res.get("lastUpdatedDateTime", None),
                    'action': res.get(None, None),
                    'action_value': res.get(None, None),
                    'status': res.get(None, None),
                    'marketplace_id': marketplace_id,
                    'marketplace': marketplace_name,
                    'profile_id': profile_id,
                    'created_at': datetime.now().timestamp(),
                    'updated_at': datetime.now().timestamp()})

                if values_list and index % CHUNK_SIZE == 0:
                    try:
                        print(f"Executing {CHUNK_SIZE} chunk SQL to insert data in tables")
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                        values_list, start_from_id = [], index
                    except Exception as e:
                        print(e)
                        e_str = str(e)
                        cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                        print(cmd)
                        user_session.execute(text(cmd))
                        log_errors(user_session, event_id, event_name, str(e))
                        break
                if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                    print(f"less than {timeout_mili_seconds / 1000} seconds remaining")
                    user_session.execute(insert(table_name).values(values_list))
                    user_session.commit()
                    return start_from_id

        if table_name:
            if (no_data is False) and type(values_list) == list:
                try:
                    print("Executing SQL to insert data in tables")
                    values_list = [x for x in values_list if x]
                    if values_list:
                        user_session.execute(insert(table_name).values(values_list))
                        user_session.commit()
                    report_status = 'DONE'
                    is_success = True
                    print("Report download process completed")
                except Exception as e:
                    traceback.print_exc()
                    print(f"Error occurred while inserting data into tables: {e}")
                    report_status = 'PENDING'
                    e_str = str(e)
                    cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
                    print(cmd)
                    user_session.execute(text(cmd))
                    log_errors(user_session, event_id, event_name, str(e))
            elif not no_data and values_list == True:
                report_status = 'DONE'
                is_success = True
            else:
                print("Report has no data")
                report_status = 'NO_DATA'
                is_success = True
        else:
            print("Invalid report name")
            report_status = 'FAILED'

        if retry_count + 1 >= RETRY_COUNT:
            report_status = 'FAILED'

        updated_values = {'event_status': report_status,
                          'updated_at': int(datetime.now().timestamp())}
        where_condition = {'id': event_id}
        update_system_event_table(user_session, updated_values, where_condition)

        return is_success, report_status
    except Exception as e:
        traceback.print_exc()
        print(f"Exception occurred in add_data_into_db function: {e}")
        e_str = str(e).replace("'", '')
        cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
        print(cmd)
        user_session.execute(text(cmd))
        log_errors(user_session, event_id, event_name, str(e))
        updated_values = {'event_status': 'PENDING',
                          'retry_count': retry_count + 1,
                          'updated_at': int(datetime.now().timestamp())}
        where_condition = {'id': event_id}
        update_system_event_table(user_session, updated_values, where_condition)
        return False, 'FAILED'

