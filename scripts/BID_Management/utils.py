import json
import pytz
import traceback
import copy as cp
from datetime import datetime, timedelta, timezone
from amazon_ad_operations import get_az_keyword_list, get_az_target_list, \
    get_az_campaign_list, get_az_ad_group_list


def is_valid_value(new_val):
    if new_val is None:
        return False
    if new_val >= 0:
        return True
    else:
        return False


def find_campaign_name(campaigns, campaign_id):
    for campaign in campaigns:
        if campaign.get('campaign_id', '') == campaign_id:
            return campaign.get('campaign_name', '')
    return None


def format_campaign_list(campaign_list_az, campaign_list_db):
    temp_campaign_list_az = {
        str(x.get("campaignId")): x for x in campaign_list_az
    }
    new_campaign_list = []
    for campaign in campaign_list_db:
        try:
            c_data = temp_campaign_list_az.get(str(campaign.get('campaign_id')), {})
            new_campaign_list.append(
                cp.deepcopy({
                    "campaign_id": c_data.get('campaignId'),
                    "budget": c_data.get('budget', {}).get("budget") if isinstance(c_data.get('budget'),
                                                                                   dict) else c_data.get('budget'),
                    "budget_type": c_data.get('budget', {}).get("budgetType") if isinstance(c_data.get('budget'),
                                                                                            dict) else c_data.get(
                        'budget_type'),
                    "state": c_data.get('state'),
                    "start_date": str(c_data.get('startDate')).replace('-', ''),
                    "campaign_targeting_type": c_data.get('smartDefault', [""])[0] if isinstance(
                        c_data.get('smartDefault'), list) else c_data.get('smartDefault') if not isinstance(
                        c_data.get("targetingType"), str) else c_data.get("targetingType"),
                    "campaign_type": campaign.get('campaign_type')
                })
            )
        except Exception as error:
            print(f"format campaign list | Error: {error}")
            traceback.print_exc()
    return new_campaign_list


def check_time_period(c_tz, date_data, match_type="date", is_valid=False):
    flag = False

    try:
        if match_type == "date":
            print(date_data, datetime.now(c_tz).strftime("%Y-%m-%d"))
            print(True if date_data == datetime.now(c_tz).strftime("%Y-%m-%d") else False)
            flag = True if date_data == datetime.now(c_tz).strftime("%Y-%m-%d") else False

        elif match_type == "time":
            today = datetime.now(c_tz)
            print(today)
            date_data = today.replace(hour=int(date_data.split(":")[0]), minute=int(date_data.split(":")[1]), second=0,
                                      microsecond=0)
            print(date_data)
            new_date_data = date_data + timedelta(hours=1)
            print(new_date_data)

        elif match_type == "datetime":
            new_date_data = datetime.strptime(date_data, "%Y-%m-%d %H:%M") + timedelta(hours=1)
            date_data = datetime.strptime(date_data, "%Y-%m-%d %H:%M")
            flag = True if date_data.replace(tzinfo=timezone.utc) <= datetime.now(c_tz) <= new_date_data.replace(
                tzinfo=timezone.utc) else False

        if is_valid:
            if (datetime.now(c_tz).hour > new_date_data.replace(tzinfo=timezone.utc).hour) and (
                    datetime.now(c_tz).day == new_date_data.replace(tzinfo=timezone.utc).day):
                flag = True
            else:
                flag = False

    except Exception as error:
        print("Error checking time period:")
        print(error)
        traceback.print_exc()

    return flag


def get_time_period(c_tz, data):
    start_date = ""
    end_date = datetime.now(c_tz)

    if data.get("type") == "lookback_period":
        end_date = end_date - timedelta(days=data.get("delay_days"))
        start_date = end_date - timedelta(days=data.get("days"))

    elif data.get("type") == "date_range":
        if len(str(data.get("end_date"))) == 10:
            end_date = datetime.strptime(data.get("end_date"), "%Y-%m-%d").date()
        else:
            end_date = datetime.strptime(data.get("end_date"), "%Y-%m-%dT%H:%M:%S.%fZ").date()
        if len(str(data.get("start_date"))) == 10:
            start_date = datetime.strptime(data.get("start_date"), "%Y-%m-%d").date()
        else:
            start_date = datetime.strptime(data.get("start_date"), "%Y-%m-%dT%H:%M:%S.%fZ").date()

    elif data.get("type") == "week_to_date":
        start_date = end_date - timedelta(days=end_date.weekday())
        # start_date = (end_date - start_date).days + 1

    elif data.get("type") == "month_to_date":
        start_date = end_date.replace(day=1)
        # start_date = (end_date - start_date).days

    return start_date, end_date


