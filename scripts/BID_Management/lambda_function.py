import json
import pytz
import traceback
from datetime import datetime
from utils import check_time_period, transform_rule_detail
from process import rule_execution_process
from config import MARKETPLACE_ID_TO_TIMEZONE
from db_operations import get_rule_details, update_system_event_process,\
    get_db_details, get_event_details, get_cred_details

# Default timezone (UTC) used as fallback before marketplace-specific tz is resolved at line 45.
# Actual timezone is always overridden to the correct marketplace timezone inside lambda_handler.
c_tz = pytz.utc


def lambda_handler(event, context):
    print("Lambda execution start")
    event_id = ""

    
    try:

        print("Lambda handler | Time zone: resolved per marketplace_id")

        print("Lambda handler | Start extract event details")
        event_id = event.get("system_event_id", "")
        user_id = event.get("user_id", "")
        print("Lambda handler | End extract event details")

        print(f"Lambda handler | Start getting db details")
        user_db_details = get_db_details(user_id)
        print(f"Lambda handler | End getting db details")

        print(f"Lambda handler | Start getting event details based on event id")
        event.update(get_event_details(event_id, user_db_details))
        print(f"Lambda handler | End getting event details based on event id")

        event_date = event.get("event_date", "")
        event_name = event.get("event_name", "")
        event_details = json.loads(event.get("event_details", '{}'))
        marketplace_name = event.get("marketplace_id", "")

        print(f"Lambda handler | Start getting Amazon Creds")
        user_ad_details = get_cred_details(marketplace_name, user_db_details)
        print(f"Lambda handler | End getting Amazon Creds")

        c_tz = pytz.timezone(MARKETPLACE_ID_TO_TIMEZONE.get(event.get("marketplace_id", "ATVPDKIKX0DER"), "America/Los_Angeles"))
        t1 = datetime.now(c_tz)
    
        execution_rule_details = {
            "date": event_date,
            "rule_name": "",
            "rule_id": "",
            "master_rule_id": "",
            "campaign_id": "",
            "campaign_name": "",
            "ad_group_id": "",
            "ad_group_name": "",
            "target_id": "",
            "keyword_id": "",
            "keyword_text": "",
            "message": "",
            "targeting_expression_type": "",
            "display_change_text": "",
            "advertising_type": "",
            "target_text": "",
            "old_budget": "",
            "old_bid": "",
            "rule_type": "",
            "new_bid": "",
            "new_budget": "",
            "status": 1,
            "match_type": "",
            "targeting_expression_value": "",
            "remark": "",
            "marketplace_id": "",
            "marketplace_name": "",
            "profile_id": "",
            "created_at": datetime.now(c_tz).timestamp(),
            "updated_at": datetime.now(c_tz).timestamp()
        }

        applied_rule_details = {
            "date": event_date,
            "rule_type": "",
            "rule_id": "",
            "master_rule_id": "",
            "advertising_type": "",
            "campaign_id": "",
            "campaign_name": "",
            "ad_group_id": "",
            "ad_group_name": "",
            "target_id": "",
            "targeting_expression_type": "",
            "targeting_expression_value": "",
            "keyword_id": "",
            "keyword_text": "",
            "match_type": "",
            "old_bid": "",
            "old_budget": "",
            "new_bid": "",
            "new_budget": "",
            "display_change_text": "",
            "remark": "",
            "marketplace_id": "",
            "marketplace_name": "",
            "profile_id": "",
            "created_at": datetime.now(c_tz).timestamp(),
            "updated_at": datetime.now(c_tz).timestamp(),
            "change_type": ""
        }

        print("Lambda handler | Start validating event date")
        # if not check_time_period(c_tz, event_date):
        #     print(
        #         "Lambda handler | Event date is not valid | Event date should be must be today's date")
        #     update_system_event_process(c_tz,
        #         "FAILED", event_id, user_db_details, note="Event date should be must be today's date")
        #     print("Lambda handler | End validating event date")
        #     exit()
        # print("Lambda handler | End validating event date")

        # print("Lambda handler | Start validating event date")
        # if not check_time_period(event_date + " 05:00", match_type="datetime", is_valid=True):
        #     print("Lambda handler | Schedule time is due")
        #     print("Lambda handler | End validating event date")
        #     update_system_event_process("FAILED", event_id, user_db_details, note="Schedule time is due")
        #     exit()
        # print("Lambda handler | End validating event date")

        # print("Lambda handler | Start validating event date")
        # if not check_time_period(event_details.get("scheduled_time"), match_type="time"):
        #     print("Lambda handler | Event date is not valid | Event date should be must be today's date")
        #     print("Lambda handler | End validating event date")
        #     update_system_event_process(c_tz, "FAILED", event_id, user_db_details, note="Event date should be must be today's date")
        #     exit()
        # print("Lambda handler | End validating event date")

        print("Lambda handler | Start getting rule details")
        rule_details = get_rule_details(
            event_details.get("rule_id", ""), user_db_details)
        if not rule_details:
            print("Lambda handler | Rule details not found")
            print("Lambda handler | End getting rule details")
            update_system_event_process(
                c_tz, "FAILED", event_id, user_db_details, note="Rule details not found")
            exit()
        print("Lambda handler | End getting rule details")

        print("Lambda handler | Start transform rule detail dict")
        rule_details = transform_rule_detail(rule_details)
        print("Lambda handler | End transform rule dict")

        print("Lambda handler | Start fill execution rule record and applied rule record details from rule details")
        execution_rule_details['rule_id'] = rule_details.get("id")
        execution_rule_details['rule_type'] = rule_details.get("rule_type")
        execution_rule_details['master_rule_id'] = rule_details.get(
            "master_rule_id")
        execution_rule_details['rule_name'] = rule_details.get("rule_name")

        marketplace_name = rule_details.get("marketplace_name")
        marketplace_id = rule_details.get("marketplace_id")
        execution_rule_details['marketplace_id'] =\
            applied_rule_details['marketplace_id'] =\
            marketplace_id
        execution_rule_details['marketplace_name'] =\
            applied_rule_details['marketplace_name'] =\
            marketplace_name

        applied_rule_details['rule_type'] = rule_details.get("rule_type")
        applied_rule_details['rule_id'] = rule_details.get("id")
        applied_rule_details['master_rule_id'] = rule_details.get(
            "master_rule_id")
        print("Lambda handler | End fill execution rule record and applied rule record details from rule details")

        print("Lambda handler | Start rule execution")
        rule_execution_process(c_tz, rule_details, marketplace_id, marketplace_name,
                               execution_rule_details, applied_rule_details, user_db_details, user_ad_details)
        print("Lambda handler | End rule execution")

        update_system_event_process(c_tz, "DONE", event_id, user_db_details)

    except Exception as error:
        print(f"Lambda handler | Error: {error}")
        traceback.print_exc()

    print(f"Lambda execution time: {datetime.now(c_tz) - t1}")
    print("Lambda execution end")

