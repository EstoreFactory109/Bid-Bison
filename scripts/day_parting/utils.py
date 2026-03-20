import json
import pytz
import traceback
import copy as cp
from config import MIN_BID_BY_MARKETPLACE
from datetime import datetime, timedelta, timezone
from amazon_ad_operations import get_sp_keyword_list, get_sp_target_list
from db_operations import get_previous_bid, get_targeting_text, get_adgroup_dict

def find_campaign_name(campaigns, campaign_id):
    for campaign in campaigns:
        if campaign.get('campaign_id', '') == campaign_id:
            return campaign.get('campaign_name', '')
    return None


def check_time_period(date_data, c_tz, match_type="date", is_valid=False):
    flag = False

    try:
        if match_type == "date":
            flag = True if date_data.strftime("%Y-%m-%d") == datetime.now(c_tz).strftime("%Y-%m-%d") else False

        elif match_type == "time":
            # new_date_data = datetime.strptime(date_data, "%H:%M") + timedelta(hours=1)
            # date_data = datetime.strptime(date_data, "%H:%M")
            # print(new_date_data, date_data)
            today = datetime.now(c_tz)
            date_data = today.replace(hour=int(date_data.split(":")[0]), minute=int(date_data.split(":")[1]), second=0, microsecond=0)
            new_date_data = date_data + timedelta(hours=1)
            
            flag = True if date_data.replace(tzinfo=c_tz) <= datetime.now(c_tz) <= new_date_data.replace(tzinfo=c_tz) else False

        elif match_type == "datetime":
            new_date_data = datetime.strptime(date_data, "%Y-%m-%d %H:%M") + timedelta(hours=1)
            date_data = datetime.strptime(date_data, "%Y-%m-%d %H:%M")
            flag = True if date_data.replace(tzinfo=c_tz) <= datetime.now(c_tz) <= new_date_data.replace(tzinfo=c_tz) else False

        if is_valid :
            print(datetime.now(c_tz) , new_date_data.replace(tzinfo=c_tz))
            print(datetime.now(c_tz).hour > new_date_data.replace(tzinfo=c_tz).hour)
            if (datetime.now(c_tz).hour > new_date_data.replace(tzinfo=c_tz).hour) and (datetime.now(c_tz).day == new_date_data.replace(tzinfo=c_tz).day):
                flag = True
            else:
                flag = False

    except Exception as error:
        print("Error checking time period:")
        print(error)
        traceback.print_exc()

    return flag


def keyword_process(log_prefix, marketplace_name, campaign_data, cell_value, keyword_list, user_ad_details, user_db_details, day_parting_history_logs):

    keywords_datalist, reason = get_sp_keyword_list(keyword_list, marketplace_name, user_ad_details)


    if not keywords_datalist:
        day_parting_history_logs["remark"] = "Could not process. Keywords not found."
        day_parting_history_logs['campaign_id'] = campaign_data.get("campaign_id")
        day_parting_history_logs['campaign_name'] = campaign_data.get("campaign_name")
        campaign_data['failed_criteria'] = reason
        campaign_data["status"] = False
        return campaign_data, day_parting_history_logs

    adgroup_dict = get_adgroup_dict(
        log_prefix,
        [x.get("adGroupId") for x in keywords_datalist if x.get("adGroupId")],
        user_db_details
    )

    temp_day_parting_history_logs = []
    for idx, kwd in enumerate(keywords_datalist):
        day_parting_history_logs['campaign_id'] = campaign_data.get("campaign_id")
        day_parting_history_logs['campaign_name'] = campaign_data.get("campaign_name")
        day_parting_history_logs['ad_group_id'] = kwd.get('adGroupId')
        day_parting_history_logs['ad_group_name'] = adgroup_dict.get(kwd.get('adGroupId', ""), None)
        day_parting_history_logs['keyword_id'] = kwd.get('keywordId')
        day_parting_history_logs['keyword_text'] = kwd.get('keywordText')
        day_parting_history_logs['match_type'] = kwd.get('matchType')
        day_parting_history_logs['old_bid'] = kwd.get('bid')

        if kwd.get('bid') == MIN_BID_BY_MARKETPLACE.get(marketplace_name):
            keywords_datalist[idx]['bid'] = get_previous_bid(
                log_prefix,
                kwd.get('keywordId'),
                MIN_BID_BY_MARKETPLACE.get(marketplace_name),
                user_db_details
                )
            if keywords_datalist[idx]['bid'] == 0:
                raise Exception('Old Bid not found')

        if keywords_datalist[idx]['state'] == "PAUSED":
            keywords_datalist[idx]['bid'] = keywords_datalist[idx]['bid']
        else:
            keywords_datalist[idx]['bid'] = MIN_BID_BY_MARKETPLACE.get(marketplace_name) if cell_value == 0 else keywords_datalist[idx]['bid'] * cell_value
        
        day_parting_history_logs['new_bid'] = keywords_datalist[idx]['bid']
        day_parting_history_logs['display_change_text'] = day_parting_history_logs['remark'] = reason

        temp_day_parting_history_logs.append(cp.deepcopy(day_parting_history_logs))

    day_parting_history_logs = temp_day_parting_history_logs if temp_day_parting_history_logs else day_parting_history_logs

    campaign_data['updated_data'] = [x for x in keywords_datalist if x.get('state') != 'PAUSED']
    campaign_data["status"] = True

    return campaign_data, day_parting_history_logs