def transform_rule_detail(rule_details):
    # try:
    #     rule_details['campaign_list'] = json.loads(
    #         rule_details.get("campaign_list", "[]")
    #     ) if isinstance(rule_details.get("campaign_list", "[]"), str) else rule_details.get("campaign_list", [])
    #     print("transform_rule_detail | campaign_list converted to list")
    #
    #     rule_details['filtered_by'] = json.loads(
    #         rule_details.get("filtered_by", "{}")
    #     ) if isinstance(rule_details.get("filtered_by", "{}"), str) else rule_details.get("filtered_by", [])
    #     print("transform_rule_detail | filtered_by converted to dict")
    #
    #     rule_details['asin_included'] = json.loads(
    #         rule_details.get("asin_included", "[]")
    #     ) if isinstance(rule_details.get("asin_included", "[]"), str) else rule_details.get("asin_included", [])
    #     print("transform_rule_detail | asin_included converted to list")
    #
    #     rule_details['criteria'] = json.loads(
    #         rule_details.get("criteria", "{}")
    #     ) if isinstance(rule_details.get("criteria", "{}"), str) else rule_details.get("criteria", {})
    #     print("transform_rule_detail | criteria converted to dict")
    #
    #     rule_details['time_periods'] = json.loads(
    #         rule_details.get("time_periods", "{}")
    #     ) if isinstance(rule_details.get("time_periods", "{}"), str) else rule_details.get("time_periods", {})
    #     print("transform_rule_detail | time_periods converted to dict")
    #
    #     rule_details['exclude_campaigns'] = json.loads(
    #         rule_details.get("exclude_campaigns", "[{}]")
    #     ) if isinstance(rule_details.get("exclude_campaigns", "[{}]"), str) else rule_details.get("exclude_campaigns",
    #                                                                                               [{}])
    #     print("transform_rule_detail | exclude_campaigns converted to list of dict")
    #
    # except Exception as error:
    #     print(f"transform_rule_detail | Error: {error}")
    #     traceback.print_exc()
    #
    # return rule_details

    # def apply_filters(rule_type, data_list, filtered_by, marketplace_id, user_ad_details):

    # for idx, data in enumerate(data_list):

    #     if not data.get("is_filtered"):
    #         continue

    #     if data.get("state") and "ENABLED" != data.get("state"):
    #         data_list[idx].update({
    #             "is_filtered": False
    #         })
    #         continue
    #     elif data.get("campaign_targeting_type") and filtered_by.get("campaign_targeting_type") and filtered_by.get("campaign_targeting_type") != data.get("campaign_targeting_type"):
    #         data_list[idx].update({
    #             "is_filtered": False
    #         })
    #         continue
    #     elif data.get("budget") and filtered_by.get("campaign_budget") and filtered_by.get("campaign_budget") != data.get("budget"):
    #         data_list[idx].update({
    #             "is_filtered": False
    #         })
    #         continue
    #     elif data.get("campaign_type") and filtered_by.get("ad_type") and filtered_by.get("ad_type") != data.get("campaign_type"):
    #         data_list[idx].update({
    #             "is_filtered": False
    #         })
    #         continue
    #     elif data.get("start_date") and filtered_by.get("campaign_start_date") and filtered_by.get("campaign_start_date") != str(data.get("start_date")).replace("-", ""):
    #         data_list[idx].update({
    #             "is_filtered": False
    #         })
    #         continue

    #     if data_list[idx]["is_filtered"]:

    #         if rule_type == "keywords":

    #             if not data_list[idx].get("keywords", []):
    #                 data_list[idx].update({
    #                     "is_filtered": False
    #                 })
    #                 continue

    #             for idx_key, key_dict in enumerate(data_list[idx].get("keywords", [])):

    #                 if key_dict.get("state") and filtered_by.get("keyword_state") and filtered_by.get("keyword_state") != key_dict.get("state"):
    #                     data_list[idx]["keywords"][idx_key].update({
    #                         "is_filtered": False
    #                     })
    #                     continue
    #                 elif key_dict.get("matchType") and filtered_by.get("keyword_match_type") and filtered_by.get("keyword_match_type") != key_dict.get("matchType"):
    #                     data_list[idx]["keywords"][idx_key].update({
    #                         "is_filtered": False
    #                     })
    #                     continue
    #                 else:
    #                     data_list[idx]["keywords"][idx_key].update({
    #                         "is_filtered": True
    #                     })

    #         elif rule_type == "ad_groups":

    #             if not data_list[idx].get("ad_groups", []):
    #                 data_list[idx].update({
    #                     "is_filtered": False
    #                 })
    #                 continue

    #             for idx_ag, ag_dict in enumerate(data_list[idx].get("ad_groups", [])):

    #                 if ag_dict.get("state") and filtered_by.get("ad_group_state") and filtered_by.get("ad_group_state") != ag_dict.get("state"):
    #                     data_list[idx]["ad_groups"][idx_ag].update({
    #                         "is_filtered": False
    #                     })
    #                     continue
    #                 else:
    #                     data_list[idx]["ad_groups"][idx_ag].update({
    #                         "is_filtered": True
    #                     })
    #                     continue

    #         elif rule_type == "targets":

    #             if not data_list[idx].get("targets", []):
    #                 data_list[idx].update({
    #                     "is_filtered": False
    #                 })
    #                 continue

    #             for idx_tg, tg_dict in enumerate(data_list[idx].get("targets", [])):

    #                 if tg_dict.get("state") and filtered_by.get("target_states") and filtered_by.get("target_states") != tg_dict.get("state"):
    #                     data_list[idx]["targets"][idx_tg].update({
    #                         "is_filtered": False
    #                     })
    #                     continue
    #                 else:
    #                     data_list[idx]["targets"][idx_tg].update({
    #                         "is_filtered": True
    #                     })
    #                     continue

    # return data_list
    try:
        if not rule_details.get("campaign_list", "[]"):
            rule_details['campaign_list'] = []

        rule_details['campaign_list'] = json.loads(
            rule_details.get("campaign_list", "[]")
        ) if isinstance(rule_details.get("campaign_list", "[]"), str) else rule_details.get("campaign_list", [])
        print("transform_rule_detail | campaign_list converted to list")

        rule_details['filtered_by'] = json.loads(
            rule_details.get("filtered_by", "{}")
        ) if isinstance(rule_details.get("filtered_by", "{}"), str) else rule_details.get("filtered_by", [])
        print("transform_rule_detail | filtered_by converted to dict")

        rule_details['asin_included'] = json.loads(
            rule_details.get("asin_included", "[]")
        ) if isinstance(rule_details.get("asin_included", "[]"), str) else rule_details.get("asin_included", [])
        print("transform_rule_detail | asin_included converted to list")

        rule_details['criteria'] = json.loads(
            rule_details.get("criteria", "{}")
        ) if isinstance(rule_details.get("criteria", "{}"), str) else rule_details.get("criteria", {})
        print("transform_rule_detail | criteria converted to dict")

        rule_details['time_periods'] = json.loads(
            rule_details.get("time_periods", "{}")
        ) if isinstance(rule_details.get("time_periods", "{}"), str) else rule_details.get("time_periods", {})
        print("transform_rule_detail | time_periods converted to dict")

        rule_details['exclude_campaigns'] = json.loads(
            rule_details.get("exclude_campaigns", "[{}]")
        ) if isinstance(rule_details.get("exclude_campaigns", "[{}]"), str) else rule_details.get("exclude_campaigns",
                                                                                                  [{}])
        print("transform_rule_detail | exclude_campaigns converted to list of dict")

    except Exception as error:
        print(f"transform_rule_detail | Error: {error}")
        traceback.print_exc()

    return rule_details


