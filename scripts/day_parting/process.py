import traceback
import copy as cp
from utils import calculate_new_value
from config import RULE_TYPE_AMAZON_MAPPING
from db_operations import insert_dph_logs
from amazon_ad_operations import get_sp_keyword_list, get_sp_target_list


def dp_execution_process(log_prefix, c_tz, marketplace_name, dp_details, event_details, day_parting_history_logs, user_db_details, user_ad_details):

    flag = []

    campaign_id = dp_details.get("campaign_id", "")
    print(f"DP Execution Process |{log_prefix}| Campaign Id: {campaign_id}")

    campaign_name = dp_details.get("campaign_name", "")
    print(
        f"DP Execution Process |{log_prefix}| Campaign Name: {campaign_name}")

    day_name = event_details.get("day_name", "")
    print(f"DP Execution Process |{log_prefix}| Day Name: {day_name}")

    cell_value = event_details.get("cell_value", 1)
    print(f"DP Execution Process |{log_prefix}| Cell Value: {cell_value}")

    time_value = event_details.get("timing", "")
    print(f"DP Execution Process |{log_prefix}| Time Value: {time_value}")

    ad_group_list = dp_details.get("ad_group_id", [])
    print(f"DP Execution Process |{log_prefix}| AdGroup List: {ad_group_list}")

    keyword_list = dp_details.get("keyword", [])
    print(f"DP Execution Process |{log_prefix}| Keyword: {keyword_list}")

    targeting_list = keyword_list

    if not keyword_list:
        keyword_list = get_sp_keyword_list(
            keyword_list,
            marketplace_name,
            user_ad_details,
            campaigns=[campaign_id],
            ad_groups=ad_group_list
        )
        keyword_list = [x.get("keywordId") for x in keyword_list[0] if x]
    else:
        keyword_type_list = dp_details.get("keyword_type", [])

        filtered_data = []
        listid = []    
        for item1 in keyword_type_list:
            for item2 in keyword_list:
                if item2.get('campaign_id') == item1.get('campaign_id') and item2.get('ad_group_id') == item1.get('ad_group_id'):
                    if item2.get('id') not in listid:
                        listid.append(item2.get('id'))
                        filtered_data.append(item2)

        keyword_list = filtered_data if filtered_data else keyword_list

        keyword_list = [a.get('keyword_id') or a.get('keywordId') for a in keyword_list]

    keyword_list = [x for x in keyword_list if x]
    print(f"keyword_list: {keyword_list}")
    if not targeting_list:
        targeting_list = get_sp_target_list(
                targeting_list,
                marketplace_name,
                user_ad_details,
                campaigns=[campaign_id],
                ad_groups=ad_group_list
            )
        targeting_list = [x.get("targetId") for x in targeting_list[0] if x]
    else:
        targeting_list = [a.get('target_id') or a.get('targetId') or a.get("keyword_id") for a in targeting_list]
    
    targeting_list = [x for x in keyword_list if x] if keyword_list else targeting_list
    print(f"targeting_list: {targeting_list}")

    for rule_line in RULE_TYPE_AMAZON_MAPPING:

        try:

            temp_day_parting_history_logs = cp.deepcopy(
                day_parting_history_logs)

            print(f"DP Execution Process |{log_prefix}| {rule_line} | Start new bid calculate")
            new_data = {
                "campaign_id": campaign_id,
                "campaign_name": campaign_name
            }
            new_data, day_parting_history_logs =\
                calculate_new_value(
                    log_prefix, marketplace_name, rule_line, new_data, cell_value,
                    keyword_list, targeting_list, user_ad_details, user_db_details,
                    day_parting_history_logs
                )
            print(f"DP Execution Process |{log_prefix}| {rule_line} | End new bid calculate")

            if new_data.get('status', False):

                print(f"DP Execution Process |{log_prefix}| {campaign_id} | {rule_line} | Start update {rule_line} on Amazon")
                new_data, day_parting_history_logs =\
                    RULE_TYPE_AMAZON_MAPPING.get(rule_line)(
                        log_prefix, marketplace_name, new_data, user_ad_details, day_parting_history_logs
                    )
                print(f"DP Execution Process |{log_prefix}| {campaign_id} | {rule_line} | End update {rule_line} on Amazon")

            # if new_data.get('status', False):

            print(f"DP Execution Process |{log_prefix}| {campaign_id} | {rule_line} | Start insert day parting history log")
            insert_dph_logs(log_prefix, day_parting_history_logs, user_db_details)
            print(f"DP Execution Process |{log_prefix}| {campaign_id} | {rule_line} | End insert day parting history log")

            # else:

            #     flag.append(False)

            day_parting_history_logs =\
                cp.deepcopy(temp_day_parting_history_logs)

            flag.append(True)

        except Exception as error:

            flag.append(False)
            print(f"DP Execution Process |{log_prefix}| Error: {error}")
            traceback.print_exc()

    flag = True if True in list(set(flag)) else False

    return flag
