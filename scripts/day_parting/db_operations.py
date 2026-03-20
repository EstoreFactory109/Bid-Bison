import os
import json
import traceback
import mysql.connector
from datetime import datetime
import pytz
from retry import retry
from query_config import *
from decimal import Decimal
from dotenv import load_dotenv

load_dotenv()

@retry(Exception, tries=3, delay=3)
def get_connection(user_details=None):
    conn = None
    
    host = os.environ.get("host", "")
    username = os.environ.get("user", "")
    password = os.environ.get("password", "")
    database = user_details.get('database','') if user_details else os.environ.get("database", "")


    conn = mysql.connector.connect(
        host=host,
        user=username,
        password=password,
        database=database
    )

    return conn


@retry(Exception, tries=3, delay=3)
def retry_get_dpc_details(data, user_db_details):
    
    res = None

    conn = get_connection(user_db_details)

    cur = conn.cursor(dictionary=True)

    cur.execute(GET_DPC_DETAILS, data)

    res = cur.fetchone()

    if conn:
        conn.close()
    
    return res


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
def retry_get_cred_details(user_details):
    
    res = None

    conn = get_connection(user_details=user_details)

    cur = conn.cursor(dictionary=True)

    cur.execute(GET_CRED_DETAILS)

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
def retry_get_previous_bid(data, user_db_details, is_targeting):
    
    res = None

    conn = get_connection(user_details=user_db_details)

    cur = conn.cursor(dictionary=True)

    if is_targeting:
        cur.execute(GET_PREVIOUS_DETAILS.replace("column_name", "target_id"), data)
    else:
        cur.execute(GET_PREVIOUS_DETAILS.replace("column_name", "keyword_id"), data)

    res = cur.fetchone()

    if conn:
        conn.close()
    
    return res


@retry(Exception, tries=3, delay=3)
def retry_get_targeting_text(data, user_db_details):
    
    res = None

    conn = get_connection(user_details=user_db_details)

    cur = conn.cursor(dictionary=True)

    # query = GET_TARGETING_TEXT % ', '.join(['%s'] * len(data))
    query = f"SELECT targeting, keyword_id FROM sp_targeting_report WHERE keyword_id IN ({','.join(['%s'] * len(data))})"

    cur.execute(query, tuple(data))

    res = cur.fetchall()

    if conn:
        conn.close()
    
    return res


@retry(Exception, tries=3, delay=3)
def retry_get_adgroup_dict(data, user_db_details):
    
    res = None

    conn = get_connection(user_details=user_db_details)

    cur = conn.cursor(dictionary=True)

    # query = GET_TARGETING_TEXT % ', '.join(['%s'] * len(data))
    query = f"SELECT ad_group_name, ad_group_id FROM sp_targeting_report WHERE ad_group_id IN ({','.join(['%s'] * len(data))})"

    cur.execute(query, tuple(data))

    res = cur.fetchall()

    if conn:
        conn.close()
    
    return res


@retry(Exception, tries=3, delay=3)
def retry_insert_dph_logs(data, user_db_details):
    
    res = None

    conn = get_connection(user_db_details)

    cur = conn.cursor(buffered=True)

    if isinstance(data, list):
        cur.executemany(INSERT_DPH_LOGS, data)
    else:
        cur.execute(INSERT_DPH_LOGS, data)
    try:
        conn.commit()
    except Exception as error:
        conn.rollback()
        print(error)
        traceback.print_exc()

    if conn:
        conn.close()
    
    return res


@retry(Exception, tries=3, delay=3)
def retry_update_system_event_process(data, user_db_details):
    
    res = None

    conn = get_connection(user_db_details)

    cur = conn.cursor(buffered=True)

    cur.execute(UPDATE_SYSTEM_EVENT_PROCESS, data)
        
    conn.commit()

    if conn:
        conn.close()
    
    return res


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


def get_dpc_details(event_details, user_db_details):
    data = None
    
    try:
        data = retry_get_dpc_details(event_details, user_db_details)
    except Exception as error:
        data = None
        print(f"retry_get_dpc_details | Error: {error}")
        traceback.print_exc()
    
    return data


def get_cred_details(user_db_details):
    data = None
    
    try:
        data = retry_get_cred_details(user_db_details)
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


def insert_dph_logs(log_prefix, data, user_db_details):
    try:
        col_list = [
            "system_event_process_id", "date", "day_parting_id", "time", "advertising_type", "campaign_id", "campaign_name", "ad_group_id",
            "ad_group_name", "target_id", "target_text", "targeting_expression_type", "targeting_expression_value",
            "keyword_id", "keyword_text", "match_type", "old_bid", "new_bid", "remark", "marketplace_id",
            "marketplace_name", "created_at", "updated_at"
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

        retry_insert_dph_logs(data, user_db_details)
    except Exception as error:
        print(f"insert_dph_logs |{log_prefix} Error: {error}")
        traceback.print_exc()


def update_system_event_process(c_tz, log_prefix, status, event_id, user_db_details, note=""):
    try:
        data = (status, note, datetime.now(c_tz).timestamp(), event_id)
        retry_update_system_event_process(data, user_db_details)
    except Exception as error:
        print(f"update_system_event_process |{log_prefix} Error: {error}")
        traceback.print_exc()


def get_previous_bid(log_prefix, keyword_id, bid, user_db_details, is_targeting=False):
    data = 0
    try:
        data = retry_get_previous_bid(
            (keyword_id, bid, bid),
            user_db_details,
            is_targeting
            )
        if isinstance(data, dict):
            data = data.get("old_bid", 0)
    except Exception as error:
        print(f"get_previous_bid |{log_prefix} Error: {error}")
        traceback.print_exc()
        data = 0
    return data


def get_targeting_text(log_prefix, targets_list, user_db_details):
    data = {}
    try:
        data = retry_get_targeting_text(
            targets_list,
            user_db_details
            )
        if data:
            
            data = {
                x.get("keyword_id"): x.get("targeting") for x in data
            }
        elif isinstance(data, list) and not data:
            data = {}
        print(data)
    except Exception as error:
        print(f"get_targeting_text |{log_prefix} Error: {error}")
        traceback.print_exc()
        data = {}
    return data


def get_adgroup_dict(log_prefix, ad_group_list, user_db_details):
    data = {}
    try:
        data = retry_get_adgroup_dict(
            ad_group_list,
            user_db_details
            )
        if data:
            
            data = {
                x.get("ad_group_id"): x.get("ad_group_name") for x in data
            }
        elif isinstance(data, list) and not data:
            data = {}
        print(data)
    except Exception as error:
        print(f"get_adgroup_dict |{log_prefix} Error: {error}")
        traceback.print_exc()
        data = {}
    return data
