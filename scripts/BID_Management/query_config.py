GET_RULE_DETAILS = """
SELECT *
FROM rule_management
WHERE id=%s AND rule_status='ACTIVE' AND status=0
"""

GET_USER_DETAILS = """
SELECT db_name as 'database' 
FROM users 
WHERE id=%s
"""

GET_EVENT_DETAILS = """
SELECT *
FROM system_event_processes
WHERE id=%s
"""

GET_CRED_DETAILS = """
SELECT credential_details 
FROM user_credentials 
WHERE credential_type='Advertising-API' AND marketplace_id = %s
"""

GET_CALCULATED_DATA = """
SELECT column_list
FROM table_name
WHERE campaign_id = %s AND report_date BETWEEN %s AND %s 
group_by_column_name
ORDER BY report_date
DESC;
"""

GET_CAMPAIGN_DATA = """
SELECT *
FROM wm_campaigns
WHERE campaign_id in (ids)
"""

GET_AD_GROUP_DATA = """
SELECT *
FROM wm_ad_group_list
WHERE ad_group_id in (ids)
"""

INSERT_SYSTEM_EVENTS_LOG = """
INSERT INTO system_events_log (user_id, event_name, event_type, error_message, error_data, created_at, updated_at)
VALUES (%(user_id)s, %(event_name)s, %(event_type)s, %(error_message)s, %(error_data)s, %(created_at)s, %(updated_at)s)
"""

INSERT_WM_ADV_RULE_EXECUTION_LOGS = """
INSERT INTO wm_adv_rule_execution_logs
(date, rule_name, rule_id, campaign_id, campaign_name, ad_group_id, ad_group_name, target_id, keyword_id, keyword_text, message, remark, criteria_status, marketplace_id, marketplace_name, status, created_at, updated_at)
VALUES(%(date)s, %(rule_name)s, %(rule_id)s, %(campaign_id)s, %(campaign_name)s, %(ad_group_id)s, %(ad_group_name)s, %(target_id)s, %(keyword_id)s, %(keyword_text)s, %(message)s, %(remark)s, %(criteria_status)s, %(marketplace_id)s, %(marketplace_name)s, %(status)s, %(created_at)s, %(updated_at)s);
"""

INSERT_WM_ADV_APPLIED_RULE_LOGS = """
INSERT INTO wm_adv_applied_rule_logs
(date, rule_type, rule_id, advertising_type, campaign_id, campaign_name, ad_group_id, ad_group_name, target_id, targeting_expression_type, targeting_expression_value, keyword_id, keyword_text, match_type, old_bid, new_bid, old_budget, new_budget, display_change_text, remark, marketplace_id, marketplace_name, status, created_at, updated_at)
VALUES(%(date)s, %(rule_type)s, %(rule_id)s, %(advertising_type)s, %(campaign_id)s, %(campaign_name)s, %(ad_group_id)s, %(ad_group_name)s, %(target_id)s, %(targeting_expression_type)s, %(targeting_expression_value)s, %(keyword_id)s, %(keyword_text)s, %(match_type)s, %(old_bid)s, %(new_bid)s, %(old_budget)s, %(new_budget)s, %(display_change_text)s, %(remark)s, %(marketplace_id)s, %(marketplace_name)s, %(status)s, %(created_at)s, %(updated_at)s);
"""

UPDATE_SYSTEM_EVENT_PROCESSES = """
UPDATE system_event_processes
SET event_status=%s, note=%s 
WHERE id=%s
"""

UPDATE_CAMPAIGN_DAILY_BUDGET = """
UPDATE wm_campaigns
SET daily_budget=%(dailyBudget)s, updated_at=%(updated_at)s
WHERE campaign_id=%(campaignId)s
"""

UPDATE_CAMPAIGN_TOTAL_BUDGET = """
UPDATE wm_campaigns
SET total_budget=%(totalBudget)s, updated_at=%(updated_at)s
WHERE campaign_id=%(campaignId)s
"""

UPDATE_CAMPAIGN_DAILY_TOTAL_BUDGET = """
UPDATE wm_campaigns
SET daily_budget=%(dailyBudget)s, total_budget=%(totalBudget)s,, updated_at=%(updated_at)s
WHERE campaign_id=%(campaignId)s
"""

INSERT_SYSTEM_EVENT_PROCESS = """
INSERT INTO system_event_processes (event_date, event_name, event_type, event_status, event_details, priority, retry_count, is_dependent, execution_time, marketplace_type, marketplace, marketplace_id, region, status, note, created_at, updated_at) 
VALUES (%(event_date)s, %(event_name)s, %(event_type)s, %(event_status)s, %(event_details)s, %(priority)s, %(retry_count)s, %(is_dependent)s, %(execution_time)s, %(marketplace_type)s, %(marketplace)s, %(marketplace_id)s, %(region)s, %(status)s, %(note)s, %(created_at)s, %(updated_at)s)

"""

INSERT_EXECUTION_LOGS = """
INSERT INTO adv_rule_execution_logs
(`date`, rule_name, rule_id, master_rule_id, campaign_id, campaign_name, ad_group_id, ad_group_name, target_id, keyword_id, keyword_text, message, targeting_expression_type, display_change_text, advertising_type, target_text, old_budget, old_bid, rule_type, new_bid, new_budget, status, match_type, targeting_expression_value, remark, marketplace_id, marketplace_name, profile_id, created_at, updated_at, change_type)
VALUES(%(date)s, %(rule_name)s, %(rule_id)s, %(master_rule_id)s, %(campaign_id)s, %(campaign_name)s, %(ad_group_id)s, %(ad_group_name)s, %(target_id)s, %(keyword_id)s, %(keyword_text)s, %(message)s, %(targeting_expression_type)s, %(display_change_text)s, %(advertising_type)s, %(target_text)s, %(old_budget)s, %(old_bid)s, %(rule_type)s, %(new_bid)s, %(new_budget)s, %(status)s, %(match_type)s, %(targeting_expression_value)s, %(remark)s, %(marketplace_id)s, %(marketplace_name)s, %(profile_id)s, %(created_at)s, %(updated_at)s, %(change_type)s)
"""

INSERT_APPLIED_LOGS = """
INSERT INTO adv_applied_rule_logs
(`date`, rule_type, rule_id, master_rule_id, advertising_type, campaign_id, campaign_name, ad_group_id, ad_group_name, target_id, targeting_expression_type, targeting_expression_value, keyword_id, keyword_text, match_type, old_bid, new_bid, old_budget, new_budget, display_change_text, remark, marketplace_id, marketplace_name, profile_id, created_at, updated_at)
VALUES(%(date)s, %(rule_type)s, %(rule_id)s, %(master_rule_id)s, %(advertising_type)s, %(campaign_id)s, %(campaign_name)s, %(ad_group_id)s, %(ad_group_name)s, %(target_id)s, %(targeting_expression_type)s, %(targeting_expression_value)s, %(keyword_id)s, %(keyword_text)s, %(match_type)s, %(old_bid)s, %(new_bid)s, %(old_budget)s, %(new_budget)s, %(display_change_text)s, %(remark)s, %(marketplace_id)s, %(marketplace_name)s, %(profile_id)s, %(created_at)s, %(updated_at)s)
"""

UPDATE_SYSTEM_EVENT_PROCESS = """
UPDATE system_event_processes 
SET event_status=%s, note=%s, updated_at=%s, retry_count=retry_count+1 
WHERE id=%s
"""