def apply_filters(rule_type, data_list, filtered_by, marketplace_id, user_ad_details):
    for idx, data in enumerate(data_list):

        if not data.get("is_filtered"):
            continue
        try:
            if not isinstance(data.get('budget'), float):
                data['budget'] = float(data.get('budget'))
        except Exception as ap:
            print("Error in convert type data budget", ap)

        try:
            if not isinstance(filtered_by.get('campaign_budget'), float):
                filtered_by['campaign_budget'] = float(filtered_by.get('campaign_budget'))
        except Exception as ap:
            print("Error in convert type filtered_by campaign_budget", ap)

        if data.get("state") and filtered_by.get("campaign_state") and filtered_by.get("campaign_state") != data.get(
                "state"):
            data_list[idx].update({
                "is_filtered": False
            })
            continue
        elif data.get("campaign_targeting_type") and filtered_by.get("campaign_targeting_type") and filtered_by.get(
                "campaign_targeting_type") != data.get("campaign_targeting_type"):
            data_list[idx].update({
                "is_filtered": False
            })
            continue
        elif filtered_by.get("campaign_budget"):
            if data.get("budget") and filtered_by.get("campaign_budget") and filtered_by.get(
                    "campaign_budget") != data.get("budget"):
                data_list[idx].update({
                    "is_filtered": False
                })
                continue
        elif data.get("campaign_type") and filtered_by.get("ad_type") and filtered_by.get("ad_type") != data.get(
                "campaign_type"):
            data_list[idx].update({
                "is_filtered": False
            })
            continue
        elif data.get("start_date") and filtered_by.get("campaign_start_date") and filtered_by.get(
                "campaign_start_date") != str(data.get("start_date")).replace("-", ""):
            data_list[idx].update({
                "is_filtered": False
            })
            continue

        if data_list[idx]["is_filtered"]:

            if rule_type == "keywords":

                if not data_list[idx].get("keywords", []):
                    data_list[idx].update({
                        "is_filtered": False
                    })
                    continue
                for idx_key, key_dict in enumerate(data_list[idx].get("keywords", [])):

                    if key_dict.get("state") and filtered_by.get("keyword_state") and filtered_by.get(
                            "keyword_state") != key_dict.get("state"):
                        data_list[idx]["keywords"][idx_key].update({
                            "is_filtered": False
                        })
                        continue
                    # elif data_list[idx].get('campaign_targeting_type') != "AUTO"
                    elif key_dict.get("matchType") and filtered_by.get("keyword_match_type") and filtered_by.get(
                            "keyword_match_type") != key_dict.get("matchType"):
                        data_list[idx]["keywords"][idx_key].update({
                            "is_filtered": False
                        })
                        continue
                    else:
                        data_list[idx]["keywords"][idx_key].update({
                            "is_filtered": True
                        })

            elif rule_type == "ad_groups":

                if not data_list[idx].get("ad_groups", []):
                    data_list[idx].update({
                        "is_filtered": False
                    })
                    continue

                for idx_ag, ag_dict in enumerate(data_list[idx].get("ad_groups", [])):

                    if ag_dict.get("state") and filtered_by.get("ad_group_state") and filtered_by.get(
                            "ad_group_state") != ag_dict.get("state"):
                        data_list[idx]["ad_groups"][idx_ag].update({
                            "is_filtered": False
                        })
                        continue
                    else:
                        data_list[idx]["ad_groups"][idx_ag].update({
                            "is_filtered": True
                        })
                        continue

            elif rule_type == "targets":

                if not data_list[idx].get("targets", []):
                    data_list[idx].update({
                        "is_filtered": False
                    })
                    continue

                for idx_tg, tg_dict in enumerate(data_list[idx].get("targets", [])):

                    if tg_dict.get("state") and filtered_by.get("target_states") and filtered_by.get(
                            "target_states") != tg_dict.get("state"):
                        data_list[idx]["targets"][idx_tg].update({
                            "is_filtered": False
                        })
                        continue
                    else:
                        data_list[idx]["targets"][idx_tg].update({
                            "is_filtered": True
                        })
                        continue

    return data_list


