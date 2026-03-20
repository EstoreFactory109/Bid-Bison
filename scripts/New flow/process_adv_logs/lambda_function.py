import os
import json
import boto3
import traceback
from time import sleep
from retry import retry
import concurrent.futures
from botocore.config import Config
from datetime import datetime, timedelta
from db_operations import db_operations
from adv_operations import adv_operations
from dotenv import load_dotenv

load_dotenv()


class process_adv_logs:

    def __init__(self):
        self.function_name = "report_download_adv"

    @retry(tries=3, delay=3)
    def call_lambda_function(self, payload):

        config = Config(read_timeout=900)
        print(f"{self.log_prefix} | Call lambda function | Setup Config done")

        lambda_client = boto3.client(
            'lambda',
            aws_access_key_id=os.environ['ACCESS_KEY'],
            aws_secret_access_key=os.environ['SECRET_KEY'],
            region_name=os.environ['REGION_NAME'],
            config=config
        )
        print(f"{self.log_prefix} | Call lambda function | Lambda Function object created")

        lambda_client.invoke(
            FunctionName=self.function_name,
            InvocationType='Event',
            Payload=json.dumps(payload)
        )
        print(f"{self.log_prefix} | Call lambda function | Lambda Function Triggered.")

    def process_user_log(self):
        print(f"{self.log_prefix} | Process User Log | Start getting system event process data")
        event_records = self.db_obj.get_system_event_data()
        print("len of event_records", len(event_records))
        count = 1
        for event_record in event_records:
            try:
                if not event_record:
                    print(f"{self.log_prefix} | Process User Log | event_record not found")
                    continue

                print(f"Process User Log | System Event Process ID: {event_record.get('id')}")
                event_details = json.loads(event_record.get("event_details", "{}"))
                print(f"{self.log_prefix} | Process User Log | End getting system event process data")

                print(f"{self.log_prefix} | Process User Log | Start getting Amazon ADV credentials from DB")
                self.user_sp_details = self.db_obj.get_amazon_creds(event_record.get("marketplace_id"))

                if not self.user_sp_details:
                    print(f"{self.log_prefix} | Process User Log | user_sp_detail not found")
                    break

                creds_last_used_datetime = self.user_sp_details.get("last_used_datetime", "")
                if creds_last_used_datetime:
                    creds_last_used_datetime = datetime.fromtimestamp(creds_last_used_datetime)
                    if not (creds_last_used_datetime + timedelta(minutes=1)) < datetime.now():
                        sleep(10)
                self.user_sp_detail = self.user_sp_details.get("credential_details", "{}")
                self.user_sp_detail = json.loads(self.user_sp_detail) if isinstance(self.user_sp_detail,
                                                                                    str) else self.user_sp_detail
                self.user_sp_detail = {
                    "refresh_token": self.user_sp_detail.get("refresh_token", ""),
                    "client_id": self.user_sp_detail.get("client_id", ""),
                    "client_secret": self.user_sp_detail.get("client_secret", ""),
                    "profile_id": str(self.user_sp_detail.get("profile_id", "")),
                }
                print()
                self.ad_obj = adv_operations(
                    log_prefix=self.log_prefix,
                    event_id=event_record.get("id"),
                    user_id=self.user_id,
                    seller_name=self.seller_name,
                    email=self.email,
                    db_obj=self.db_obj,
                    event_details=event_details,
                    user_db_detail=self.user_db_detail,
                    user_sp_detail=self.user_sp_detail,
                    marketplace_id=event_record.get("marketplace_id")
                )
                print(f"{self.log_prefix} | Process User Log | End getting Amazon ADV credentials from DB")

                if event_record.get("request_time") and event_details.get("report_id"):

                    if isinstance(event_record.get("request_time"), (int, str)):
                        t_request_time = datetime.fromtimestamp(event_record.get("request_time"))
                    else:
                        t_request_time = event_record.get("request_time")

                    print(t_request_time + timedelta(minutes=20), datetime.now())
                    if event_details.get('data_end_time') != event_details.get('data_start_time') and \
                            (t_request_time + timedelta(minutes=20)) < datetime.now():
                        print(f"Process User Log | Start updating event status on DB")
                        self.db_obj.update_event_status('PENDING', event_record.get("id"), is_retry=False)
                        print(f"Process User Log | End updating event status on DB")
                        continue

                    print(f"{self.log_prefix} | Process User Log | Start checking report status from Amazon")
                    # event_details = self.ad_obj.get_amazon_report_status(
                    #     event_record.get("id"),
                    #     self.user_id,
                    #     self.seller_name,
                    #     self.email,
                    #     event_details,
                    #     event_record.get("marketplace_id"),
                    #     self.user_sp_detail,
                    #     self.user_db_detail
                    #     )

                    event_details = self.ad_obj.get_amazon_report_status()
                    print(f"{self.log_prefix} | Process User Log | End checking report status from amazon")

                    print(f"Process User Log | Event Details: {event_details}")

                    if event_details:
                        print(f"{self.log_prefix} | Process User Log | Start updating report id on DB")
                        self.db_obj.update_report_status(event_details.get("report_status"),
                                                         event_details.get("failure_reason"), event_record)
                        print(f"{self.log_prefix} | Process User Log | End updating report id on DB")
                        if event_details.get("new_report_id"):
                            self.db_obj.update_report_id(event_details.get("report_id"),
                                                         event_details.get('request_time'), event_record,
                                                         event_details.get('retry_count'))

                    if event_details.get('report_status') in ['COMPLETED', 'SUCCESS', 'DONE']:
                        print(f"{self.log_prefix} | Process User Log | Start prepare lambda function payload")
                        lambda_payload = {
                            "event_date": str(event_record.get("event_date", "")),
                            "user_id": self.user_id,
                            "system_event_id": event_record.get("id", ""),
                            "username": self.user_db_detail.get("user"),
                            "password": self.user_db_detail.get("password"),
                            "host": self.user_db_detail.get("host"),
                            "port": 3306,
                            "db_name": self.user_db_detail.get("db_name"),
                            "marketplace_id": event_record.get("marketplace_id"),
                            "marketplace_name": event_record.get("marketplace"),
                            "event_details": event_details,
                            "event_name": event_record.get("event_name"),
                            "retry_count": event_record.get("retry_count"),
                            "client_id": self.user_sp_detail.get("client_id"),
                            "client_secret": self.user_sp_detail.get("client_secret"),
                            "profile_id": self.user_sp_detail.get("profile_id"),
                            "refresh_token": self.user_sp_detail.get("refresh_token"),
                            "campaign_type": event_details.get("campaign_type"),
                            "report_name": event_details.get("record_type"),
                            "report_id": event_details.get("report_id")
                        }
                        print(f"{self.log_prefix} | Process User Log | End prepare lambda function payload")

                        if count > 5:
                            continue
                        count += 1

                        print(f"Process User Log | Start updating event status on DB")
                        self.db_obj.update_event_status('IN_PROGRESS', event_record.get("id"))
                        print(f"Process User Log | End updating event status on DB")

                        self.call_lambda_function(lambda_payload)
                        print(f"Lambda handler | Called lambda function for user: {self.user_id}")

                    else:

                        print(
                            f"Process User Log | {event_details.get('report_status')} | Start updating updated_at on DB")
                        self.db_obj.update_event_status(
                            event_details.get('report_status') if event_details.get(
                                'report_status') == 'FAILED' else 'PENDING',
                            event_record.get("id"),
                            note=event_details.get('failure_reason'),
                            is_retry=False
                        )
                        print(f"Process User Log | End updating event status on DB")
                        sleep(10)
                        continue
                else:
                    print(f"{self.log_prefix} | Process User Log | Start generating report id")
                    # event_details, request_time = self.ad_obj.generate_report_id(
                    #     event_record.get("id"),
                    #     self.user_id,
                    #     self.seller_name,
                    #     self.email,
                    #     event_details,
                    #     event_record.get("marketplace_id"),
                    #     self.user_sp_detail,
                    #     self.user_db_detail
                    #     )
                    event_details, request_time = self.ad_obj.generate_report_id()
                    print(f"{self.log_prefix} | Process User Log | End generating report id")

                    if event_details.get("report_id") or event_details.get("campaign_type") in (
                            'Invoices', 'AmazonAttribution'):
                        print(f"Process User Log | Start updating report id on DB")
                        self.db_obj.update_report_id(event_details.get("report_id"), request_time, event_record)
                        print(f"Process User Log | End updating report id on DB")

                print(f"{self.log_prefix} | Process User Log | Start updating report id on DB")
                self.db_obj.update_last_used_datetime(self.user_sp_details.get("id"))
                print(f"{self.log_prefix} | Process User Log | End updating report id on DB")
            except Exception as error:
                print(f"Lambda handler |{self.user_id}-{self.seller_name}| Error: {error}")
                traceback.print_exc()
                self.db_obj.insert_error_logs(
                    user_id=self.user_id,
                    event_name="Process Logs ADV - Lambda Function",
                    event_type="Process Logs ADV - Lambda Function",
                    error_code=500,
                    seller_name=self.seller_name,
                    email=self.email,
                    url="Lambda Function: process_logs_adv - lambda_function.py -> process_user_log",
                    error_message=f"Error occurred while processing log ID: {event_record.get('id')} for user: {self.user_id}",
                    error_data=traceback.format_exc().replace("'", "").replace('"', "")
                )
        print(f"{self.log_prefix} | Process User Log | End getting system event process data")

    def run(self, user):

        try:
            self.user_id = user.get("id")
            self.seller_name = user.get("seller_name")
            self.email = user.get("email")
            self.log_prefix = f" {self.user_id} - {self.seller_name} "
            self.user_db_detail = {
                "host": user.get("host"),
                "user": user.get("user"),
                "password": user.get("db_password"),
                "db_name": user.get("db_name")
            }
            self.db_obj = db_operations(self.log_prefix, self.user_db_detail)

            print(f"Lambda handler | Start processing for {self.user_id} - {self.seller_name}")
            # with concurrent.futures.ThreadPoolExecutor() as executor:
            # executor.submit(self.process_user_log)
            self.process_user_log()
            print(f"Lambda handler | End processing for {self.user_id} - {self.seller_name}")

            self.db_obj.close_connection()
        except Exception as error:
            print(f"Lambda handler |{self.log_prefix}| Error: {self.error}")
            traceback.print_exc()
            self.db_obj.insert_error_logs(
                user_id=self.user_id,
                event_name="Process Logs ADV - Lambda Function",
                event_type="Process Logs ADV - Lambda Function",
                error_code=500,
                seller_name=self.seller_name,
                email=self.email,
                url="Lambda Function: process_logs_adv - lambda_function.py -> process_user",
                error_message=f"Error occurred while processing logs for user: {self.user_id}",
                error_data=traceback.format_exc().replace("'", "").replace('"', "")
            )
            self.db_obj.close_connection()


