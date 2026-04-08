<?php
$localFile = __DIR__ . "/../local-config/local.php";
if(!file_exists($localFile)) die("Local file is not set.");
require_once $localFile;

# System even process constants
define('HIGH_PRIORITY', 1);
define('MEDIUM_PRIORITY', 2);
define('LOW_PRIORITY', 3);
define('IN_PROGRESS_EVENT_STATUS', 'IN_PROGRESS');
define('PENDING_EVENT_STATUS', 'PENDING');
define('DONE_EVENT_STATUS', 'DONE');
define('NO_DATA_EVENT_STATUS', 'NO_DATA');
define('FAIL_EVENT_STATUS', 'FAILED');
define('FATAL_EVENT_STATUS', 'FATAL');
define('CANCELLED_EVENT_STATUS', 'CANCELLED');
define('NOT_FOUND_EVENT_STATUS', 'NOT_FOUND');
define('NOT_PROCESS_EVENT_STATUS', 'NOT_PROCESSED');
define('SCHEDULED_EVENT_STATUS', 'SCHEDULED');
define('RULE_APPLIED_EVENT_STATUS', 'RULE_APPLIED');
define('RULE_NOT_APPLIED_EVENT_STATUS', 'RULE_NOT_APPLIED');
define('FETAL_ERROR_LOG', 5);
define('ERROR_LOG', 4);
define('INFO_LOG', 1);
define('LOWER_PAGE_SIZE', 1);
define('UPPER_PAGE_SIZE', 200);
define('DEFAULT_PAGE_SIZE', 20);
define('DELEY_MINITE', 120);

# API response code
define('SUCCESS_CODE', 200);
define('ERROR_CODE', 500);
define('BAD_REQUEST_CODE', 400);
define('UNAUTHORIZED_CODE', 401);
define('FORBIDDEN_CODE', 403);
define('NOT_FOUND_CODE', 404);
define('VALIDATION_ERROR', 422);

# API response status
define('STATUS_TRUE', true);
define('STATUS_FALSE', false);

# Campaigns type/status
define("AUTO_CAMPAIGN_TYPE", 'AUTO');
define("MANUAL_CAMPAIGN_TYPE", 'MANUAL');
define("NEW_RECOMMENDATION_TYPE", 'BIDS_FOR_NEW_AD_GROUP');
define("EXISTING_RECOMMENDATION_TYPE", 'BIDS_FOR_EXISTING_AD_GROUP');
define("SCHEDULE_TYPE_MANUAL", 'Manually Created');
define("SCHEDULE_TYPE_SYSTEM", 'System Default');
define("SP_ADVERTISING_TYPE", "SP");
define("SB_ADVERTISING_TYPE", "SB");
define("SBV_ADVERTISING_TYPE", "SBV");
define("SD_ADVERTISING_TYPE", "SD");
define("DEFAULT_TIME_INTERVAL", 24);

# Campaign Rule type
define('RULE_MANAGEMENT', 'Rule Management');
define('BID_RULE_TYPE', 'bid');
define('BUDGET_RULE_TYPE', 'budget');
define('SEARCH_TERM_RULE_TYPE', 'search_term');
define('FIRST_EXCLUDE_DAYS_ORDER_TYPE', 'first');
define('LAST_EXCLUDE_DAYS_ORDER_TYPE', 'last');
define('TARGETING_DATA_PRODUCT_N_CATEGORY_TYPE', 'product_n_category');
define('TARGETING_DATA_KEYWORD_TYPE', 'keyword');
define('PERFORMANCE_BUDGET_RULE_TYPE', 'PERFORMANCE');
define('SCHEDULE_BUDGET_RULE_TYPE', 'SCHEDULE');
define('ACTIVE_RULE_STATUS', 'ACTIVE');
define('INACTIVE_RULE_STATUS', 'INACTIVE');
define('BID_RULE_EVENT_TYPE', 'Bid Rule Execution');
define('BUDGET_RULE_EVENT_TYPE', 'Budget Rule Execution');
define('SEARCH_TERM_RULE_EVENT_TYPE', 'Search Term Rule Execution');

# Insert report logs
define('SCHEDULE_STATUS_START_TIME', '23:00');
define('SCHEDULE_STATUS_END_TIME', '23:55');
define('INSERT_REPORT_START_TIME', '00:00');
define('INSERT_REPORT_END_TIME', '00:55');