def validate_criteria(criteria, campaign_data, execution_rule_details):
    flag = False

    operators = {
        '<=': lambda a, b: a <= b,
        '<': lambda a, b: a < b,
        '>=': lambda a, b: a >= b,
        '>': lambda a, b: a > b,
        '=': lambda a, b: a == b,
        '!=': lambda a, b: a != b
    }
    flag_list = []
    failed_criteria = ""
    # try:
    summed_data = {}
    for x in campaign_data:
        if not campaign_data[x]:
            continue
        entry = campaign_data[x]
        # for entry in campaign_data[x]:
        #     if not isinstance(entry, dict):
        #         break
        execution_rule_details['ad_group_id'] = entry.get("ad_group_id", "")
        execution_rule_details['ad_group_name'] = entry.get("ad_group_name", "")
        for key, value in entry.items():
            if isinstance(value, (int, float)) and value not in (True, False):
                if key in summed_data:
                    summed_data[key] += value
                else:
                    summed_data[key] = value

    if summed_data:
        for x in criteria:
            if x.get("measurement_type") == "in_total":
                flag_list.append(
                    operators[x.get("operator")](summed_data.get(x.get("attribute", ""), 0.0),
                                                 float(x.get("value", 0.0)))
                )
                if not flag_list[-1]:
                    failed_criteria += (", " + x.get("attribute", "") + " not satisfied")
            else:
                flag_list.append(
                    operators[x.get("operator")](summed_data.get("avg_" + x.get("attribute", ""), 0.0),
                                                 float(x.get("value", 0.0)))
                )
                if not flag_list[-1]:
                    failed_criteria += (", " + x.get("attribute", "") + " not satisfied")
    else:
        flag_list = [False]
        failed_criteria += (", " + "Criteria not satisfied. Campaign has no data.")

    flag_list = list(set(flag_list))

    if len(flag_list) == 2:
        flag_list = False
    else:
        flag_list = flag_list[0]
    flag = flag_list

    if not flag:
        execution_rule_details['campaign_id'] = list(campaign_data.keys())[0]
        execution_rule_details['campaign_name'] = campaign_data.get(list(campaign_data.keys())[0], {}).get(
            "campaign_name", "")
        execution_rule_details['message'] = failed_criteria[2:]
        execution_rule_details['remark'] = failed_criteria[2:]

    return flag, failed_criteria, execution_rule_details


def max_min_validation(reason, current_value, bid_value, min_value, max_value, opt="increase_bids_value"):
    try:
        temp_text = "Criteria not satisfied: Minimum value and maximum value validation failed"
        ap_value = current_value

        def calc(val1, val2, opt, opt_type):
            if opt_type == "amount":
                return round(eval(f"{val1} {opt} {val2}"), 2), ""
            elif opt_type == "per":
                return round(eval(f"{val1} {opt} (({val1}*{val2})/100)"), 2), ""

        if current_value is None:
            temp_text = "Invalid bid : value must be zero or greater"
            current_value = ap_value

        if opt == "set_bids":
            current_value = bid_value
            temp_text = ""

        elif opt == "do_nothing":
            current_value = current_value
            temp_text = ""

        elif opt == "set_budget":
            current_value = bid_value
            temp_text = ""


        elif opt in ["enabled", "paused"]:
            current_value = opt
            temp_text = ""

        elif not max_value:

            if opt == "increase_bids_value" or opt == "increase_budget_value":
                current_value, temp_text = calc(current_value, bid_value, "+", "amount")

            elif opt == "increase_bids_percent" or opt == "increase_budget_percent":
                current_value, temp_text = calc(current_value, bid_value, "+", "per")

            elif opt == "decrease_bids_value" or opt == "decrease_budget_value":
                current_value, temp_text = calc(current_value, bid_value, "-", "amount")

            elif opt == "decrease_bids_percent" or opt == "decrease_budget_percent":
                current_value, temp_text = calc(current_value, bid_value, "-", "per")

        elif max_value:
            if opt == "increase_bids_value" or opt == "increase_budget_value":
                if (current_value + bid_value) <= max_value:
                    current_value, temp_text = calc(current_value, bid_value, "+", "amount")
                else:
                    temp_text += f" [(Current Value({current_value}) + Bid Value({bid_value})) < Max Value({max_value})]"

            elif opt == "increase_bids_percent" or opt == "increase_budget_percent":
                if (current_value + ((current_value * bid_value) / 100)) <= max_value:
                    current_value, temp_text = calc(current_value, bid_value, "+", "per")
                else:
                    temp_text += f" [(Current Value({current_value}) + ((Current Value({current_value}) * Bid Value({bid_value}))/100)) < Max Value({max_value})]"

            elif opt == "decrease_bids_value" or opt == "decrease_budget_value":
                if (current_value - bid_value) >= max_value:
                    current_value, temp_text = calc(current_value, bid_value, "-", "amount")
                else:
                    temp_text += f" [(Current Value({current_value}) - Bid Value({bid_value})) < Max Value({max_value})]"

            elif opt == "decrease_bids_percent" or opt == "decrease_budget_percent":
                if (current_value - ((current_value * bid_value) / 100)) >= max_value:
                    current_value, temp_text = calc(current_value, bid_value, "-", "per")
                else:
                    temp_text += f" [(Current Value({current_value}) - ((Current Value({current_value}) * Bid Value({bid_value}))/100)) < Max Value({max_value})]"
        if opt not in ["enabled", "paused"]:
            if not is_valid_value(current_value):
                temp_text = "Invalid bid : value must be zero or greater"
                current_value = ap_value

        if temp_text:
            reason += f"| {temp_text}"
    except Exception as error:
        print(f"max min validation | Error: {error}")
        traceback.print_exc()

    return current_value, reason