def lambda_handler(event, context):
    exit()
    start_time1 = datetime.now()
    print(f"Colud Watch id for current runnning : {context.log_stream_name}")
    print(f"Lambda handler | Start extracting event data")
    user_list = event.get("users", [])
    print(f"Lambda handler | End extracting event data")

    print(f"Lambda handler | Start user-wise processing")
    # with concurrent.futures.ThreadPoolExecutor(max_workers=5) as executor:
    obj_list = []
    futures = []
    for user in user_list:
        user_start_time = datetime.now()
        obj_list.append(
            process_adv_logs()
        )
        obj_list[-1].run(user)
        print(f"""Lambda handler | {user.get('id')} - User Process time {datetime.now() - user_start_time}""")

        # futures.append(
        # executor.submit(obj_list[-1].run, user)
        # )
    # concurrent.futures.wait(futures)  # Wait for all threads to complete
    print(f"Lambda handler | End user-wise processing")
    print(datetime.now() - start_time1)


if __name__ == '__main__':
    event = {'users': [
        # {'id': 2, 'user_id': 2, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
        #  'email': 'cord4.divyaraj@gmail.com', 'db_name': 'esf_db_tf867j01qv_divyaraj',
        #  'seller_name': None},
        # {'id': 3, 'user_id': 3, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
        #  'email': 'testuser@gmail.com', 'db_name': 'esf_db_xeakznwx4v_test', 'seller_name': None},
        # {'id': 5, 'user_id': 5, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
        #  'email': 'aclivia_nutritions@gmail.com', 'db_name': 'esf_db_o4yyv1kxtm_aclivia_nutritions',
        #  'seller_name': None},
        # {'id': 8, 'user_id': 8, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
        #  'email': 'umang@gmail.com', 'db_name': 'esf_db_8rhby6x9uq_umang_patel', 'seller_name': None},
        # {'id': 9, 'user_id': 9, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'},
        #                {'time_zone': 'America/Los_Angeles', 'marketplace_id': 'A2EUQ1WTGCTBG2'}],
        #  'email': 'Umang2@gmail.com', 'db_name': 'esf_db_zrydrpddej_umang_2', 'seller_name': None},
        # {'id': 10, 'user_id': 10, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
        #  'email': 'Umang3@gmail.com', 'db_name': 'esf_db_7ivltyz6mr_umang_3_', 'seller_name': None},
        # {'id': 11, 'user_id': 11, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'Australia/Sydney', 'marketplace_id': 'A39IBJ37TRP1C6'}],
        #  'email': 'umang4@gmail.com', 'db_name': 'esf_db_3iv97dzmfx_umang_4', 'seller_name': None},
        # {'id': 19, 'user_id': 19, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'},
        #                {'time_zone': 'America/Chicago', 'marketplace_id': 'A1AM78C64UM0Y8'}],
        #  'email': 'debjit@gmail.com', 'db_name': 'esf_db_bub5il69uo_debjit', 'seller_name': 'N/A'},
        # {'id': 20, 'user_id': 20, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
        #  'email': 'rohit@gmail.com', 'db_name': 'esf_db_fqhw6wp8kx_rohit', 'seller_name': 'N/A'},
        # {'id': 31, 'user_id': 31, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'Australia/Sydney', 'marketplace_id': 'A39IBJ37TRP1C6'}],
        #  'email': 'esfpasignia@gmail.com', 'db_name': 'esf_db_r3tbpz9ll7_pasignia', 'seller_name': None},
        # {'id': 32, 'user_id': 32, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
        #  'email': 'esfaclivia@gmail.com', 'db_name': 'esf_db_ro6gm4hz0e_aclivia', 'seller_name': None},
        # {'id': 34, 'user_id': 34, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'Europe/Brussels', 'marketplace_id': 'AMEN7PMS3EDWL'},
        #                {'time_zone': 'Etc/GMT', 'marketplace_id': 'A1F83G8C2ARO7P'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'APJ6JRA9NG5V4'},
        #                {'time_zone': 'Europe/Stockholm', 'marketplace_id': 'A2NODRKZP88ZB9'},
        #                {'time_zone': 'Europe/Warsaw', 'marketplace_id': 'A1C3SOZRARQ6R3'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'A13V1IB3VIYZZH'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'A1805IZSGTT6HS'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'A1RKKUPIHCS9HS'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'A1PA6795UKMFR9'},
        #                {'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'},
        #                {'time_zone': 'Asia/Singapore', 'marketplace_id': 'A19VAU5U5O7RUS'},
        #                {'time_zone': 'Australia/Sydney', 'marketplace_id': 'A39IBJ37TRP1C6'}],
        #  'email': 'esfintelligentformula@gmail.com', 'db_name': 'esf_db_nwhf85rbsg_intelligent_formula',
        #  'seller_name': None},
        # {'id': 35, 'user_id': 35, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'Etc/GMT', 'marketplace_id': 'A1F83G8C2ARO7P'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'APJ6JRA9NG5V4'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'A13V1IB3VIYZZH'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'A1RKKUPIHCS9HS'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'A1PA6795UKMFR9'},
        #                {'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
        #  'email': 'esfmmtfurniture@gmail.com', 'db_name': 'esf_db_32934gtik6_mmt_furniture',
        #  'seller_name': None},
        {'id': 49, 'user_id': 49, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
         'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
         'timezones': [{'time_zone': 'Australia/Sydney', 'marketplace_id': 'A39IBJ37TRP1C6'}],
         'email': 'esfdirectfromfactory@gmail.com', 'db_name': 'esf_db_yxthw829p4_direct_from_factory',
         'seller_name': None},
        {'id': 58, 'user_id': 58, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
         'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
         'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
         'email': 'esfreddynatural@gmail.com', 'db_name': 'esf_db_bwk5ejhfdn_reddy_natural', 'seller_name': None}
        # {'id': 53, 'user_id': 53, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'},
        #                {'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'},
        #                {'time_zone': 'Etc/GMT', 'marketplace_id': 'A1F83G8C2ARO7P'},
        #                {'time_zone': 'Europe/Stockholm', 'marketplace_id': 'A2NODRKZP88ZB9'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'APJ6JRA9NG5V4'},
        #                {'time_zone': 'Europe/Warsaw', 'marketplace_id': 'A1C3SOZRARQ6R3'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'A13V1IB3VIYZZH'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'A1805IZSGTT6HS'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'A1RKKUPIHCS9HS'},
        #                {'time_zone': 'Europe/Berlin', 'marketplace_id': 'A1PA6795UKMFR9'},
        #                {'time_zone': 'Europe/Brussels', 'marketplace_id': 'AMEN7PMS3EDWL'}],
        #  'email': 'esfstaudtskincare@gmail.com', 'db_name': 'esf_db_cg18xomcyy_staudt_skincare',
        #  'seller_name': None},
        # {'id': 56, 'user_id': 56, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'A2EUQ1WTGCTBG2'},
        #                {'time_zone': 'America/Chicago', 'marketplace_id': 'A1AM78C64UM0Y8'},
        #                {'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
        #  'email': 'esfrachaorganics@gmail.com', 'db_name': 'esf_db_c82gpy1vnj_racha_organics',
        #  'seller_name': None},
        # {'id': 58, 'user_id': 58, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
        #  'email': 'esfreddynatural@gmail.com', 'db_name': 'esf_db_bwk5ejhfdn_reddy_natural',
        #  'seller_name': None},
        # {'id': 65, 'user_id': 65, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'A2EUQ1WTGCTBG2'},
        #                {'time_zone': 'America/Chicago', 'marketplace_id': 'A1AM78C64UM0Y8'},
        #                {'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
        #  'email': 'esflifesource@gmail.com', 'db_name': 'esf_db_5rezhidbdi_lifesource',
        #  'seller_name': None},
        # {'id': 66, 'user_id': 66, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'A2EUQ1WTGCTBG2'},
        #                {'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
        #  'email': 'esfsticktitelenses@gmail.com', 'db_name': 'esf_db_3jvkx7177u_sticktite_lenses',
        #  'seller_name': None},
        # {'id': 68, 'user_id': 68, 'host': 'esf-ppc-tool-db.cfgaq6ieszc7.us-west-2.rds.amazonaws.com',
        #  'user': 'esfppctool', 'db_password': 'esfppc_dxAEwmaKQ2',
        #  'timezones': [{'time_zone': 'America/Los_Angeles', 'marketplace_id': 'ATVPDKIKX0DER'}],
        #  'email': 'esfbuoyupstyles@gmail.com', 'db_name': 'esf_db_x9fc9y10hq_buoy_up_styles',
        #  'seller_name': None}
    ]}
    lambda_handler(event, {})
