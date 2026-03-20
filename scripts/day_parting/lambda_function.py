import json
import pytz
import traceback
from datetime import datetime
from utils import check_time_period
from process import dp_execution_process
from config import MARKETPLACE_ID_TO_TIMEZONE
from db_operations import get_db_details, get_event_details, get_dpc_details,\
    get_cred_details, update_system_event_process

def lambda_handler(event, context):
    print("Lambda execution start")
    c_tz = pytz.timezone(MARKETPLACE_ID_TO_TIMEZONE.get(event.get("marketplace_id", "ATVPDKIKX0DER"), "America/Los_Angeles"))
    t1 = datetime.now(c_tz)
    event_id = ""
    user_id = ""
    log_prefix = f" {user_id} | {event_id} "
    try:

        print("Lambda handler | Time zone: America/Los_Angeles")

        print("Lambda handler | Start extract event details")
        event_id = event.get("system_event_id", "")
        user_id = event.get("user_id", "")
        log_prefix = f" {user_id} | {event_id} "
        print("Lambda handler | End extract event details")

        print(f"Lambda handler |{log_prefix}| Start getting db details")
        user_db_details = get_db_details(user_id)
        print(f"Lambda handler |{log_prefix}| End getting db details")

        print(f"Lambda handler |{log_prefix}| Start getting event details based on event id")
        event.update(get_event_details(event_id, user_db_details))
        print(f"Lambda handler |{log_prefix}| End getting event details based on event id")

        print(f"Lambda handler |{log_prefix}| Start getting Amazon Creds")
        user_ad_details = get_cred_details(user_db_details)
        print(f"Lambda handler |{log_prefix}| End getting Amazon Creds")

        print(f"Lambda handler |{log_prefix}| Start extract db event details")
        event_id = event.get("id", "")
        event_date = event.get("event_date", "")
        event_name = event.get("event_name", "")
        event_details = json.loads(event.get("event_details", '{}')) if isinstance(event.get("event_details", '{}'), str) else event.get("event_details", {})
        marketplace_name = event.get("marketplace_id", "")
        print(f"Lambda handler |{log_prefix}| End extract db event details")

        day_parting_history_logs = {
            "system_event_process_id": event_id,
            "date": event_date,
            "day_parting_id": None,
            "time": None,
            "advertising_type": "",
            "campaign_id": "",
            "campaign_name": "",
            "ad_group_id": "",
            "ad_group_name": "",
            "target_id": "",
            "target_text": "",
            "targeting_expression_type": "",
            "targeting_expression_value": "",
            "keyword_id": "",
            "keyword_text": "",
            "match_type": "",
            "old_bid": "",
            "new_bid": "",
            "remark": "",
            "marketplace_id": "",
            "marketplace_name": "",
            "profile_id": "",
            "created_at": datetime.now(c_tz).timestamp(),
            "updated_at": datetime.now(c_tz).timestamp()
        }

        print(f"Lambda handler |{log_prefix}| Start getting rule details")
        dp_details = get_dpc_details(
            event_details,
            user_db_details
            )
        if not dp_details:
            print(f"Lambda handler |{log_prefix}| Rule details not found")
            print(f"Lambda handler |{log_prefix}| End getting rule details")
            update_system_event_process(c_tz, log_prefix, "FAILED", event_id, user_db_details, note="Rule details not found")
            print(f"Lambda execution time: {datetime.now(c_tz) - t1}")
            print("Lambda execution end")
            exit()
        print(f"Lambda handler |{log_prefix}| End getting rule details")

        print(f"Lambda handler |{log_prefix}| Start validating event date")
        if not check_time_period(event_date, c_tz):
            print(f"Lambda handler |{log_prefix}| Event date is not valid | Event date should be must be today's date")
            print(f"Lambda handler |{log_prefix}| End validating event date")
            update_system_event_process(c_tz, log_prefix, "FAILED", event_id, user_db_details, note="Event date should be must be today's date")
            print(f"Lambda execution time: {datetime.now(c_tz) - t1}")
            print("Lambda execution end")
            exit()
        print(f"Lambda handler |{log_prefix}| End validating event date")

        print(f"Lambda handler |{log_prefix}| Start validating execution time period")
        if check_time_period(event_details.get("timing"), c_tz, match_type="time", is_valid=True):
            print(f"Lambda handler |{log_prefix}| Schedule time is due | System Time: {datetime.now(c_tz)}")
            print(f"Lambda handler |{log_prefix}| End validating execution time period")
            update_system_event_process(c_tz, log_prefix, "FAILED", event_id, user_db_details, note=f"Schedule time is due. | System Time: {datetime.now(c_tz)}")
            print(f"Lambda execution time: {datetime.now(c_tz) - t1}")
            print("Lambda execution end")
            exit()
        print(f"Lambda handler |{log_prefix}| End validating event date")

        print(f"Lambda handler |{log_prefix}| Start transform rule details")
        dp_details['ad_group_id'] =\
            json.loads(dp_details.get("ad_group_id", '[]')) if isinstance(dp_details.get("ad_group_id",'[]'), str) else dp_details.get("ad_group_id", [])
        dp_details['keyword_type'] =\
            json.loads(dp_details.get("keyword_type", '[]')) if isinstance(dp_details.get("keyword_type",'[]'), str) else dp_details.get("keyword_type", [])
        dp_details['keyword'] =\
            json.loads(dp_details.get("keyword", '[]')) if isinstance(dp_details.get("keyword",'[]'), str) else dp_details.get("keyword", [])
        print(f"Lambda handler |{log_prefix}| End transform rule details")

        print(f"Lambda handler |{log_prefix}| Start fill day parting history logs record details from rule details")
        day_parting_history_logs['day_parting_id'] =\
                dp_details.get("day_parting_id")
        day_parting_history_logs['time'] =\
                event_details.get("timing")
        day_parting_history_logs['marketplace_id'] =\
                dp_details.get("marketplace_id")
        day_parting_history_logs['marketplace_name'] =\
                dp_details.get("marketplace_name")
        print(f"Lambda handler |{log_prefix}| End fill day parting history logs details from rule details")

        print(f"Lambda handler |{log_prefix}| Start day parting execution")
        flag = dp_execution_process(log_prefix, c_tz, marketplace_name, dp_details, event_details, day_parting_history_logs, user_db_details, user_ad_details)
        print(f"Lambda handler |{log_prefix}| End day parting execution")

        update_system_event_process(c_tz, 
            log_prefix,
            "DONE" if flag else "FAILED",
            event_id,
            user_db_details
        )

    except Exception as error:
        print(f"Lambda handler |{log_prefix}| Error: {error}")
        traceback.print_exc()
        update_system_event_process(c_tz, 
            log_prefix,
            "FAILED",
            event_id,
            user_db_details
        )
        
    print(f"Lambda execution time: {datetime.now(c_tz) - t1}")
    print("Lambda execution end")