def keyword_process(campaign_data, marketplace_name, bid_values, user_ad_details, execution_rule_details,
                    applied_rule_details):
    rule_type, bid_change_type, bid_value, min_bid, max_bid = bid_values
    reason = ""
    campaign_id = list(campaign_data.get("criteria", {}).keys())[0]

    keywords_datalist = campaign_data.get("criteria", {}).get(campaign_id, {}).get('keywords', [])
    # for x in campaign_data.get('filtered_by', {}).get('keyword_list', []):
    #     if x.get("campaign_id") == campaign_id:
    #         keywords_datalist.append(x)
    #         break

    if not keywords_datalist:
        execution_rule_details['message'] = execution_rule_details['remark'] = "Could not process. Keywords not found."
        campaign_data['failed_criteria'] = reason
        campaign_data["is_criteria_satisfied"] = False
        return campaign_data, execution_rule_details, applied_rule_details

    temp_execution_rule_details = []
    temp_applied_rule_details = []
    for idx, kwd in enumerate(keywords_datalist):
        applied_rule_details['campaign_id'] = execution_rule_details.get('campaign_id')
        applied_rule_details['campaign_name'] = execution_rule_details.get('campaign_name')
        applied_rule_details['ad_group_id'] = execution_rule_details.get('ad_group_id')
        applied_rule_details['ad_group_name'] = execution_rule_details.get('ad_group_name')
        applied_rule_details['keyword_id'] = execution_rule_details['keyword_id'] = kwd.get('keywordId')
        applied_rule_details['keyword_text'] = execution_rule_details['keyword_text'] = kwd.get('keywordText')
        applied_rule_details['old_bid'] = execution_rule_details['old_bid'] = kwd.get('bid')

        new_val, reason = max_min_validation(reason, kwd.get('bid'), bid_value, min_bid, max_bid, opt=bid_change_type)

        keywords_datalist[idx]['bid'] = new_val if not isinstance(new_val, str) else keywords_datalist[idx]['bid']
        keywords_datalist[idx]['state'] = new_val if isinstance(new_val, str) else ""

        applied_rule_details['new_bid'] = execution_rule_details['new_bid'] = keywords_datalist[idx]['bid']
        applied_rule_details['display_change_text'] = applied_rule_details['remark'] = reason

        execution_rule_details['message'] = execution_rule_details['remark'] = new_val if isinstance(new_val,
                                                                                                     str) else reason

        temp_execution_rule_details.append(cp.deepcopy(execution_rule_details))
        temp_applied_rule_details.append(cp.deepcopy(applied_rule_details))

    execution_rule_details = temp_execution_rule_details if temp_execution_rule_details else execution_rule_details
    applied_rule_details = temp_applied_rule_details if temp_applied_rule_details else applied_rule_details

    campaign_data['updated_data'] = []
    for x in keywords_datalist:
        if x.get('is_filtered'):
            campaign_data['updated_data'].append({
                "keywordId": x.get("keywordId"),
                "budget": x.get("budget"),
                "budgetType": x.get("budgetType"),
                "targetId": x.get("targetId"),
                "adGroupId": x.get("adGroupId"),
                "campaignId": x.get("campaignId"),
                "bid": x.get("bid"),
                "defaultBid": x.get("bid"),
                "state": x.get("state")
            })

    campaign_data['status'] = True if campaign_data['updated_data'] else False

    return campaign_data, execution_rule_details, applied_rule_details


def target_process(campaign_data, marketplace_name, bid_values, user_ad_details, execution_rule_details,
                   applied_rule_details):
    rule_type, bid_change_type, bid_value, min_bid, max_bid = bid_values
    reason = ""
    campaign_id = list(campaign_data.get("criteria", {}).keys())[0]

    targets_datalist = campaign_data.get("criteria", {}).get(campaign_id, {}).get('targets', [])

    if not targets_datalist:
        execution_rule_details['message'] = execution_rule_details['remark'] = "Could not process. Targets not found."
        campaign_data['failed_criteria'] = reason
        campaign_data["is_criteria_satisfied"] = False
        return campaign_data, execution_rule_details, applied_rule_details

    temp_execution_rule_details = []
    temp_applied_rule_details = []

    for idx, kwd in enumerate(targets_datalist):
        applied_rule_details['campaign_id'] = execution_rule_details.get('campaign_id')
        applied_rule_details['campaign_name'] = execution_rule_details.get('campaign_name')
        applied_rule_details['ad_group_id'] = execution_rule_details.get('ad_group_id')
        applied_rule_details['ad_group_name'] = execution_rule_details.get('ad_group_name')
        applied_rule_details['target_id'] = execution_rule_details['target_id'] = kwd.get('targetId')
        applied_rule_details['targeting_expression_value'] = execution_rule_details['target_text'] = kwd.get(
            'targetText')
        applied_rule_details['old_bid'] = execution_rule_details['old_bid'] = kwd.get('bid')

        new_val, reason = max_min_validation(reason, kwd.get('bid'), bid_value, min_bid, max_bid, opt=bid_change_type)

        targets_datalist[idx]['bid'] = new_val if not isinstance(new_val, str) else targets_datalist[idx]['bid']
        targets_datalist[idx]['state'] = new_val if isinstance(new_val, str) else ""

        applied_rule_details['new_bid'] = execution_rule_details['new_bid'] = targets_datalist[idx]['bid']
        applied_rule_details['display_change_text'] = applied_rule_details['remark'] = reason

        execution_rule_details['message'] = execution_rule_details['remark'] = new_val if isinstance(new_val,
                                                                                                     str) else reason

        temp_execution_rule_details.append(cp.deepcopy(execution_rule_details))
        temp_applied_rule_details.append(cp.deepcopy(applied_rule_details))

    execution_rule_details = temp_execution_rule_details if temp_execution_rule_details else execution_rule_details
    applied_rule_details = temp_applied_rule_details if temp_applied_rule_details else applied_rule_details

    campaign_data['updated_data'] = []
    for x in targets_datalist:
        if x.get('is_filtered'):
            campaign_data['updated_data'].append({
                "keywordId": x.get("keywordId"),
                "budget": x.get("budget"),
                "budgetType": x.get("budgetType"),
                "targetId": x.get("targetId"),
                "adGroupId": x.get("adGroupId"),
                "campaignId": x.get("campaignId"),
                "bid": x.get("bid"),
                "defaultBid": x.get("bid"),
                "state": x.get("state")
            }
            )

    campaign_data['status'] = True if campaign_data['updated_data'] else False

    return campaign_data, execution_rule_details, applied_rule_details


