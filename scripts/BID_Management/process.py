import traceback
import copy as cp
from utils import get_time_period, validate_criteria, apply_filters,\
    calculate_new_value, find_campaign_name, get_data_for_rule_execution
from config import RULE_TYPE_AMAZON_MAPPING, BID_TYPE_AMAZON_MAPPING
from db_operations import get_calculated_data, insert_execution_logs, insert_applied_logs


def rule_execution_process(c_tz, rule_details, marketplace_id, marketplace_name, execution_rule_details, applied_rule_details, user_db_details, user_ad_details):

    filtered_by = rule_details.get("filtered_by", [])
    print(f"Rule Execution Process | Filtered By: {filtered_by}")

    campaign_list = filtered_by.get("campaign_list", [])
    print(f"Rule Execution Process | Campaign List: {campaign_list}")

    if not campaign_list:
        print("Rule Execution Process | Campaign List not found")
        return

    ad_keyword_list = filtered_by.get("keyword_list", [])
    target_list = filtered_by.get("targets_list", [])
    portfolio_list = filtered_by.get("portfolio_list", [])
    ad_group_list = filtered_by.get("adgroup_list", [])

    lists_dict = {
        "campaigns": campaign_list,
        "keywords": ad_keyword_list,
        "targets": target_list,
        "portfolios": portfolio_list,
        "ad_groups": ad_group_list
    }

    rule_type = rule_details.get("rule_type", "")
    print(f"Rule Execution Process | Rule Type: {rule_type}")

    rule_data_list = get_data_for_rule_execution(
        rule_type, lists_dict,
        marketplace_id, user_ad_details
    )

    filtered_list = apply_filters(
        rule_type,
        rule_data_list,
        filtered_by,
        marketplace_id,
        user_ad_details
    )
    print(f"Rule Execution Process | Filtered Data: {filtered_list}")

    criteria = rule_details.get("criteria", [])
    print(f"Rule Execution Process | Criteria: {criteria}")

    if not criteria:
        print("Rule Execution Process | Criteria not found")
        return

    bid_change_type = rule_details.get("bid_change_type", "")
    print(f"Rule Execution Process | Bid Change Type: {bid_change_type}")

    bid_value = rule_details.get("bid_value", "")
    print(f"Rule Execution Process | Bid Value: {bid_value}")

    bid_value_type = rule_details.get("bid_value_type", "")
    print(f"Rule Execution Process | Bid Value Type: {bid_value_type}")
    
    min_bid = rule_details.get("min_bid", "")
    print(f"Rule Execution Process | Min Bid: {min_bid}")
    
    max_bid = rule_details.get("max_bid", "")
    print(f"Rule Execution Process | Max Bid: {max_bid}")

    time_periods = rule_details.get("time_periods", {})
    print(f"Rule Execution Process | Time Period: {time_periods}")

    exclude_campaigns = rule_details.get("exclude_campaigns", []) if rule_details.get("exclude_campaigns", []) else []
    print(f"Rule Execution Process | Exclude Campaigns: {exclude_campaigns}")
    exclude_campaigns_list = [x.get("campaign_id") for x in exclude_campaigns if x and x.get("campaign_id")]
    print(f"Rule Execution Process | Exclude Campaigns ID list: {exclude_campaigns_list}")

    print("Rule Execution Process | Start getting start date and end date based on time period")
    start_date, end_date = get_time_period(c_tz, time_periods)
    print("Rule Execution Process | End getting start date and end date based on time period")

    print("Rule Execution Process | Start getting calculated data based on campaign id")
    calculated_data_list = []
    for x in filtered_list:
        if x.get("campaign_id"):
            db_res = get_calculated_data(start_date, end_date, x, user_db_details)
            calculated_data_list.append(
                {
                    x.get("campaign_id"): cp.deepcopy(db_res)
                }
            )
            del db_res
        del x
        
    calculated_data_list = [x for x in calculated_data_list if x]
    print("Rule Execution Process | End getting calculated data based on campaign id")
    
    if not calculated_data_list:
        print(f"Rule Execution Process | No calculated campaign data found")
        execution_rule_details['message'] = execution_rule_details['remark'] = "No calculated campaign data found"
        execution_rule_details['display_change_text'] = "FAILED"
        insert_execution_logs(execution_rule_details, user_db_details)
        return
        

    print("Rule Execution Process | Start campaign wise criteria validation and new budget/bid calculate")
    for idx, calculated_data in enumerate(calculated_data_list):
        campaign_id = ""
        try:
            execution_rule_details['change_type'] = bid_change_type
            temp_execution_rule_details = cp.deepcopy(execution_rule_details)
            temp_applied_rule_details = cp.deepcopy(applied_rule_details)
            
            campaign_id = list(calculated_data.keys())[0]
            ad_type = filtered_by.get("ad_type")
            execution_rule_details['campaign_id'] = list(calculated_data.keys())[0]
            execution_rule_details['campaign_name'] = find_campaign_name(campaign_list, list(calculated_data.keys())[0])

            calculated_data_list[idx] = {
                "criteria": calculated_data_list[idx],
                "rule_type": rule_type,
                # "filtered_by": filtered_by,
                "status": True if list(calculated_data.keys())[0] not in exclude_campaigns_list else False
                }
            calculated_data_list[idx]['status'] =\
                calculated_data[campaign_id].get("is_filtered") if not calculated_data[campaign_id].get("is_filtered") else calculated_data_list[idx]['status']
            calculated_data_list[idx]['is_filtered'] = calculated_data[campaign_id].get("is_filtered")

            if calculated_data_list[idx]["status"]:
                calculated_data_list[idx]["is_criteria_satisfied"], calculated_data_list[idx]["failed_criteria"], execution_rule_details =\
                    validate_criteria(criteria, calculated_data, execution_rule_details)
            else:
                print(f"Rule Execution Process | {campaign_id} | Campaign is excluded | Start insert execution logs") if calculated_data[campaign_id].get("is_filtered") else print(f"Rule Execution Process | {campaign_id} | Campaign could not be filtered | Start insert execution logs")
                if isinstance(execution_rule_details, list):
                    [execution_rule_details[id].update({
                        'message' : "Could not process. Campaign is excluded." if calculated_data[campaign_id].get("is_filtered") else "Campaign could not be filtered",
                        'remark' : "Could not process. Campaign is excluded." if calculated_data[campaign_id].get("is_filtered") else "Campaign could not be filtered",
                        'display_change_text' : "FAILED"
                        }) for id, d in enumerate(execution_rule_details)]
                else:
                    execution_rule_details['message'] = execution_rule_details['remark'] = "Could not process. Campaign is excluded." if calculated_data[campaign_id].get("is_filtered") else "Campaign could not be filtered"
                    execution_rule_details['display_change_text'] = "FAILED"
                insert_execution_logs(execution_rule_details, user_db_details)
                print(f"Rule Execution Process | {campaign_id} | Campaign is excluded | End insert execution logs")
                execution_rule_details = cp.deepcopy(temp_execution_rule_details)
                applied_rule_details = cp.deepcopy(temp_applied_rule_details)
                continue
            
            if calculated_data_list[idx].get('status', False) and calculated_data_list[idx].get("is_criteria_satisfied", False):
                bid_values = [
                    rule_type, bid_change_type,
                    bid_value, min_bid, max_bid
                    ]
                calculated_data_list[idx], execution_rule_details, applied_rule_details =\
                    calculate_new_value(
                        calculated_data_list[idx], marketplace_name, bid_values,
                        user_ad_details, execution_rule_details, applied_rule_details
                    )
            else:
                print(f"Rule Execution Process | {campaign_id} | Measurement criteria validation failed | Start insert execution logs")
                if isinstance(execution_rule_details, list):
                    [execution_rule_details[id].update({'display_change_text' : "FAILED"}) for id, d in enumerate(execution_rule_details)]
                else:
                    execution_rule_details['display_change_text'] = "FAILED"
                insert_execution_logs(execution_rule_details, user_db_details)
                print(f"Rule Execution Process | {campaign_id} | Measurement criteria validation failed | End insert execution logs")
                execution_rule_details = cp.deepcopy(temp_execution_rule_details)
                applied_rule_details = cp.deepcopy(temp_applied_rule_details)
                continue
                
            if calculated_data_list[idx].get('status', False) and calculated_data_list[idx].get("is_criteria_satisfied", False):
                print(f"Rule Execution Process | {campaign_id} | Start update {rule_type} on Amazon")
                if bid_change_type in ["enabled", "paused"]:
                    calculated_data_list[idx], execution_rule_details, applied_rule_details = BID_TYPE_AMAZON_MAPPING.get(rule_type)(
                        ad_type if ad_type else calculated_data_list[idx].get("criteria", {}).get(campaign_id, {}).get(
                            "campaign_type", ""),
                        rule_type,
                        calculated_data_list[idx],
                        marketplace_id,
                        user_ad_details,
                        execution_rule_details,
                        applied_rule_details,
                        state="enabled")
                else:

                    calculated_data_list[idx], execution_rule_details, applied_rule_details =\
                        RULE_TYPE_AMAZON_MAPPING.get(rule_type)(
                            ad_type if ad_type else calculated_data_list[idx].get("criteria", {}).get(campaign_id,{}).get("campaign_type", ""),
                            rule_type,
                            calculated_data_list[idx],
                            marketplace_id,
                            user_ad_details,
                            execution_rule_details,
                            applied_rule_details
                        )
                print(f"Rule Execution Process | {campaign_id} | End update {rule_type} on Amazon")
            else:
                print(f"Rule Execution Process | {campaign_id} | Min. and Max. value validation failed | Start insert execution logs")
                if isinstance(execution_rule_details, list):
                    [execution_rule_details[id].update({'display_change_text' : "FAILED"}) for id, d in enumerate(execution_rule_details)]
                else:
                    execution_rule_details['display_change_text'] = "FAILED"
                insert_execution_logs(execution_rule_details, user_db_details)
                print(f"Rule Execution Process | {campaign_id} | Min. and Max. value validation failed | End insert execution logs")
                execution_rule_details = cp.deepcopy(temp_execution_rule_details)
                applied_rule_details = cp.deepcopy(temp_applied_rule_details)
                continue

            print(f"Rule Execution Process | {campaign_id} | Start insert execution logs")
            insert_execution_logs(execution_rule_details, user_db_details)
            print(f"Process.py Rule Execution Process | {campaign_id} | End insert execution logs")

            print(f"Rule Execution Process | {campaign_id} | Start insert applied rule details")
            insert_applied_logs(applied_rule_details, user_db_details)
            print(f"Rule Execution Process | {campaign_id} | End insert applied rule details")

            execution_rule_details = cp.deepcopy(temp_execution_rule_details)
            applied_rule_details = cp.deepcopy(temp_applied_rule_details)

        except Exception as error:
            print(f"Rule Execution Process | {campaign_id} | Error: {error}")
            traceback.print_exc()
            print(f"Rule Execution Process | {campaign_id} | Error while campaign process | Start insert execution logs")
            if isinstance(execution_rule_details, list):
                [execution_rule_details[id].update({
                    "message": str(traceback.format_exc()).replace('\n', ' ').replace('"', ' ').replace("'", " "),
                    "remark": "Internal server error",
                    'display_change_text' : "FAILED"
                    }) for id, d in enumerate(execution_rule_details)]
            else:
                execution_rule_details['message'] = execution_rule_details['remark'] = str(traceback.format_exc()).replace('\n', ' ').replace('"', ' ').replace("'", " ")
                execution_rule_details['display_change_text'] = "FAILED"
            insert_execution_logs(execution_rule_details, user_db_details)
            print(f"Rule Execution Process | {campaign_id} | Error while campaign process | End insert execution logs")

    print("Rule Execution Process | End campaign wise criteria validation and new budget/bid calculate")