def target_process(log_prefix, marketplace_name, campaign_data, cell_value, keyword_list, user_ad_details, user_db_details, day_parting_history_logs):
    
    targets_datalist, reason = get_sp_target_list(keyword_list, marketplace_name, user_ad_details)

    if not targets_datalist:
        day_parting_history_logs['remark'] = "Could not process. Targets not found."
        day_parting_history_logs['campaign_id'] = campaign_data.get("campaign_id")
        day_parting_history_logs['campaign_name'] = campaign_data.get("campaign_name")
        campaign_data['failed_criteria'] = reason
        campaign_data["is_criteria_satisfied"] = False
        return campaign_data, day_parting_history_logs
    
    targeting_text_dict = get_targeting_text(
        log_prefix,
        [x.get("targetId") for x in targets_datalist],
        user_db_details
    )

    temp_day_parting_history_logs = []
    for idx, kwd in enumerate(targets_datalist):
        day_parting_history_logs['campaign_id'] = campaign_data.get("campaign_id")
        day_parting_history_logs['campaign_name'] = campaign_data.get("campaign_name")
        day_parting_history_logs['ad_group_id'] = kwd.get('adGroupId')
        day_parting_history_logs['target_id'] = kwd.get('targetId')
        day_parting_history_logs['target_text'] = targeting_text_dict.get(kwd.get('targetId'))

        day_parting_history_logs['old_bid'] = kwd.get('bid')

        if kwd.get('bid') == MIN_BID_BY_MARKETPLACE.get(marketplace_name):
            targets_datalist[idx]['bid'] = get_previous_bid(
                log_prefix,
                kwd.get('targetId'),
                MIN_BID_BY_MARKETPLACE.get(marketplace_name),
                user_db_details,
                is_targeting=True
                )
            if targets_datalist[idx]['bid'] == 0:
                raise Exception('Old Bid not found')
        
        targets_datalist[idx]['bid'] = MIN_BID_BY_MARKETPLACE.get(marketplace_name) if float(cell_value) == 0.0 else targets_datalist[idx]['bid'] * float(cell_value)

        day_parting_history_logs['new_bid'] = targets_datalist[idx]['bid']
        day_parting_history_logs['display_change_text'] = day_parting_history_logs['remark'] = reason

        temp_day_parting_history_logs.append(cp.deepcopy(day_parting_history_logs))

    day_parting_history_logs = temp_day_parting_history_logs if temp_day_parting_history_logs else day_parting_history_logs

    campaign_data['updated_data'] = targets_datalist

    campaign_data['status'] = True if targets_datalist else False

    return campaign_data, day_parting_history_logs


def calculate_new_value(log_prefix, marketplace_name, rule_line, campaign_data, cell_value, keyword_list, targeting_list, user_ad_details, user_db_details, day_parting_history_logs):
    
    try:
        if rule_line == "keywords":
            campaign_data, day_parting_history_logs =\
                keyword_process(
                    log_prefix, marketplace_name, campaign_data, cell_value, keyword_list, user_ad_details, user_db_details, day_parting_history_logs
                )
        
        elif rule_line == "targets":
            campaign_data, day_parting_history_logs =\
                target_process(
                    log_prefix, marketplace_name, campaign_data, cell_value, targeting_list, user_ad_details, user_db_details, day_parting_history_logs
                )

    except Exception as error:
        print(f"calculate new value |{log_prefix}| Error: {error}")
        traceback.print_exc()
        campaign_data['status'] = False

    return campaign_data, day_parting_history_logs 