def campaigns_process(campaign_data, marketplace_name, bid_values, user_ad_details, execution_rule_details,
                      applied_rule_details):
    rule_type, bid_change_type, bid_value, min_bid, max_bid = bid_values
    reason = ""
    campaign_id = list(campaign_data.get("criteria", {}).keys())[0]
    f_campaign_data = campaign_data.get("criteria", {}).get(campaign_id)
    # f_campaign_data = None
    # for x in campaign_data.get('filtered_by', {}).get('campaign_list', []):
    #     if x.get("campaign_id") == campaign_id:
    #         f_campaign_data = x
    #         break

    # if not f_campaign_data:
    #     execution_rule_details['message'] = execution_rule_details['remark'] = "Could not process. campaign not found."
    #     campaign_data['failed_criteria'] = reason
    #     campaign_data["is_criteria_satisfied"] = False
    #     return campaign_data, execution_rule_details, applied_rule_details

    temp_execution_rule_details = []
    temp_applied_rule_details = []

    applied_rule_details['campaign_id'] = execution_rule_details.get('campaign_id')
    applied_rule_details['campaign_name'] = execution_rule_details.get('campaign_name')
    applied_rule_details['ad_group_id'] = execution_rule_details.get('ad_group_id')
    applied_rule_details['ad_group_name'] = execution_rule_details.get('ad_group_name')
    applied_rule_details['keyword_id'] = execution_rule_details['keyword_id'] = f_campaign_data.get('keyword_id')
    applied_rule_details['keyword_text'] = execution_rule_details['keyword_text'] = f_campaign_data.get('keyword')
    applied_rule_details['old_budget'] = execution_rule_details['old_budget'] = f_campaign_data.get('budget')

    new_val, reason = max_min_validation(
        reason, f_campaign_data.get('budget'), bid_value,
        min_bid, max_bid, opt=bid_change_type
    )

    f_campaign_data['budget'] = new_val if not isinstance(new_val, str) else f_campaign_data['budget']
    f_campaign_data['state'] = new_val.upper() if isinstance(new_val, str) else ""

    applied_rule_details['new_budget'] = execution_rule_details['new_budget'] = f_campaign_data['budget']
    applied_rule_details['display_change_text'] = applied_rule_details['remark'] = reason

    execution_rule_details['message'] = execution_rule_details['remark'] = new_val if isinstance(new_val,
                                                                                                 str) else reason

    temp_execution_rule_details.append(cp.deepcopy(execution_rule_details))
    temp_applied_rule_details.append(cp.deepcopy(applied_rule_details))

    campaign_data['status'] = False if reason or campaign_data['status'] is False else True

    execution_rule_details = temp_execution_rule_details if temp_execution_rule_details else execution_rule_details
    applied_rule_details = temp_applied_rule_details if temp_applied_rule_details else applied_rule_details

    if campaign_data['status'] and campaign_data['is_filtered']:
        f_campaign_data = {
            "keywordId": f_campaign_data.get("keyword_id"),
            "budget": f_campaign_data.get('budget'),
            "budgetType": f_campaign_data.get("budget_type"),
            "targetId": f_campaign_data.get("target_id"),
            "adGroupId": f_campaign_data.get("ad_group_id"),
            "campaignId": f_campaign_data.get("campaign_id"),
            "bid": f_campaign_data.get("bid"),
            "defaultBid": f_campaign_data.get("bid"),
            "state": f_campaign_data.get("state")
        }

    campaign_data['updated_data'] = f_campaign_data if campaign_data['status'] and campaign_data['is_filtered'] else []

    return campaign_data, execution_rule_details, applied_rule_details


