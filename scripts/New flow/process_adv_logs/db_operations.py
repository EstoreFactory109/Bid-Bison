import os
import traceback
from datetime import datetime, timedelta
from retry import retry
from query_config import *
from dotenv import load_dotenv
from mysql.connector import Error
import mysql.connector

load_dotenv()


class db_operations:
    def __init__(self, log_prefix, user_details=None):
        self.log_prefix = log_prefix
        self.user_details = user_details
        self.conn = None

    @retry(Exception, tries=3, delay=3)
    def get_connection(self, is_admin=False):

        dbconfig = {
            "user": os.environ.get('user'),
            "password": os.environ.get('password'),
            "host": os.environ.get('host'),
            "database": self.user_details.get('db_name', '') if not is_admin else os.environ.get('database'),
        }

        try:
            if not is_admin:
                self.conn = conn = mysql.connector.connect(
                    host=dbconfig.get("host"),
                    user=dbconfig.get("user"),
                    password=dbconfig.get("password"),
                    database=dbconfig.get("database")
                )
            elif is_admin:
                return mysql.connector.connect(
                    host=dbconfig.get("host"),
                    user=dbconfig.get("user"),
                    password=dbconfig.get("password"),
                    database=dbconfig.get("database")
                )

        except Error as e:
            print(f"{self.log_prefix} | Error: {e}")
        except Exception as p:
            print(f"{self.log_prefix} | Error: {p}")

        return self.conn

    def close_connection(self):

        if self.conn:
            self.conn.close()

    @retry(Exception, tries=3, delay=3)
    def retry_insert_error_logs(self, data):

        res = None

        conn = self.get_connection(is_admin=True)

        cur = conn.cursor(buffered=True)

        cur.execute(INSERT_SYSTEM_EVENTS_LOG, data)

        conn.commit()

        if conn:
            conn.close()

        return res

    @retry(Exception, tries=3, delay=3)
    def retry_update_inprogress_record(self, data):

        res = None

        conn = self.get_connection()

        cur = conn.cursor(buffered=True)

        cur.execute(UPDATE_INPROGRESS_RECORD, data)

        conn.commit()

        if conn:
            conn.close()

        return res

    @retry(Exception, tries=3, delay=3)
    def retry_get_system_event_data(self):

        res = None

        conn = self.get_connection()

        cur = conn.cursor(dictionary=True)

        cur.execute(GET_SYSTEM_EVENT_DATA_EXPORT)
        res0 = cur.fetchall()

        cur.execute(GET_SYSTEM_EVENT_DATA)
        res1 = cur.fetchall()

        cur.execute(GET_SYSTEM_EVENT_DATA_REQUESTED)
        res2 = cur.fetchall()

        cur.execute(GET_SYSTEM_EVENT_DATA_INPROCESS)
        res3 = cur.fetchall()

        res = [res1, res2, res3, res0]
        if conn:
            conn.close()

        return res

    @retry(Exception, tries=3, delay=3)
    def retry_get_amazon_creds(self, data):

        res = None

        conn = self.get_connection()

        cur = conn.cursor(dictionary=True)

        cur.execute(GET_AMAZON_CREDS, data)

        res = cur.fetchone()

        if conn:
            conn.close()

        return res

    @retry(Exception, tries=3, delay=3)
    def retry_update_report_id(self, data, retry_count=None):

        res = None

        conn = self.get_connection()

        cur = conn.cursor(dictionary=True)
        if retry_count:
            cur.execute(UPDATE_REPORT_ID, data)
        else:
            cur.execute(UPDATE_REPORT_ID_NEW, data)

        conn.commit()

        if conn:
            conn.close()

        return res

    @retry(Exception, tries=3, delay=3)
    def retry_update_report_status(self, data):

        res = None

        conn = self.get_connection()

        cur = conn.cursor(dictionary=True)

        cur.execute(UPDATE_REPORT_STATUS, data)

        conn.commit()

        if conn:
            conn.close()

        return res

    @retry(Exception, tries=3, delay=3)
    def retry_update_last_used_datetime(self, data):

        res = None

        conn = self.get_connection()

        cur = conn.cursor(dictionary=True)

        cur.execute(UPDATE_LAST_USED_DATETIME, data)

        conn.commit()

        if conn:
            conn.close()

        return res

    @retry(Exception, tries=3, delay=3)
    def retry_update_event_status(self, data, is_retry):

        res = None

        conn = self.get_connection()

        cur = conn.cursor(dictionary=True)

        if is_retry:
            cur.execute(UPDATE_EVENT_STATUS_WITH_RETRY, data)
        else:
            cur.execute(UPDATE_EVENT_STATUS, data)

        conn.commit()

        if conn:
            conn.close()

        return res

    @retry(Exception, tries=3, delay=3)
    def retry_update_event_by_report_id(self, data):

        conn = self.get_connection()

        cur = conn.cursor(dictionary=True)

        cur.execute(UPDATE_EVENT_BY_REPORT_ID, data)

        conn.commit()

        if conn:
            conn.close()

    #############################################################################################

    def insert_error_logs(self, **kargs):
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

            self.retry_insert_error_logs(data)

        except Exception as error:
            print(f"{self.log_prefix} | insert_execution_logs | Error: {error}")
            traceback.print_exc()

    def update_inprogress_record(self, event_id):
        try:
            data = (
                datetime.now().timestamp(),
                event_id
            )
            self.retry_update_inprogress_record(data)

        except Exception as error:
            print(f"{self.log_prefix} | update_inprogress_record | Error: {error}")
            traceback.print_exc()
            self.insert_error_logs(
                event_name="Process Logs ADV - DB Operation",
                event_type="Process Logs ADV - DB Operation",
                error_code=500,
                url="Lambda Function: process_logs_adv -> db_operation.py -> update_inprogress_record",
                error_message=f"Error occurred while processing logs",
                error_data=f"""Process ADV Logs | {traceback.format_exc().replace("'", "").replace('"', "")}"""
            )

    def get_system_event_data(self):
        data = []

        try:
            data = self.retry_get_system_event_data()

            if not data:
                print(f"{self.log_prefix} | get_system_event_data | Event data not found")
                return data

            if data:
                data1 = data[0]
                data2 = data[1]
                data3 = data[2]
                data4 = data[3]

                data = []

                if data3:
                    if isinstance(data3, list):
                        for d in data3:
                            if d.get("event_status") == 'IN_PROGRESS':

                                d['updated_at'] = datetime.fromtimestamp(d.get("updated_at"))

                                if (d.get("updated_at") + timedelta(minutes=60)) < datetime.now():

                                    self.update_inprogress_record(d.get("id"))

                                else:
                                    data.append(d)
                    elif isinstance(data3, dict):
                        if data3.get("event_status") == 'IN_PROGRESS':

                            data3['updated_at'] = datetime.fromtimestamp(data3.get("updated_at"))

                            if (data3.get("updated_at") + timedelta(minutes=60)) < datetime.now():

                                self.update_inprogress_record(data3.get("id"))

                            else:
                                data.append(data3)

                if not data:
                    if data2:
                        data.extend(data2)
                    if data4:
                        data.extend(data4)

                # if not data and data1:
                data.extend(data1)

        except Exception as error:
            data = []
            print(f"{self.log_prefix} | get_system_event_data | Error: {error}")
            traceback.print_exc()
            self.insert_error_logs(
                event_name="Process Logs ADV - DB Operation",
                event_type="Process Logs ADV - DB Operation",
                error_code=500,
                url="Lambda Function: process_logs_adv -> db_operation.py -> get_system_event_data",
                error_message=f"Error occurred while processing logs",
                error_data=f"""Process ADV Logs | {traceback.format_exc().replace("'", "").replace('"', "")}"""
            )

        return data

    def get_amazon_creds(self, marketplace_id):
        data = {}

        try:
            params = (
                marketplace_id,
            )
            data = self.retry_get_amazon_creds(params)
        except Exception as error:
            data = {}
            print(f"{self.log_prefix} | get_amazon_creds | Error: {error}")
            traceback.print_exc()
            self.insert_error_logs(
                event_name="Process Logs ADV - DB Operation",
                event_type="Process Logs ADV - DB Operation",
                error_code=500,
                url="Lambda Function: process_logs_adv -> db_operation.py -> get_amazon_creds",
                error_message=f"Error occurred while processing logs",
                error_data=f"""Process ADV Logs | {traceback.format_exc().replace("'", "").replace('"', "")}"""
            )

        return data

    def update_report_id(self, report_id, request_time, event_record, retry_count=None):
        data = {}

        try:
            if retry_count:
                params = (
                    report_id,
                    request_time,
                    datetime.now().timestamp(),
                    event_record.get("id")
                )
                data = self.retry_update_report_id(params, retry_count)
            else:
                params = (
                    report_id,
                    request_time,
                    datetime.now().timestamp(),
                    0, event_record.get("id")
                )
                data = self.retry_update_report_id(params, retry_count)

        except Exception as error:
            data = {}
            print(f"{self.log_prefix} | update_report_id | Error: {error}")
            traceback.print_exc()
            self.insert_error_logs(
                event_name="Process Logs ADV - DB Operation",
                event_type="Process Logs ADV - DB Operation",
                error_code=500,
                url="Lambda Function: process_logs_adv -> db_operation.py -> update_report_id",
                error_message=f"Error occurred while processing logs",
                error_data=f"""Process ADV Logs | {traceback.format_exc().replace("'", "").replace('"', "")}"""
            )

        return data

    def update_report_status(self, status, failure_reason, event_record):
        data = {}

        try:
            params = (
                status,
                failure_reason,
                event_record.get("id")
            )
            data = self.retry_update_report_status(params)
        except Exception as error:
            data = {}
            print(f"{self.log_prefix} | update_report_status | Error: {error}")
            traceback.print_exc()
            self.insert_error_logs(
                event_name="Process Logs ADV - DB Operation",
                event_type="Process Logs ADV - DB Operation",
                error_code=500,
                url="Lambda Function: process_logs_adv -> db_operation.py -> update_report_status",
                error_message=f"Error occurred while processing logs",
                error_data=f"""Process ADV Logs | {traceback.format_exc().replace("'", "").replace('"', "")}"""
            )

        return data

    def update_last_used_datetime(self, cred_id):

        try:
            params = (
                datetime.now().timestamp(),
                cred_id
            )
            self.retry_update_last_used_datetime(params)
        except Exception as error:

            print(f"{self.log_prefix} | update_last_used_datetime | Error: {error}")
            traceback.print_exc()
            self.insert_error_logs(
                event_name="Process Logs ADV - DB Operation",
                event_type="Process Logs ADV - DB Operation",
                error_code=500,
                url="Lambda Function: process_logs_adv -> db_operation.py -> update_last_used_datetime",
                error_message=f"Error occurred while processing logs",
                error_data=f"""Process ADV Logs | {traceback.format_exc().replace("'", "").replace('"', "")}"""
            )

    def update_event_status(self, e_status, event_id, note="", is_retry=True):

        try:
            params = (
                e_status,
                note,
                datetime.now().timestamp(),
                event_id
            )
            self.retry_update_event_status(params, is_retry)
        except Exception as error:

            print(f"{self.log_prefix} | update_event_status | Error: {error}")
            traceback.print_exc()
            self.insert_error_logs(
                event_name="Process Logs ADV - DB Operation",
                event_type="Process Logs ADV - DB Operation",
                error_code=500,
                url="Lambda Function: process_logs_adv -> db_operation.py -> update_event_status",
                error_message=f"Error occurred while processing logs",
                error_data=f"""Process ADV Logs | {traceback.format_exc().replace("'", "").replace('"', "")}"""
            )

    def update_event_by_report_id(self, report_id, event_details):

        try:
            params = (
                "DUPLICATE",
                f"""Marked as duplicate. Identical configuration exists on {event_details.get('data_start_time')}-{event_details.get('data_end_time')}.""",
                datetime.now().timestamp(),
                report_id
            )
            self.retry_update_event_by_report_id(params)
        except Exception as error:

            print(f"{self.log_prefix} | update_event_by_report_id | Error: {error}")
            traceback.print_exc()
            self.insert_error_logs(
                event_name="Process Logs ADV - DB Operation",
                event_type="Process Logs ADV - DB Operation",
                error_code=500,
                url="Lambda Function: process_logs_adv -> db_operation.py -> update_event_by_report_id",
                error_message=f"Error occurred while processing logs",
                error_data=f"""Process ADV Logs | {traceback.format_exc().replace("'", "").replace('"', "")}"""
            )
