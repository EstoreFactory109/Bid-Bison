GET_SYSTEM_EVENT_DATA_EXPORT = """
SELECT *
FROM system_event_processes
WHERE event_status = 'PENDING'
	  AND event_type = 'Advertising Report'
	  AND retry_count < 3
	  AND status = 0
	  AND event_name = 'GET_ALL_CAMPAIGN_LIST'
ORDER BY event_date DESC
"""

GET_SYSTEM_EVENT_DATA = """
SELECT *
FROM system_event_processes 
WHERE event_status = 'PENDING'
	  AND event_type = 'Advertising Report'
	  AND retry_count < 3
	  AND status = 0
	  AND priority = (
	  	SELECT MIN(s1.priority)
	    FROM system_event_processes s1
	    WHERE s1.event_status = 'PENDING'
        AND event_type = 'Advertising Report'
        AND retry_count < 3
        AND status = 0
    	) 
ORDER BY event_date DESC
LIMIT 1;
"""
# ORDER BY JSON_UNQUOTE(JSON_EXTRACT(sep1.event_details, '$.data_end_time')) desc, sep1.priority ASC

GET_SYSTEM_EVENT_DATA_REQUESTED = """
SELECT *
FROM system_event_processes 
WHERE event_status IN ('PENDING', 'FAILED')
	  AND event_type = 'Advertising Report'
	  AND retry_count < 3
	  AND status = 1
	  AND priority = (
	  	SELECT MIN(s1.priority)
	    FROM system_event_processes s1
	    WHERE s1.event_status IN ('PENDING', 'FAILED')
        AND event_type = 'Advertising Report'
        AND retry_count < 3
        AND status = 1
    	) 
ORDER BY event_date DESC
LIMIT 20;
"""
# ORDER BY JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.data_end_time')) DESC, priority ASC 
GET_SYSTEM_EVENT_DATA_INPROCESS = """
SELECT *
FROM system_event_processes
WHERE event_type = 'Advertising Report' 
		AND event_status = 'IN_PROGRESS' 
        AND status = 1 
ORDER BY event_date DESC, priority ASC, updated_at ASC
LIMIT 1
"""
# ORDER BY JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.data_end_time')) DESC, priority ASC 
GET_AMAZON_PENDING_LOG = """
SELECT *
FROM system_event_processes
WHERE event_type = 'Advertising Report' 
        AND id < %s
		AND event_name = %s 
		AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.record_type')) = %s 
		AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.data_start_time')) = %s
		AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.data_end_time')) = %s
		AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_status')) NOT IN ('COMPLETED', 'FAILED') 
LIMIT 1
"""

GET_AMAZON_CREDS = """
SELECT *
FROM user_credentials
WHERE credential_type = 'Advertising-API' AND marketplace_id = %s AND status = 1
"""

UPDATE_REPORT_ID = """
UPDATE system_event_processes 
SET event_details = JSON_SET(event_details, '$.report_id', %s), event_status='PENDING', request_time=%s, updated_at=%s, status=1
WHERE id = %s
"""

UPDATE_REPORT_ID_NEW = """
UPDATE system_event_processes 
SET event_details = JSON_SET(event_details, '$.report_id', %s), event_status='PENDING', request_time=%s, updated_at=%s, retry_count=%s, status=1
WHERE id = %s
"""

UPDATE_REPORT_STATUS = """
UPDATE system_event_processes 
SET event_details = JSON_SET(event_details, '$.report_status', %s), event_details = JSON_SET(event_details, '$.failure_reason', %s), status=1
WHERE id = %s
"""

UPDATE_INPROGRESS_RECORD = """
UPDATE system_event_processes 
SET event_details = JSON_SET(event_details, '$.report_id', ''), event_details = JSON_SET(event_details, '$.report_status', 'PENDING'), event_status='PENDING', updated_at=%s, status=0 , note='Process ADV Logs | Record will Re-process after some time because too long stay IN-Progress status.' 
WHERE id = %s
"""

UPDATE_LAST_USED_DATETIME = """
UPDATE user_credentials 
SET last_used_datetime = %s 
WHERE id = %s
"""

UPDATE_EVENT_STATUS_WITH_RETRY = """
UPDATE system_event_processes 
SET event_status=%s, retry_count=retry_count+1, note=%s, updated_at=%s 
WHERE id = %s
"""

UPDATE_EVENT_BY_REPORT_ID = """
UPDATE system_event_processes 
SET event_status=%s, note=%s, updated_at=%s 
WHERE JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) = %s
"""


UPDATE_EVENT_STATUS = """
UPDATE system_event_processes 
SET event_status=%s, note=%s, updated_at=%s 
WHERE id = %s
"""

INSERT_SYSTEM_EVENTS_LOG = """
INSERT INTO system_events_log (user_id, event_name, seller_name, email, event_type, error_code, error_message, error_data, url, created_at, updated_at)
VALUES (%(user_id)s, %(event_name)s, %(seller_name)s, %(email)s, %(event_type)s, %(error_code)s, %(error_message)s, %(error_data)s, %(url)s, %(created_at)s, %(updated_at)s)
"""