def ad_groups_process(campaign_data, marketplace_name, bid_values, user_ad_details, execution_rule_details,
                      applied_rule_details):
    # rule_type, bid_change_type, bid_value, min_bid, max_bid = bid_values
    # reason = ""
    # campaign_id = list(campaign_data.get("criteria", {}).keys())[0]
    #
    # ad_group_datalist = []
    # for x in campaign_data.get("filtered_by", {}).get("adgroup_list", []):
    #     if x.get("campaign_id") == campaign_id:
    #         ad_group_datalist.append(x)
    #         break
    #
    # if not ad_group_datalist:
    #     execution_rule_details['message'] = execution_rule_details['remark'] = "Could not process. ad_group not found."
    #     campaign_data['failed_criteria'] = reason
    #     campaign_data["is_criteria_satisfied"] = False
    #     return campaign_data, execution_rule_details, applied_rule_details
    #
    # temp_execution_rule_details = []
    # temp_applied_rule_details = []
    # for idx, kwd in enumerate(ad_group_datalist):
    #     applied_rule_details['campaign_id'] = execution_rule_details.get('campaign_id')
    #     applied_rule_details['campaign_name'] = execution_rule_details.get('campaign_name')
    #     applied_rule_details['ad_group_id'] = execution_rule_details['ad_group_id'] = kwd.get("adGroupId", "")
    #     applied_rule_details['ad_group_name'] = execution_rule_details['ad_group_name'] = kwd.get("name", "")
    #     applied_rule_details['keyword_id'] = execution_rule_details['keyword_id']
    #     applied_rule_details['keyword_text'] = execution_rule_details['keyword_text']
    #     applied_rule_details['old_bid'] = execution_rule_details['old_bid'] = kwd.get('defaultBid')
    #
    #     new_val, reason = max_min_validation(
    #         reason, kwd.get('defaultBid'), bid_value,
    #         min_bid, max_bid, opt=bid_change_type
    #     )
    #
    #     ad_group_datalist[idx]['defaultBid'] = new_val if not isinstance(new_val, str) else ad_group_datalist[idx][
    #         'defaultBid']
    #     ad_group_datalist[idx]['state'] = new_val.upper() if isinstance(new_val, str) else ""
    #
    #     applied_rule_details['new_bid'] = execution_rule_details['new_bid'] = ad_group_datalist[idx]['defaultBid']
    #     applied_rule_details['display_change_text'] = applied_rule_details['remark'] = reason
    #
    #     execution_rule_details['message'] = execution_rule_details['remark'] = new_val if isinstance(new_val,
    #                                                                                                  str) else reason
    #
    #     temp_execution_rule_details.append(cp.deepcopy(execution_rule_details))
    #     temp_applied_rule_details.append(cp.deepcopy(applied_rule_details))
    #
    # execution_rule_details = temp_execution_rule_details if temp_execution_rule_details else execution_rule_details
    # applied_rule_details = temp_applied_rule_details if temp_applied_rule_details else applied_rule_details
    #
    # campaign_data['updated_data'] = []
    # for x in ad_group_datalist:
    #     if x.get('is_filtered'):
    #         campaign_data['updated_data'].append(
    #             {
    #                 "keywordId": x.get("keywordId"),
    #                 "budget": x.get("budget"),
    #                 "budgetType": x.get("budgetType"),
    #                 "targetId": x.get("targetId"),
    #                 "adGroupId": x.get("adGroupId"),
    #                 "campaignId": x.get("campaignId"),
    #                 "bid": x.get("bid"),
    #                 "defaultBid": x.get("bid"),
    #                 "state": x.get("state")
    #             }
    #         )
    #
    # campaign_data['status'] = True if campaign_data['updated_data'] else False
    #
    # return campaign_data, execution_rule_details, applied_rule_details
    rule_type, bid_change_type, bid_value, min_bid, max_bid = bid_values
    reason = ""
    campaign_id = list(campaign_data.get("criteria", {}).keys())[0]

    # ad_group_datalist = []
    # for x in campaign_data.get("filtered_by", {}).get("adgroup_list", []):
    #     if x.get("campaign_id") == campaign_id:
    #         ad_group_datalist.append(x)
    #         break
    ap_ad_group_list = campaign_data.get("criteria").get(campaign_id).get("ad_groups", [])
    filter_ad_group_list = campaign_data.get('filtered_by', {}).get('adgroup_list')
    ad_group_datalist = [ad_group for ad_group in ap_ad_group_list if
                         ad_group['adGroupId'] in filter_ad_group_list] if filter_ad_group_list else None
    if not ad_group_datalist:
        ad_group_datalist = campaign_data.get("criteria").get(campaign_id).get("ad_groups", [])

    if not ad_group_datalist:
        execution_rule_details['message'] = execution_rule_details['remark'] = "Could not process. ad_group not found."
        campaign_data['failed_criteria'] = reason
        campaign_data["is_criteria_satisfied"] = False
        return campaign_data, execution_rule_details, applied_rule_details

    temp_execution_rule_details = []
    temp_applied_rule_details = []
    for idx, kwd in enumerate(ad_group_datalist):
        reason = ""
        applied_rule_details['campaign_id'] = execution_rule_details.get('campaign_id')
        applied_rule_details['campaign_name'] = execution_rule_details.get('campaign_name')
        applied_rule_details['ad_group_id'] = execution_rule_details['ad_group_id'] = kwd.get("adGroupId", "")
        applied_rule_details['ad_group_name'] = execution_rule_details['ad_group_name'] = kwd.get("name", "")
        applied_rule_details['keyword_id'] = execution_rule_details['keyword_id']
        applied_rule_details['keyword_text'] = execution_rule_details['keyword_text']
        applied_rule_details['old_bid'] = execution_rule_details['old_bid'] = kwd.get('defaultBid')

        new_val, reason = max_min_validation(
            reason, kwd.get('defaultBid'), bid_value,
            min_bid, max_bid, opt=bid_change_type
        )

        ad_group_datalist[idx]['defaultBid'] = new_val if not isinstance(new_val, str) else ad_group_datalist[idx][
            'defaultBid']
        ad_group_datalist[idx]['state'] = new_val.upper() if isinstance(new_val, str) else ""
        ad_group_datalist[idx]['reason'] = reason

        applied_rule_details['new_bid'] = execution_rule_details['new_bid'] = ad_group_datalist[idx]['defaultBid']
        applied_rule_details['display_change_text'] = applied_rule_details['remark'] = reason

        execution_rule_details['message'] = execution_rule_details['remark'] = new_val if isinstance(new_val,
                                                                                                     str) else reason

        temp_execution_rule_details.append(cp.deepcopy(execution_rule_details))
        temp_applied_rule_details.append(cp.deepcopy(applied_rule_details))

    execution_rule_details = temp_execution_rule_details if temp_execution_rule_details else execution_rule_details
    applied_rule_details = temp_applied_rule_details if temp_applied_rule_details else applied_rule_details

    campaign_data['updated_data'] = []
    for x in ad_group_datalist:
        if x.get('is_filtered') and not x.get('reason'):
            campaign_data['updated_data'].append(
                {
                    "keywordId": x.get("keywordId"),
                    "budget": x.get("budget"),
                    "budgetType": x.get("budgetType"),
                    "targetId": x.get("targetId"),
                    "adGroupId": x.get("adGroupId"),
                    "campaignId": x.get("campaignId"),
                    "bid": x.get("bid"),
                    "defaultBid": x.get("defaultBid"),
                    "state": x.get("state")
                }
            )

    campaign_data['status'] = True if campaign_data['updated_data'] else False

    return campaign_data, execution_rule_details, applied_rule_details


