import os
import json
import copy as cp
import traceback
import mysql.connector
from mysql.connector import conversion
from retry import retry
from datetime import datetime
from query_config import *
from decimal import Decimal
from config import DB_TABLE_NAME_MAPPING, decimal_to_float
from dotenv import load_dotenv

load_dotenv()


conversion.MySQLConverter.decimal = decimal_to_float


class CustomMySQLConnection(mysql.connector.MySQLConnection):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # self._type_converters.update(custom_conversion)


@retry(Exception, tries=3, delay=3)
def get_connection(user_details=None, engine=False):
    conn = None
    
    host = os.environ.get('host','')
    username = os.environ.get('user','')
    password = os.environ.get('password','')
    database = user_details.get('database','') if user_details else os.environ.get('database', '')

    
    conn = CustomMySQLConnection(
        host=host,
        user=username,
        password=password,
        database=database
    )

    return conn


@retry(Exception, tries=3, delay=3)
def retry_get_db_details(data):
    
    res = None

    conn = get_connection()

    cur = conn.cursor(dictionary=True)

    cur.execute(GET_USER_DETAILS, data)

    res = cur.fetchone()

    if conn:
        conn.close()
    
    return res


@retry(Exception, tries=3, delay=3)
def retry_get_cred_details(data, user_details):
    
    res = None

    conn = get_connection(user_details=user_details)

    cur = conn.cursor(dictionary=True)

    cur.execute(GET_CRED_DETAILS, data)

    res = cur.fetchone()

    if conn:
        conn.close()
    
    return res


@retry(Exception, tries=3, delay=3)
def retry_get_rule_details(data, user_db_details):
    
    res = None

    conn = get_connection(user_db_details)

    cur = conn.cursor(dictionary=True)
    print(data)
    cur.execute(GET_RULE_DETAILS, data)

    res = cur.fetchone()

    if conn:
        conn.close()
    
    return res



@retry(Exception, tries=3, delay=3)
def retry_get_event_details(data, user_db_details):
    
    res = None

    conn = get_connection(user_details=user_db_details)

    cur = conn.cursor(dictionary=True)

    cur.execute(GET_EVENT_DETAILS, data)

    res = cur.fetchone()

    if conn:
        conn.close()
    
    return res


@retry(Exception, tries=3, delay=3)
def retry_get_calculated_data(table_name, column_list, column_name, data, user_db_details):
    
    res = None

    conn = get_connection(user_db_details)

    cur = conn.cursor(dictionary=True)

    cur.execute(
        GET_CALCULATED_DATA.replace(
            "column_list",
            column_list
            ).replace(
                "table_name",
                table_name
            ).replace(
                "group_by_column_name",
                column_name
            ),
        data
    )

    res = cur.fetchone()

    if conn:
        conn.close()
    
    return res


@retry(Exception, tries=3, delay=3)
def retry_get_campaign_data(data, user_db_details):
    
    res = None

    conn = get_connection(user_db_details)

    cur = conn.cursor(dictionary=True)

    cur.execute(GET_CAMPAIGN_DATA.replace("ids", data))

    res = cur.fetchall()

    if conn:
        conn.close()
    
    return res


@retry(Exception, tries=3, delay=3)
def retry_get_adgroup_data(data, user_db_details):
    
    res = None

    conn = get_connection(user_db_details)

    cur = conn.cursor(dictionary=True)

    cur.execute(GET_AD_GROUP_DATA.replace("ids", data))

    res = cur.fetchall()

    if conn:
        conn.close()
    
    return res


@retry(Exception, tries=3, delay=3)
def retry_insert_execution_logs(data, user_db_details):
    conn = None
    try:
        conn = get_connection(user_db_details)
        cur = conn.cursor(buffered=True)
        if isinstance(data, list):
            cur.executemany(INSERT_EXECUTION_LOGS, data)
        else:
            cur.execute(INSERT_EXECUTION_LOGS, data)
        conn.commit()
    except Exception:
        if conn:
            conn.rollback()
        raise
    finally:
        if conn:
            conn.close()


@retry(Exception, tries=3, delay=3)
def retry_insert_applied_logs(data, user_db_details):
    conn = None
    try:
        conn = get_connection(user_db_details)
        cur = conn.cursor(buffered=True)
        if isinstance(data, list):
            cur.executemany(INSERT_APPLIED_LOGS, data)
        else:
            cur.execute(INSERT_APPLIED_LOGS, data)
        conn.commit()
    except Exception:
        if conn:
            conn.rollback()
        raise
    finally:
        if conn:
            conn.close()


@retry(Exception, tries=3, delay=3)
def retry_update_system_event_process(data, user_db_details):
    conn = None
    try:
        conn = get_connection(user_db_details)
        cur = conn.cursor(buffered=True)
        cur.execute(UPDATE_SYSTEM_EVENT_PROCESS, data)
        conn.commit()
    except Exception:
        if conn:
            conn.rollback()
        raise
    finally:
        if conn:
            conn.close()


#############################################################################################


def get_db_details(user_id):
    data = None
    
    try:
        data = (user_id, )
        data = retry_get_db_details(data)
    except Exception as error:
        data = None
        print(f"get_user_details | Error: {error}")
        traceback.print_exc()
    
    return data


