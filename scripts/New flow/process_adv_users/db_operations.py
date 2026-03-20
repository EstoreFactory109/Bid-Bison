import os
import pytz
import traceback
import mysql.connector
from datetime import datetime
from retry import retry
from query_config import *
from dotenv import load_dotenv

load_dotenv()

pst = pytz.timezone('America/Los_Angeles')


@retry(Exception, tries=3, delay=3)
def get_connection(user_details=None, is_global=False):
    conn = None

    host = os.environ.get('host')
    username = os.environ.get('user')
    password = os.environ.get('password')
    database = user_details.get('db_name', '') if user_details else os.environ.get('database')

    conn = mysql.connector.connect(
        host=host,
        user=username,
        password=password,
        database=database
    )

    return conn


@retry(Exception, tries=3, delay=3)
def retry_insert_error_logs(data):

    res = None

    conn = get_connection()

    cur = conn.cursor(buffered=True)

    cur.execute(INSERT_SYSTEM_EVENTS_LOG, data)

    conn.commit()

    if conn:
        conn.close()

    return res


@retry(Exception, tries=3, delay=3)
def retry_get_user_db(data):

    res = None

    conn = get_connection()

    cur = conn.cursor(dictionary=True)
    
    if data:
        cur.execute(GET_USER_DB_BY_ID, data)
    else:
        cur.execute(GET_USER_DB)

    res = cur.fetchall()

    if conn:
        conn.close()

    return res


#############################################################################################


def insert_error_logs(**kargs):
    try:
        data = {
            "user_id": kargs.get("user_id"),
            "seller_name": kargs.get("seller_name"),
            "email": kargs.get("email"),
            "event_name": kargs.get("event_name"),
            "event_type": kargs.get("event_type"),
            "error_code": kargs.get("error_code"),
            "error_message": kargs.get("error_message"),
            "error_data": kargs.get("error_data"),
            "url": kargs.get("url"),
            "created_at": datetime.now().timestamp(),
            "updated_at": datetime.now().timestamp()
        }

        retry_insert_error_logs(data)
        
    except Exception as error:
        print(f"insert_execution_logs | Error: {error}")
        traceback.print_exc()


def get_user_db(users=None):
    data = {}

    try:
        u = (users,) if users else None
        data = retry_get_user_db(u)
    except Exception as error:
        data = {}
        print(f"get_user_db | Error: {error}")
        traceback.print_exc()
        insert_error_logs(
            event_name="Process Users ADV",
            event_type="Process Users ADV",
            error_code=500,
            url="Lambda Function: process_users_adv -> db_operations.py -> get_user_db",
            error_message= "Error occurred while processing users",
            error_data=traceback.format_exc().replace("'", "").replace('"', "")
        )

    return data