def calculate_new_value(campaign_data, marketplace_name, bid_values, user_ad_details, execution_rule_details,
                        applied_rule_details):
    try:

        rule_type = bid_values[0]

        if rule_type == "keywords":
            campaign_data, execution_rule_details, applied_rule_details = \
                keyword_process(
                    campaign_data, marketplace_name, bid_values,
                    user_ad_details, execution_rule_details, applied_rule_details
                )

        elif rule_type == "targets":
            campaign_data, execution_rule_details, applied_rule_details = \
                target_process(
                    campaign_data, marketplace_name, bid_values,
                    user_ad_details, execution_rule_details, applied_rule_details
                )

        elif rule_type == "campaigns":
            campaign_data, execution_rule_details, applied_rule_details = \
                campaigns_process(
                    campaign_data, marketplace_name, bid_values,
                    user_ad_details, execution_rule_details, applied_rule_details
                )

        elif rule_type == "ad_groups":
            campaign_data, execution_rule_details, applied_rule_details = \
                ad_groups_process(
                    campaign_data, marketplace_name, bid_values,
                    user_ad_details, execution_rule_details, applied_rule_details
                )

    except Exception as error:
        print(f"calculate new value | Error: {error}")
        traceback.print_exc()
        execution_rule_details['remark'] = execution_rule_details['message'] = str(error).replace('"', " ").replace("'",
                                                                                                                    " ")
        execution_rule_details['display_change_text'] = "FAILED"
        campaign_data['status'] = False

    return campaign_data, execution_rule_details, applied_rule_details


def get_data_for_rule_execution(rule_type, lists_dict, marketplace_id, user_ad_details):
    campaign_list = lists_dict.get("campaigns", [])
    try:
        campaign_list = [
            get_az_campaign_list(x, marketplace_id, user_ad_details)[0] for x in campaign_list if x
        ]
        campaign_list = [item for sublist in campaign_list for item in sublist]
        campaign_list = format_campaign_list(campaign_list, lists_dict.get("campaigns", []))

        if rule_type == "campaigns":
            for idx, item in enumerate(campaign_list):
                campaign_list[idx].update({"is_filtered": True})
        elif rule_type == "keywords":
            for idx, item in enumerate(campaign_list):
                campaign_list[idx].update({
                    rule_type: get_az_keyword_list(item, marketplace_id, user_ad_details)[0],
                    "is_filtered": True
                })

                if lists_dict.get(rule_type, []):
                    keyword_list = [str(x.get("keyword_id")) for x in lists_dict.get(rule_type, [])]
                    campaign_list[idx][rule_type] = [x for x in campaign_list[idx].get(rule_type, []) if
                                                     str(x.get("keywordId")) in keyword_list]
                    campaign_list[idx]["is_filtered"] = True if campaign_list[idx][rule_type] else False

        elif rule_type == "ad_groups":
            for idx, item in enumerate(campaign_list):
                campaign_list[idx].update({
                    rule_type: get_az_ad_group_list(item, marketplace_id, user_ad_details)[0],
                    "is_filtered": True
                })

                if lists_dict.get(rule_type, []):
                    ad_group_list = [str(x.get("ad_group_id")) for x in lists_dict.get(rule_type, [])]
                    campaign_list[idx][rule_type] = [x for x in campaign_list[idx].get(rule_type, []) if
                                                     str(x.get("adGroupId")) in ad_group_list]
                    campaign_list[idx]["is_filtered"] = True if campaign_list[idx][rule_type] else False

        elif rule_type == "targets":
            for idx, item in enumerate(campaign_list):
                campaign_list[idx].update({
                    rule_type: get_az_target_list(item, marketplace_id, user_ad_details)[0],
                    "is_filtered": True
                })

                if lists_dict.get(rule_type, []):
                    target_list = [str(x.get("target_id")) for x in lists_dict.get(rule_type, [])]
                    campaign_list[idx][rule_type] = [x for x in campaign_list[idx].get(rule_type, []) if
                                                     str(x.get("targetId")) in target_list]
                    campaign_list[idx]["is_filtered"] = True if campaign_list[idx][rule_type] else False

    except Exception as error:
        print(f"get data for rule execution | Error: {error}")
        traceback.print_exc()
    return campaign_list
