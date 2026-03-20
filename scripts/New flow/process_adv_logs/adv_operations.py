
import json
import traceback
from datetime import datetime
from config import REPORT_REQUEST_MAPPING, EXCEPTION_CLASS_TUPLE
from ad_api.base.marketplaces import Marketplaces
import time
from ad_api.api.sb.reports import Reports as sbReports
from ad_api.api.reports import Reports
from ad_api.api.exports import Exports
from ad_api.base.exceptions import (
    AdvertisingApiException,
    AdvertisingApiNotFoundException,
    AdvertisingApiTooManyRequestsException
)


class adv_operations:

    def __init__(self, **attributes):
        self.log_prefix = attributes.get("log_prefix")
        self.event_id = attributes.get("event_id")
        self.user_id = attributes.get("user_id")
        self.seller_name = attributes.get("seller_name")
        self.email = attributes.get("email")
        self.event_details = attributes.get("event_details")
        self.user_db_detail = attributes.get("user_db_detail")
        self.db_obj = attributes.get("db_obj")
        self.user_sp_detail = attributes.get("user_sp_detail")
        self.marketplace_id = attributes.get("marketplace_id")
        self.marketplaces_obj = attributes.get("marketplaces_obj")
        self.MARKETPLACE_ID_WISE_MAPPING = {
            'A1VC38T7YXB528': Marketplaces.JP,
            'A39IBJ37TRP1C6': Marketplaces.AU,
            'A19VAU5U5O7RUS': Marketplaces.SG,
            'A21TJRUUN4KGV': Marketplaces.IN,
            'A2VIGQ35RCS4UG': Marketplaces.AE,
            'A17E79C6D8DWNP': Marketplaces.SA,
            'A33AVAJ2PDY3EV': Marketplaces.TR,
            'ARBP9OOSHTCHU': Marketplaces.EG,
            'A1C3SOZRARQ6R3': Marketplaces.PL,
            'A2NODRKZP88ZB9': Marketplaces.SE,
            'APJ6JRA9NG5V4': Marketplaces.IT,
            'A1PA6795UKMFR9': Marketplaces.DE,
            'A1805IZSGTT6HS': Marketplaces.NL,
            'AMEN7PMS3EDWL': Marketplaces.BE,
            'A13V1IB3VIYZZH': Marketplaces.FR,
            'A1F83G8C2ARO7P': Marketplaces.UK,
            'A1F83G8C2ARO7P': Marketplaces.GB,
            'A1RKKUPIHCS9HS': Marketplaces.ES,
            'A2Q3Y263D00KWC': Marketplaces.BR,
            'A1AM78C64UM0Y8': Marketplaces.MX,
            'ATVPDKIKX0DER': Marketplaces.US,
            'A2EUQ1WTGCTBG2': Marketplaces.CA
        }

    def genrate_v2_report_id(self, body):
        try:
            record_type = {
                "sbCampaigns": 'campaigns',
                "sbAdGroup": 'adGroups',
                "sbKeywords": 'keywords',
                "sbTargeting": 'targets',
                "sbSearchTerm": "keywords"
            }
            resp = sbReports(
                credentials=self.user_sp_detail,
                marketplace=self.marketplaces_obj
            ).post_report(body=json.dumps(body), recordType=record_type.get(self.event_details.get('record_type')))
            resp_payload = resp.payload
            report_id = resp_payload.get('reportId', '')
            return report_id
        except AdvertisingApiTooManyRequestsException as e:
            print(f"get_report_status | 429 Too Many Requests Error: {e}")
            time.sleep(10)
            return self.genrate_v2_report_id(body)
        except AdvertisingApiException as e:
            if e.args and len(e.args) > 1 and isinstance(e.args[1], dict) and e.args[1].get('code') == '425':
                detail_msg = e.args[1].get('detail', '')
                print(f"| Duplicate request error: {detail_msg}")

                duplicate_id = ""
                if ":" in detail_msg:
                    duplicate_id = detail_msg.split(":")[-1].strip()

                self.event_details['report_id'] = duplicate_id
                self.event_details['status'] = "PENDING"
                self.event_details['failure_reason'] = detail_msg
                return duplicate_id
            else:
                raise e

    def genrate_v3_report_id(self, body):
        try:
            resp = Reports(
                credentials=self.user_sp_detail,
                marketplace=self.marketplaces_obj
            ).post_report(body=body)
            print("generate_report_id | End create Report ID")

            resp_payload = resp.payload
            report_id = resp_payload.get('reportId', '')
            return report_id
        except AdvertisingApiTooManyRequestsException as e:
            print(f"get_report_status | 429 Too Many Requests Error: {e}")
            time.sleep(10)
            return self.genrate_v3_report_id(body)
        except AdvertisingApiException as e:
            if e.args and len(e.args) > 1 and isinstance(e.args[1], dict) and e.args[1].get('code') == '425':
                detail_msg = e.args[1].get('detail', '')
                print(f"| Duplicate request error: {detail_msg}")

                duplicate_id = ""
                if ":" in detail_msg:
                    duplicate_id = detail_msg.split(":")[-1].strip()

                return duplicate_id
            else:
                raise e

    def get_report_status_v2(self):
        try:
            resp = sbReports(
                credentials=self.user_sp_detail,
                marketplace=self.marketplaces_obj
            ).get_report(self.event_details.get('report_id', ""))
            print("get_report_status | End get Report payload")

            resp_payload = resp.payload
            status = resp_payload.get('status', '')
            return status

        except AdvertisingApiNotFoundException as e:
            print(f"get_report_status | 404 Not Found Error: {e}")
            self.event_details['report_status'] = 'PENDING'
            self.event_details = self.request_report()
            self.event_details['failure_reason'] = 'Report Not Found 404'
            self.event_details['new_report_id'] = True
            self.event_details['request_time'] = None

        except AdvertisingApiTooManyRequestsException as e:
            print(f"get_report_status | 429 Too Many Requests Error: {e}")
            time.sleep(10)
            return self.get_report_status_v2()

    def get_report_status_v3(self):
        try:
            report_id = self.event_details.get("report_id_v3", "") if self.event_details.get(
                'campaign_type') == "SPONSORED_BRANDS" else self.event_details.get("report_id")
            if not report_id and self.event_details.get('record_type') == 'sbPurchasedProduct':
                report_id = self.event_details.get("report_id")
            resp = Reports(
                credentials=self.user_sp_detail,
                marketplace=self.marketplaces_obj
            ).get_report(report_id)
            print("get_report_status | End get Report payload")

            resp_payload = resp.payload
            status = resp_payload.get('status', '')
            return status

        except AdvertisingApiNotFoundException as e:
            print(f"get_report_status | 404 Not Found Error: {e}")
            self.event_details['report_status'] = 'PENDING'
            self.event_details = self.request_report()
            self.event_details['failure_reason'] = 'Report Not Found 404'
            self.event_details['new_report_id'] = True
            self.event_details['request_time'] = None

        except AdvertisingApiTooManyRequestsException as e:
            print(f"get_report_status | 429 Too Many Requests Error: {e}")
            time.sleep(10)
            return self.get_report_status_v3()

    def request_report(self):
        current_date = datetime.now().strftime('%Y-%m-%d')
        print(f"main | Report will creates {current_date} date")

        report_file_name = "{}_{}_daily_report_{}".format(
            self.event_details.get('campaign_type', ""),
            self.event_details.get('record_type', ""),
            current_date
        )
        report_file_name = report_file_name.replace(" ", "_")
        for data in REPORT_REQUEST_MAPPING:
            report_id = ""
            resp_payload = {}

            if self.event_details.get('campaign_type', "") == data.get('report_name') and self.event_details.get(
                    'record_type') == data.get('report_type'):
                try:
                    if self.event_details.get('campaign_type', "") in ["SPONSORED_PRODUCTS", "SPONSORED_DISPLAY",
                                                                       'SPONSORED_TELEVISION']:
                        print(f"{self.log_prefix} | generate_report_id | Start create Report ID")
                        resp = Reports(
                            credentials=self.user_sp_detail,
                            marketplace=self.marketplaces_obj
                        ).post_report(body={
                            "name": report_file_name,
                            "startDate": str(self.event_details.get("data_start_time")) if str(
                                self.event_details.get("data_start_time")) else str(
                                self.event_details.get("start_date")),
                            "endDate": str(self.event_details.get("data_end_time")) if str(
                                self.event_details.get("data_end_time")) else str(self.event_details.get("end_date")),
                            "configuration": {
                                "adProduct": self.event_details.get('campaign_type', ""),
                                "columns": data.get('columns', ""),
                                "reportTypeId": data.get('report_type_id', ""),
                                "format": data.get('format', ""),
                                "groupBy": data.get('group_by', []),
                                "filters": data.get('filters', []),
                                "timeUnit": data.get('time_unit', ""),
                            }
                        })
                        print(f"{self.log_prefix} | generate_report_id | End create Report ID")

                        resp_payload = resp.payload
                        report_id = resp_payload.get('reportId', '')
                    elif self.event_details.get('campaign_type', "") in ["SPONSORED_BRANDS"]:
                        print(f"{self.log_prefix} | generate_report_id | Start create Report ID")

                        body_v3 = {
                            "name": report_file_name,
                            "startDate": str(self.event_details.get("data_start_time")) if str(
                                self.event_details.get("data_start_time")) else str(
                                self.event_details.get("start_date")),
                            "endDate": str(self.event_details.get("data_end_time")) if str(
                                self.event_details.get("data_end_time")) else str(self.event_details.get("end_date")),
                            "configuration": {
                                "adProduct": self.event_details.get('campaign_type', ""),
                                "columns": data.get('columns', ""),
                                "reportTypeId": data.get('report_type_id', ""),
                                "format": data.get('format', ""),
                                "groupBy": data.get('group_by', []),
                                "filters": data.get('filters', []),
                                "timeUnit": data.get('time_unit', ""),
                            }
                        }
                        print(f"{self.log_prefix} | generate_report_id | End create Report ID")
                        if self.event_details.get('record_type') in ["sbTargeting", "sbKeywords"]:
                            report_id_v3 = self.genrate_v3_report_id(body_v3)
                            self.event_details['report_id_v3'] = report_id_v3 if report_id_v3 else None
                        time.sleep(5)
                        date_str = str(self.event_details.get("data_start_time")) if self.event_details.get(
                            "data_start_time") is not None else str(self.event_details.get("start_date"))
                        formatted_date = datetime.strptime(date_str, "%Y-%m-%d").strftime("%Y%m%d")
                        if self.event_details.get('record_type') in ['sbPurchasedProduct']:
                            report_id = self.genrate_v3_report_id(body_v3)
                        else:
                            body = {
                                "reportDate": formatted_date,
                                "metrics": data.get('columns_v2', "")[0],
                                "segment": "query" if self.event_details.get('record_type') == "sbSearchTerm" else None,
                                "creativeType": "all"
                            }
                            report_id = self.genrate_v2_report_id(body)

                        # resp_payload = resp.payload
                        # report_id = resp_payload.get('reportId', '')

                    elif self.event_details.get('campaign_type', "") == "All Campaign List":
                        print(f"{self.log_prefix} | generate_report_id | Start create Export Obj")
                        exports_obj = Exports(marketplace=self.marketplaces_obj, credentials=self.user_sp_detail)
                        print(f"{self.log_prefix} | generate_report_id | End create Export Obj")

                        print(f"{self.log_prefix} | generate_report_id | Start create Report ID")
                        resp = exports_obj.campaigns_export(body=data.get('filters', {}))
                        print(f"{self.log_prefix} | generate_report_id | End create Report ID")

                        resp_payload = resp.payload
                        report_id = resp_payload.get('exportId', '')
                except AdvertisingApiException as e:
                    if e.args and len(e.args) > 1 and isinstance(e.args[1], dict) and e.args[1].get('code') == '425':
                        detail_msg = e.args[1].get('detail', '')
                        print(f"{self.log_prefix} | Duplicate request error: {detail_msg}")

                        # Extract duplicate report ID from the message
                        duplicate_id = ""
                        if ":" in detail_msg:
                            duplicate_id = detail_msg.split(":")[-1].strip()

                        self.event_details['report_id'] = duplicate_id
                        self.event_details['status'] = "PENDING"
                        self.event_details['failure_reason'] = detail_msg
                        return self.event_details
                    else:
                        raise e

                print(f"generate_report_id | Report ID: {report_id}")

                print(f"{self.log_prefix} | generate_report_id | Start update event details")
                self.event_details['report_id'] = report_id if report_id else None
                self.event_details['status'] = resp_payload.get('status') if resp_payload else None
                self.event_details['failure_reason'] = resp_payload.get('failureReason') if resp_payload else None
                print(f"{self.log_prefix} | generate_report_id | End update event details")
                break

        return self.event_details

    def handle_amazon_errors(self, error):
        flag = False
        try:
            if EXCEPTION_CLASS_TUPLE[0] == type(error):
                if 'duplicate' in error.error.get("detail"):
                    report_id = error.error.get("detail", "").split(':')[-1].strip()
                    resp = Reports(
                        credentials=self.user_sp_detail,
                        marketplace=self.marketplaces_obj
                    ).delete_report(report_id)
                    self.db_obj.update_event_by_report_id(report_id, self.event_details, self.user_db_detail)
                    self.event_details = self.request_report()
                    print(f"""handle_amazon_errors | Report ID: {self.event_details['report_id']}""")
                    flag = True
            elif EXCEPTION_CLASS_TUPLE[7] == type(error):
                if 'Throttled' in error.error.get("detail"):
                    print(f"""handle_amazon_errors | Error: {error.error.get('detail')}""")
                    flag = True
        except Exception:
            traceback.print_exc()

        return self.event_details, flag

    def get_report_status(self):
        for data in REPORT_REQUEST_MAPPING:
            status = ""
            resp_payload = {}

            try:
                if self.event_details.get('campaign_type', "") == data.get('report_name') and self.event_details.get(
                        'record_type') == data.get('report_type'):
                    if self.event_details.get('campaign_type', "") in ["SPONSORED_PRODUCTS", "SPONSORED_DISPLAY",
                                                                       "SPONSORED_TELEVISION"]:
                        print(f"{self.log_prefix} | get_report_status | Start get Report payload")
                        report_id = self.event_details.get('report_id', "")
                        if not report_id:
                            raise Exception("Report ID missing from Event Details")

                        resp = Reports(
                            credentials=self.user_sp_detail,
                            marketplace=self.marketplaces_obj
                        ).get_report(report_id)

                        print(f"{self.log_prefix} | get_report_status | End get Report payload")

                        resp_payload = resp.payload
                        status = resp_payload.get('status', '')

                    elif self.event_details.get('campaign_type', "") in ["SPONSORED_BRANDS"]:
                        print(f"{self.log_prefix} | get_report_status | Start get Report payload")
                        report_id = self.event_details.get('report_id', "")
                        if not report_id:
                            raise Exception("Report ID missing from Event Details")
                        if self.event_details.get('record_type') in ['sbPurchasedProduct']:
                            status = self.get_report_status_v3()
                        else:
                            status = self.get_report_status_v2()
                        if self.event_details.get('record_type') in ["sbTargeting", "sbKeywords"]:
                            v3_status = self.get_report_status_v3()
                            self.event_details['report_status_v3'] = v3_status

                    elif self.event_details.get('campaign_type', "") == "All Campaign List":
                        print(f"{self.log_prefix} | get_report_status | Start create Export Obj")
                        exports_obj = Exports(marketplace=self.marketplaces_obj, credentials=self.user_sp_detail)
                        print(f"{self.log_prefix} | get_report_status | End create Export Obj")

                        export_id = self.event_details.get('report_id', "")
                        if not export_id:
                            raise Exception("Report ID missing from Event Details")

                        print(f"{self.log_prefix} | get_report_status | Start get Report payload")
                        resp = exports_obj.get_export(export_id, typeExport="campaigns")
                        print(f"{self.log_prefix} | get_report_status | End get Report payload")

                        resp_payload = resp.payload
                        status = resp_payload.get('status', '')

                    print(f"{self.log_prefix} | get_report_status | Status: {status}")

                    print(f"{self.log_prefix} | get_report_status | Start update event details")
                    self.event_details['report_status'] = status
                    self.event_details['failure_reason'] = (
                            resp_payload.get('failureReason') or
                            resp_payload.get("error", {}).get("message", "")
                    )
                    print(f"{self.log_prefix} | get_report_status | End update event details")
                    break

            except AdvertisingApiNotFoundException as e:
                print(f"{self.log_prefix} | get_report_status | 404 Not Found Error: {e}")
                self.event_details['report_status'] = 'PENDING'
                event_details, request_time = self.generate_report_id()
                self.event_details['failure_reason'] = 'Report Not Found 404'
                self.event_details['new_report_id'] = True
                self.event_details['request_time'] = request_time

                break

            except AdvertisingApiTooManyRequestsException as e:
                print(f"{self.log_prefix} | get_report_status | 429 Too Many Requests Error: {e}")
                time.sleep(10)  # simple retry strategy; you may implement exponential backoff here
                return self.get_report_status()  # retry recursively

            except AdvertisingApiException as e:
                if e.code == 425:
                    print(f"{self.log_prefix} | get_report_status | 425 Duplicate Request: {e}")
                    self.event_details['report_status'] = 'DUPLICATE_REQUEST'
                    self.event_details['failure_reason'] = 'Duplicate Request (425)'
                    # Optionally: wait and retry or skip
                    time.sleep(5)
                    break
                else:
                    print(f"{self.log_prefix} | get_report_status | General API Error: {e}")
                    self.event_details['report_status'] = 'FAILED'
                    self.event_details['failure_reason'] = str(e)
                    break

            except Exception as e:
                print(f"{self.log_prefix} | get_report_status | Unexpected Error: {e}")
                self.event_details['report_status'] = 'FAILED'
                self.event_details['failure_reason'] = str(e)
                break

        return self.event_details

    def generate_report_id(self):
        try:
            print(f"{self.log_prefix} | Generate Report Id | Start create marketplace object")
            self.marketplaces_obj = self.MARKETPLACE_ID_WISE_MAPPING.get(self.marketplace_id)
            print(f"{self.log_prefix} | Generate Report Id | End create marketplace object")

            print(f"Generate Report Id | Start requesting report | Details: {self.event_details}")
            self.event_details = self.request_report()
            print(f"{self.log_prefix} | Generate Report Id | End requesting report")

        except EXCEPTION_CLASS_TUPLE as error:
            print(f"Generate Report ID | Amazon Errors: {error}")
            self.event_details, is_duplicate = self.handle_amazon_errors(error)
            if not is_duplicate:
                traceback.print_exc()
                self.db_obj.insert_error_logs(
                    user_id=self.user_id,
                    event_name="Process Logs ADV - ADV Operations",
                    event_type="Process Logs ADV - ADV Operations",
                    error_code=500,
                    seller_name=self.seller_name,
                    email=self.email,
                    url="Lambda Function: process_logs_adv -> sp_operations.py -> generate_report_id",
                    error_message=f"Amazon side Error occurred while requesting report for user: {self.user_id} - {self.seller_name} - {self.event_id} | {str(error.__class__.__name__)} - {error.error.get('detail')}",
                    error_data=traceback.format_exc().replace("'", "").replace('"', "")
                )
                self.db_obj.update_event_status('FAILED', self.event_id,
                                                note=f"Process ADV Logs | {str(error.__class__.__name__)} - {error.error.get('detail')}")
                self.event_details = {}

        except Exception as error:
            print(f"Generate Report ID | Error: {error}")
            traceback.print_exc()
            self.db_obj.insert_error_logs(
                user_id=self.user_id,
                event_name="Process Logs ADV - ADV Operations",
                event_type="Process Logs ADV - ADV Operations",
                error_code=500,
                seller_name=self.seller_name,
                email=self.email,
                url="Lambda Function: process_logs_adv -> sp_operations.py -> generate_report_id",
                error_message=f"Error occurred while requesting report for user: {self.user_id} | {self.seller_name}",
                error_data=traceback.format_exc().replace("'", "").replace('"', "")
            )
            self.db_obj.update_event_status('FAILED', self.event_id,
                                            note=f"""Process ADV Logs | {traceback.format_exc().replace("'", "").replace('"', "")}""")
            self.event_details = {}

        return self.event_details, datetime.now().timestamp()

    def get_amazon_report_status(self):
        try:
            print(f"{self.log_prefix} | Get Amazon Report Status | Start create marketplace object")
            self.marketplaces_obj = self.MARKETPLACE_ID_WISE_MAPPING.get(self.marketplace_id)
            print(f"{self.log_prefix} | Get Amazon Report Status | End create marketplace object")

            print(f"Get Amazon Report Status | Start requesting report | Details: {self.event_details}")
            self.event_details = self.get_report_status()
            print(f"{self.log_prefix} | Get Amazon Report Status | End requesting report")

        except EXCEPTION_CLASS_TUPLE as error:
            print(f"Get Amazon Report Status | Amazon Errors: {error}")
            traceback.print_exc()
            self.db_obj.insert_error_logs(
                user_id=self.user_id,
                event_name="Process Logs ADV - ADV Operations",
                event_type="Process Logs ADV - ADV Operations",
                error_code=500,
                seller_name=self.seller_name,
                email=self.email,
                url="Lambda Function: process_logs_adv -> sp_operations.py -> get_amazon_report_status",
                error_message=f"Amazon side Error occurred while requesting report for user: {self.user_id} - {self.seller_name} - {self.event_id} | {str(error.__class__.__name__)} - {error.error.get('detail')}",
                error_data=traceback.format_exc().replace("'", "").replace('"', "")
            )
            self.db_obj.update_event_status('FAILED', self.event_id,
                                            note=f"Process ADV Logs | {str(error.__class__.__name__)} - {error.error.get('detail')}")
            self.event_details = {}

        except Exception as error:
            print(f"Get Amazon Report Status | Error: {error}")
            traceback.print_exc()
            self.db_obj.insert_error_logs(
                user_id=self.user_id,
                event_name="Process Logs ADV - ADV Operations",
                event_type="Process Logs ADV - ADV Operations",
                error_code=500,
                seller_name=self.seller_name,
                email=self.email,
                url="Lambda Function: process_logs_adv -> sp_operations.py -> get_amazon_report_status",
                error_message=f"Error occurred while requesting report for user: {self.user_id} | {self.seller_name}",
                error_data=traceback.format_exc().replace("'", "").replace('"', "")
            )
            self.db_obj.update_event_status('FAILED', self.event_id,
                                            note=f"""Process ADV Logs | {traceback.format_exc().replace("'", "").replace('"', "")}""")
            self.event_details = {}

        return self.event_details
