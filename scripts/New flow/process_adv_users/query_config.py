GET_USER_DB_BY_ID = """
SELECT 
    u.*, 
    JSON_ARRAYAGG(
        JSON_OBJECT(
            'time_zone', ut.time_zone,
            'marketplace_id', ut.marketplace_id
        )
    ) AS timezones
FROM 
    users u
JOIN 
    user_timezone ut 
ON 
    ut.user_id = u.id
WHERE 
    u.status = 1 
    AND u.pending_reports > 0
    AND u.id IN (%s)
GROUP BY 
    u.id;
"""

GET_USER_DB = """
SELECT 
    u.*, 
    JSON_ARRAYAGG(
        JSON_OBJECT(
            'time_zone', ut.time_zone,
            'marketplace_id', ut.marketplace_id
        )
    ) AS timezones
FROM 
    users u
JOIN 
    user_timezone ut 
ON 
    ut.user_id = u.id
WHERE 
    u.status = 1 
    AND u.pending_reports > 0
GROUP BY 
    u.id;
"""

INSERT_SYSTEM_EVENTS_LOG = """
INSERT INTO system_events_log (user_id, event_name, seller_name, email, event_type, error_code, error_message, error_data, url, created_at, updated_at)
VALUES (%(user_id)s, %(event_name)s, %(seller_name)s, %(email)s, %(event_type)s, %(error_code)s, %(error_message)s, %(error_data)s, %(url)s, %(created_at)s, %(updated_at)s)
"""
