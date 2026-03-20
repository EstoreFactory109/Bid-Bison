GET_USER_DETAILS = """
SELECT db_name as 'database' 
FROM users 
WHERE id=%s
"""
# WHERE id=%s AND status=1

GET_CRED_DETAILS = """
SELECT credential_details 
FROM user_credentials 
WHERE credential_type='Advertising-API'
"""

GET_EVENT_DETAILS = """
SELECT *
FROM system_event_processes
WHERE id=%s
"""

GET_DPC_DETAILS = """
SELECT *
FROM day_parting_campaign
WHERE day_parting_id=%(day_parting_id)s AND campaign_id=%(campaign_id)s
"""

INSERT_SYSTEM_EVENTS_LOG = """
INSERT INTO system_events_log (user_id, event_name, event_type, error_message, error_data, created_at, updated_at)
VALUES (%(user_id)s, %(event_name)s, %(event_type)s, %(error_message)s, %(error_data)s, %(created_at)s, %(updated_at)s)
"""

UPDATE_SYSTEM_EVENT_PROCESSES = """
UPDATE system_event_processes
SET event_status=%s, note=%s 
WHERE id=%s
"""


INSERT_DPH_LOGS = """
INSERT INTO day_parting_history_logs
(system_event_process_id, `date`, day_parting_id, time, advertising_type, campaign_id, campaign_name, ad_group_id, ad_group_name, target_id, target_text, targeting_expression_type, targeting_expression_value, keyword_id, keyword_text, match_type, old_bid, new_bid, remark, marketplace_id, marketplace_name, created_at, updated_at)
VALUES(%(system_event_process_id)s, %(date)s, %(day_parting_id)s, %(time)s, %(advertising_type)s, %(campaign_id)s, %(campaign_name)s, %(ad_group_id)s, %(ad_group_name)s, %(target_id)s, %(target_text)s, %(targeting_expression_type)s, %(targeting_expression_value)s, %(keyword_id)s, %(keyword_text)s, %(match_type)s, %(old_bid)s, %(new_bid)s, %(remark)s, %(marketplace_id)s, %(marketplace_name)s, %(created_at)s, %(updated_at)s)
"""

UPDATE_SYSTEM_EVENT_PROCESS = """
UPDATE system_event_processes 
SET event_status=%s, note=%s, updated_at=%s, retry_count=retry_count+1 
WHERE id=%s
"""

GET_PREVIOUS_DETAILS = """
SELECT *
FROM day_parting_history_logs
WHERE column_name=%s AND CONVERT(old_bid, CHAR) != '%s' AND CONVERT(new_bid, CHAR) = '%s' 
ORDER BY id
DESC
LIMIT 1
"""

GET_TARGETING_TEXT = """
SELECT targeting, keyword_id
FROM sp_targeting_report
WHERE keyword_id IN (%s)
"""