def get_rule_details(rule_id, user_db_details):
    data = None
    
    try:
        data = retry_get_rule_details((rule_id,), user_db_details)
    except Exception as error:
        data = None
        print(f"get_rule_details | Error: {error}")
        traceback.print_exc()
    
    return data


def get_calculated_data(start_date, end_date, campaign_detail, user_db_details):
    data = None
    
    try:

        db_params = cp.deepcopy(
            DB_TABLE_NAME_MAPPING.get(campaign_detail.get("campaign_type"))
        )

        if not db_params:
            return None
        print(f"get_calculated_data | Start calculating data for {campaign_detail.get('campaign_id')}")
        data = (
            campaign_detail.get("campaign_id", ""),
            start_date.strftime("%Y-%m-%d"),
            end_date.strftime("%Y-%m-%d")
        )
        data = retry_get_calculated_data(
            db_params.get("table_name", ""),
            db_params.get("column_list", ""),
            db_params.get("group_column_name", ""),
            data,
            user_db_details
        )
        del db_params
        
        # if isinstance(data, list):
        #     for idx, dd in enumerate(data):
        if data:
            for key in data:
                if isinstance(data[key], Decimal):
                    data[key] = float(data[key])
            campaign_detail.update(
                data
            )
        print(f"get_calculated_data | End calculating data for {campaign_detail.get('campaign_id')}")
    except Exception as error:
        print(f"get_ad_item_data | Error: {error}")
        traceback.print_exc()
    
    return campaign_detail


def get_campaign_data(ids, user_db_details):
    data = None
    
    try:
        data = ids
        data = retry_get_campaign_data(data, user_db_details)
    except Exception as error:
        data = None
        print(f"get_campaign_data | Error: {error}")
        traceback.print_exc()
    
    return data


def get_adgroup_data(ids, user_db_details):
    data = None
    
    try:
        data = ids
        data = retry_get_adgroup_data(data, user_db_details)
    except Exception as error:
        data = None
        print(f"get_ad_group_data | Error: {error}")
        traceback.print_exc()
    
    return data


def insert_execution_logs(data, user_db_details):
    try:
        col_list = [
            "date", "rule_name", "rule_id", "master_rule_id", "campaign_id", "campaign_name",
            "ad_group_id", "ad_group_name", "target_id", "keyword_id", "keyword_text", "message",
            "targeting_expression_type", "display_change_text", "advertising_type", "target_text",
            "old_budget", "old_bid", "rule_type", "new_bid", "new_budget", "status", "match_type", "targeting_expression_value",
            "remark", "marketplace_id", "marketplace_name", "profile_id", "created_at", "updated_at", "change_type"
        ]
        if isinstance(data, dict):
            data = {
                x:data.get(x, "") for x in col_list
            }
        else:
            for idx, dictionary in enumerate(data):
                missing_columns = set(col_list) - dictionary.keys()
                if missing_columns:
                    for column in missing_columns:
                        data[idx][column] = ""

        retry_insert_execution_logs(data, user_db_details)
    except Exception as error:
        print(f"insert_execution_logs | Error: {error}")
        traceback.print_exc()


def insert_applied_logs(data, user_db_details):
    try:
        col_list = [
            "date", "rule_type", "rule_id", "master_rule_id", "advertising_type", "campaign_id", "campaign_name",
            "ad_group_id", "ad_group_name", "target_id", "targeting_expression_type", "targeting_expression_value",
            "keyword_id", "keyword_text", "match_type", "old_bid", "new_bid", "old_budget", "new_budget",
            "display_change_text", "remark", "marketplace_id", "marketplace_name", "profile_id", "created_at", "updated_at"
        ]
        if isinstance(data, dict):
            data = {
                x:data.get(x, "") for x in col_list
            }
        else:
            for idx, dictionary in enumerate(data):
                missing_columns = set(col_list) - dictionary.keys()
                if missing_columns:
                    for column in missing_columns:
                        data[idx][column] = ""

        retry_insert_applied_logs(data, user_db_details)
    except Exception as error:
        print(f"insert_applied_logs | Error: {error}")
        traceback.print_exc()


def update_system_event_process(c_tz, status, event_id, user_db_details, note=""):
    try:
        data = (status, note, datetime.now(c_tz).timestamp(), event_id)
        retry_update_system_event_process(data, user_db_details)
    except Exception as error:
        print(f"update_system_event_process | Error: {error}")
        traceback.print_exc()


def get_event_details(event_id, user_db_details):
    data = None
    
    try:
        data = (event_id, )
        data = retry_get_event_details(data, user_db_details)
    except Exception as error:
        data = {}
        print(f"get_event_details | Error: {error}")
        traceback.print_exc()
    
    return data


def get_cred_details(marketplace_name, user_db_details):
    data = None
    
    try:
        data = retry_get_cred_details((marketplace_name, ), user_db_details)
        data = json.loads(data.get('credential_details')) if isinstance(data.get('credential_details'), str) else data
        data = {
            "refresh_token": data.get("refresh_token", ""),
            "client_id": data.get("client_id", ""),
            "client_secret": data.get("client_secret", ""),
            "profile_id": str(data.get("profile_id", ""))
        }
    except Exception as error:
        data = {}
        print(f"retry_get_dpc_details | Error: {error}")
        traceback.print_exc()
    
    return data

