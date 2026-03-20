<?php

namespace app\modules\advertising\commands;


use app\components\ClimateHelper;
use app\components\DateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\ReportHelper;
use app\models\SystemEventProcesses;
use app\models\User;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingHelper;
use app\modules\advertising\components\CampaignRuleHelper;
use app\modules\advertising\models\CampaignUpdateLog;
use app\modules\advertising\models\SbCampaignsReport;
use app\modules\advertising\models\SdCampaignsReport;
use app\modules\advertising\models\SpCampaignsReport;
use app\modules\advertising\models\SpTargetingReport;
use yii\console\Controller;
use yii\db\Connection;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

/**
 * Class CampaignRulesController
 * @package app\modules\advertising\commands
 */
class CampaignRulesController extends Controller
{
    public $reportHelperObj,
        $climateObj,
        $logHelperObj,
        $amazonAdvertisingObj,
        $campaignRuleHelperObj,
        $dbHelperObj;
    CONST DELAY_PROCESS = 120;

    public function __construct($id, $module, $config = [])
    {
        $this->reportHelperObj = (new ReportHelper());
        $this->climateObj = (new ClimateHelper());
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        $this->campaignRuleHelperObj = (new CampaignRuleHelper());
        $this->amazonAdvertisingObj = (new AmazonAdvertisingHelper());

        parent::__construct($id, $module, $config);
    }

    /**
     * create rule schedule logs
     * @param null $id
     * @param null $masterRuleId
     * @param null $ruleId
     */
    public function actionCreateRuleScheduleLog($id = null, $masterRuleId = null, $ruleId = null)
    {
        try {
            $userData = User::find()
                ->andFilterWhere(['id' => $id])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
                ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
                ->andWhere(['deleted_at' => null])
                ->all();
            foreach ($userData as $user) {
                try {
                    if ($user && $user->db_name) {
                        $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                        $dbConnection->open();
                        if ($ruleId) {
                            $campaignRules = $dbConnection->createCommand('SELECT * FROM rule_management WHERE rule_status = :rule_status AND id = :rule_id', [':rule_status' => ACTIVE_RULE_STATUS, ':rule_id' => $ruleId])->queryAll();
                        } elseif ($masterRuleId) {
                            $campaignRules = $dbConnection->createCommand('SELECT * FROM rule_management WHERE rule_status = :rule_status AND master_rule_id = :master_rule_id', [':rule_status' => ACTIVE_RULE_STATUS, ':master_rule_id' => $masterRuleId])->queryAll();
                        } else {
                            $campaignRules = $dbConnection->createCommand('SELECT * FROM rule_management WHERE rule_status = :rule_status', [':rule_status' => ACTIVE_RULE_STATUS])->queryAll();
                        }
                        $currentTimestamp = time();
                        $currentDate = date('Y-m-d', $currentTimestamp);
                        $currentTime = date('H:i', $currentTimestamp);
                        foreach ($campaignRules as $campaignRule) {
                            $campaignRuleId = $campaignRule['id'];
                            $campaignRuleType = $campaignRule['rule_type'];
                            $campaignMasterRuleId = $campaignRule['master_rule_id'];
                            $campaignRuleName = $campaignRule['rule_name'];
                            $marketplaceId = $campaignRule['marketplace_id'];
                            $marketplaceName = $campaignRule['marketplace_name'];
                            if ($campaignRuleType == BUDGET_RULE_TYPE) {
                                $frequencyData = (!empty($campaignRule['recurrence'])) ? Json::decode($campaignRule['recurrence']) : [];
                            } else {
                                $frequencyData = (!empty($campaignRule['frequency'])) ? Json::decode($campaignRule['frequency']) : [];
                            }

                            if ($frequencyData) {
                                $eventName = ($campaignRuleType == BID_RULE_TYPE) ? BID_RULE_EVENT_TYPE : (($campaignRuleType == BUDGET_RULE_TYPE) ? BUDGET_RULE_EVENT_TYPE : SEARCH_TERM_RULE_EVENT_TYPE);
                                $eventType = ucwords(str_replace("_", " ", $campaignRuleType))." Rule";
                                $eventDetail['rule_id'] = $campaignRuleId;
                                $eventDetail['rule_master_id'] = $campaignMasterRuleId;
                                $eventDetail['rule_name'] = $campaignRuleName;
                                $eventDetail['rule_type'] = $campaignRuleType;
                                $eventDetail['rule_status'] = $campaignRule['rule_status'];
                                $eventDetail['log_type'] = "rule";
                                if ($frequencyData['type'] == 'day') { // "Day" type frequency
                                    $frequencyDayData = (isset($frequencyData['day_type']) && !empty($frequencyData['day_type'])) ? $frequencyData['day_type'] : [];
                                    if ($frequencyDayData) {
                                        $dayInterval = (isset($frequencyDayData['every_days_count']) && !empty($frequencyDayData['every_days_count'])) ? $frequencyDayData['every_days_count'] : null;
                                        $timeIntervals = (isset($frequencyDayData['time']) && !empty($frequencyDayData['time'])) ? $frequencyDayData['time'] : [];
                                        if ($dayInterval) {
                                            foreach ($timeIntervals as $time) {
                                                $scheduleDateTime = $currentDate." ".$time;
                                                $scheduleTimestamp = strtotime($scheduleDateTime);
                                                if ($scheduleTimestamp > $currentTimestamp) { // If schedule time is less than current time then add event log for today
                                                    $eventDetail['schedule_time'] = $scheduleDateTime;
                                                    $eventDetail['schedule_timestamp'] = $scheduleTimestamp;
                                                    $eventDetail['scheduled_date'] = $currentDate;
                                                    $eventDetail['scheduled_time'] = $time;
                                                    $eventDetail['schedule_type'] = $frequencyData['type'];

                                                    // create rule event log
                                                    $this->campaignRuleHelperObj->createRuleEventLog(
                                                        $dbConnection,
                                                        $campaignRuleId,
                                                        $campaignMasterRuleId,
                                                        $eventName,
                                                        $eventType,
                                                        $eventDetail,
                                                        $currentDate,
                                                        $scheduleTimestamp,
                                                        $marketplaceName,
                                                        $marketplaceId
                                                    );

                                                    $consoleMessage = "Rule system event log created for today (Date: {$scheduleDateTime}).";
                                                    $this->climateObj->climate()->info($consoleMessage);
                                                } else { // else add event log as per schedule time
                                                    $scheduleDate = date("Y-m-d", strtotime("+{$dayInterval} days", $currentTimestamp));
                                                    $scheduleDateTime = $scheduleDate." ".$time;
                                                    $scheduleTimestamp = strtotime($scheduleDateTime);
                                                    $eventDetail['schedule_time'] = $scheduleDateTime;
                                                    $eventDetail['schedule_timestamp'] = $scheduleTimestamp;
                                                    $eventDetail['schedule_type'] = $frequencyData['type'];
                                                    $eventDetail['scheduled_date'] = $scheduleDate;
                                                    $eventDetail['scheduled_time'] = $time;

                                                    // create rule event log
                                                    $this->campaignRuleHelperObj->createRuleEventLog(
                                                        $dbConnection,
                                                        $campaignRuleId,
                                                        $campaignMasterRuleId,
                                                        $eventName,
                                                        $eventType,
                                                        $eventDetail,
                                                        $scheduleDate,
                                                        $scheduleTimestamp,
                                                        $marketplaceName,
                                                        $marketplaceId
                                                    );

                                                    $consoleMessage = "Rule {$campaignRuleName} - {$campaignRuleType} system event log created for scheduled time. (Date: {$scheduleDateTime}).";
                                                    $this->climateObj->climate()->info($consoleMessage);
                                                }
                                            }
                                        }
                                    } else {
                                        $this->climateObj->climate()->lightYellow("Day type data not found");
                                    }
                                } elseif ($frequencyData['type'] == 'week') {
                                    $frequencyWeekData = (isset($frequencyData['week_type']) && !empty($frequencyData['week_type'])) ? $frequencyData['week_type'] : [];
                                        if ($frequencyWeekData) {
                                            foreach ($frequencyWeekData as $weekData) {
                                            $scheduleDayName = (isset($weekData['day_name']) && !empty($weekData['day_name'])) ? $weekData['day_name'] : null;
                                            $timeIntervals = (isset($weekData['time']) && !empty($weekData['time'])) ? $weekData['time'] : [];
                                            $todayDayName = strtolower(date('l', $currentTimestamp));
                                            if ($scheduleDayName && $timeIntervals) {
                                                if ($todayDayName == $scheduleDayName) { // If today's day name is same as schedule day name
                                                    foreach ($timeIntervals as $time) {
                                                        $scheduleDate = $currentDate;
                                                        $scheduleDateTime = $scheduleDate." ".$time;
                                                        $scheduleTimestamp = strtotime($scheduleDateTime);
                                                        $nextExpectedScheduleTimestamp = strtotime("next {$scheduleDayName}");
                                                        $nextScheduleDate = date('Y-m-d', $nextExpectedScheduleTimestamp);
                                                        $nextScheduleDateTime = $nextScheduleDate." ".$time;
                                                        $nextScheduleTimestamp = strtotime($nextScheduleDateTime);
                                                        if ($scheduleTimestamp > $currentTimestamp) { // If schedule time is less than current time then add event log for today
                                                            $eventDetail['schedule_time'] = $scheduleDateTime;
                                                            $eventDetail['schedule_timestamp'] = $scheduleTimestamp;
                                                            $eventDetail['schedule_type'] = $frequencyData['type'];
                                                            $eventDetail['scheduled_date'] = $scheduleDate;
                                                            $eventDetail['scheduled_time'] = $time;

                                                            // create rule event log
                                                            $this->campaignRuleHelperObj->createRuleEventLog(
                                                                $dbConnection,
                                                                $campaignRuleId,
                                                                $campaignMasterRuleId,
                                                                $eventName,
                                                                $eventType,
                                                                $eventDetail,
                                                                $scheduleDate,
                                                                $scheduleTimestamp,
                                                                $marketplaceName,
                                                                $marketplaceId
                                                            );

                                                            $consoleMessage = "Rule {$campaignRuleName} - {$campaignRuleType} system event log created for today scheduled time. (Date: {$scheduleDateTime}).";
                                                            $this->climateObj->climate()->info($consoleMessage);
                                                        }
                                                        $eventDetail['schedule_time'] = $nextScheduleDateTime;
                                                        $eventDetail['schedule_timestamp'] = $nextScheduleTimestamp;
                                                        $eventDetail['schedule_type'] = $frequencyData['type'];
                                                        $eventDetail['scheduled_date'] = $nextScheduleDate;
                                                        $eventDetail['scheduled_time'] = $time;

                                                        // create rule event log
                                                        $this->campaignRuleHelperObj->createRuleEventLog(
                                                            $dbConnection,
                                                            $campaignRuleId,
                                                            $campaignMasterRuleId,
                                                            $eventName,
                                                            $eventType,
                                                            $eventDetail,
                                                            $nextScheduleDate,
                                                            $nextScheduleTimestamp,
                                                            $marketplaceName,
                                                            $marketplaceId
                                                        );

                                                        $consoleMessage = "Rule {$campaignRuleName} - {$campaignRuleType} system event log created for scheduled time. (Date: {$nextScheduleDate}).";
                                                        $this->climateObj->climate()->info($consoleMessage);
                                                    }
                                                } else {
                                                    $nextExpectedScheduleTimestamp = strtotime("next {$scheduleDayName}");
                                                    $nextScheduleDate = date('Y-m-d', $nextExpectedScheduleTimestamp);
                                                    foreach ($timeIntervals as $time) {
                                                        $nextScheduleDateTime = $nextScheduleDate . " " . $time;
                                                        $nextScheduleTimestamp = strtotime($nextScheduleDateTime);
                                                        $eventDetail['schedule_time'] = $nextScheduleDateTime;
                                                        $eventDetail['schedule_timestamp'] = $nextScheduleTimestamp;
                                                        $eventDetail['schedule_type'] = $frequencyData['type'];
                                                        $eventDetail['scheduled_date'] = $nextScheduleDate;
                                                        $eventDetail['scheduled_time'] = $time;

                                                        // create rule event log
                                                        $this->campaignRuleHelperObj->createRuleEventLog(
                                                            $dbConnection,
                                                            $campaignRuleId,
                                                            $campaignMasterRuleId,
                                                            $eventName,
                                                            $eventType,
                                                            $eventDetail,
                                                            $nextScheduleDate,
                                                            $nextScheduleTimestamp,
                                                            $marketplaceName,
                                                            $marketplaceId
                                                        );
                                                        $consoleMessage = "Rule {$campaignRuleName} - {$campaignRuleType} system event log created for scheduled time. (Date: {$nextScheduleDate}).";
                                                        $this->climateObj->climate()->info($consoleMessage);
                                                    }
                                                }
                                            }
                                        }
                                    } else {
                                        $this->climateObj->climate()->lightYellow("Week type data not found");
                                    }
                                } elseif ($frequencyData['type'] == 'month') {
                                    $frequencyMonthData = (isset($frequencyData['month_type']) && !empty($frequencyData['month_type'])) ? $frequencyData['month_type'] : [];
                                    if ($frequencyMonthData) {
                                        foreach ($frequencyMonthData as $monthData) {
                                            $dateNumber = (isset($monthData['date_number']) && !empty($monthData['date_number'])) ? $monthData['date_number'] : null;
                                            $timeIntervals = (isset($monthData['time']) && !empty($monthData['time'])) ? $monthData['time'] : [];
                                            $todayDateNumber = date('j', $currentTimestamp);
                                            if ($dateNumber == $todayDateNumber) {
                                                foreach ($timeIntervals as $time) {
                                                    $scheduleDate = $currentDate;
                                                    $scheduleDateTime = $scheduleDate." ".$time;
                                                    $scheduleTimestamp = strtotime($scheduleDateTime);
                                                    $nextExpectedMonthScheduleTimestamp = strtotime(date('Y-m-d', strtotime('+1 month')));
                                                    $nextExpectedScheduleTimestamp = strtotime(date('Y-m', $nextExpectedMonthScheduleTimestamp)."-{$todayDateNumber}");
                                                    $nextScheduleDate = date('Y-m-d', $nextExpectedScheduleTimestamp);
                                                    $nextScheduleDateTime = $nextScheduleDate." ".$time;
                                                    $nextScheduleTimestamp = strtotime($nextScheduleDateTime);
                                                    if ($scheduleTimestamp > $currentTimestamp) { // If schedule time is less than current time then add event log for today
                                                        $eventDetail['schedule_time'] = $scheduleDateTime;
                                                        $eventDetail['schedule_timestamp'] = $scheduleTimestamp;
                                                        $eventDetail['schedule_type'] = $frequencyData['type'];
                                                        $eventDetail['scheduled_date'] = $scheduleDate;
                                                        $eventDetail['scheduled_time'] = $time;

                                                        // create rule event log
                                                        $this->campaignRuleHelperObj->createRuleEventLog(
                                                            $dbConnection,
                                                            $campaignRuleId,
                                                            $campaignMasterRuleId,
                                                            $eventName,
                                                            $eventType,
                                                            $eventDetail,
                                                            $nextScheduleDate,
                                                            $nextScheduleTimestamp,
                                                            $marketplaceName,
                                                            $marketplaceId
                                                        );

                                                        $consoleMessage = "Rule {$campaignRuleName} - {$campaignRuleType} system event log created for today scheduled time. (Date: {$scheduleDateTime}).";
                                                        $this->climateObj->climate()->info($consoleMessage);
                                                    }
                                                    $eventDetail['schedule_time'] = $nextScheduleDateTime;
                                                    $eventDetail['schedule_timestamp'] = $nextScheduleTimestamp;
                                                    $eventDetail['schedule_type'] = $frequencyData['type'];
                                                    $eventDetail['scheduled_date'] = $nextScheduleDate;
                                                    $eventDetail['scheduled_time'] = $time;
                                                    // create rule event log
                                                    $this->campaignRuleHelperObj->createRuleEventLog(
                                                        $dbConnection,
                                                        $campaignRuleId,
                                                        $campaignMasterRuleId,
                                                        $eventName,
                                                        $eventType,
                                                        $eventDetail,
                                                        $nextScheduleDate,
                                                        $nextScheduleTimestamp,
                                                        $marketplaceName,
                                                        $marketplaceId
                                                    );
                                                    $consoleMessage = "Rule {$campaignRuleName} - {$campaignRuleType} system event log created for scheduled time. (Date: {$nextScheduleDate}).";
                                                    $this->climateObj->climate()->info($consoleMessage);
                                                }
                                            } else {
                                                $nextExpectedMonthScheduleTimestamp = strtotime(date('Y-m-d', strtotime('+1 month')));
                                                $nextExpectedScheduleTimestamp = strtotime(date('Y-m', $nextExpectedMonthScheduleTimestamp)."-{$dateNumber}");
                                                $nextScheduleDate = date('Y-m-d', $nextExpectedScheduleTimestamp);
                                                foreach ($timeIntervals as $time) {
                                                    $nextScheduleDateTime = $nextScheduleDate . " " . $time;
                                                    $nextScheduleTimestamp = strtotime($nextScheduleDateTime);
                                                    $eventDetail['schedule_time'] = $nextScheduleDateTime;
                                                    $eventDetail['schedule_timestamp'] = $nextScheduleTimestamp;
                                                    $eventDetail['schedule_type'] = $frequencyData['type'];
                                                    $eventDetail['scheduled_date'] = $nextScheduleDate;
                                                    $eventDetail['scheduled_time'] = $time;
                                                    // create rule event log
                                                    $this->campaignRuleHelperObj->createRuleEventLog(
                                                        $dbConnection,
                                                        $campaignRuleId,
                                                        $campaignMasterRuleId,
                                                        $eventName,
                                                        $eventType,
                                                        $eventDetail,
                                                        $nextScheduleDate,
                                                        $nextScheduleTimestamp,
                                                        $marketplaceName,
                                                        $marketplaceId
                                                    );
                                                    $consoleMessage = "Rule {$campaignRuleName} - {$campaignRuleType} system event log created for scheduled time. (Date: {$nextScheduleDate}).";
                                                    $this->climateObj->climate()->info($consoleMessage);
                                                }
                                            }
                                        }
                                    } else {
                                        $this->climateObj->climate()->lightYellow("Month type data not found");
                                    }
                                } else {
                                    $this->climateObj->climate()->yellow("Invalid frequency type.");
                                }
                            } else {
                                $this->climateObj->climate()->error("Frequency data not found.");
                            }
                        }
                        $dbConnection->close();
                        $this->climateObj->climate()->green("Done!!");
                    }
                } catch(\Exception $e) {
                    $this->climateObj->climate()->red($e->getMessage());
                    $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising campaign rule', 'Error', $e->getCode(), $e);
                }
            }
        } catch(\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising campaign rule', 'Error', $e->getCode(), $e);
        }
    }

    /**
     * execute campaign rule
     * @param null $id
     */
    public function actionExecuteCampaignRule($id = null)
    {
        try {
            $currentTimestamp = time();
            $currentDate = date('Y-m-d', $currentTimestamp);
            $currentTime = date('H:i', $currentTimestamp);
            $userData = User::find()
                ->andFilterWhere(['id' => $id])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
                ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
                ->all();
            foreach ($userData as $user) {
                try {
                    if ($user && $user->db_name) {
                        $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                        $dbConnection->open();
                        $scheduledRuleLogsData = $dbConnection->createCommand("SELECT * FROM system_event_processes WHERE event_status = :event_status AND event_date = :event_date AND JSON_EXTRACT(event_details, \"$.log_type\") =:log_type", [':event_status' => SCHEDULED_EVENT_STATUS, ':event_date' => $currentDate, ':log_type' => 'rule'])->queryAll();
                        if ($scheduledRuleLogsData) {
                            foreach ($scheduledRuleLogsData as $ruleLog) {
                                // --- set timezone as per marketplace
                                $marketplace = $ruleLog['marketplace'];
                                if (in_array($marketplace, ['Mexico', 'Canada', 'USA'])) { // USA Region
                                    \Yii::$app->timeZone = 'US/Central';
                                } elseif (in_array($marketplace, ['India'])) { // India
                                    \Yii::$app->timeZone = 'Asia/Kolkata';
                                } else { // UK Region
                                    \Yii::$app->timeZone = 'UTC';
                                }
                                $currentTimestamp = time();
                                $currentDate = date('Y-m-d', $currentTimestamp);
                                $currentTime = date('H:i', $currentTimestamp);
                                // --- set timezone as per marketplace --- End

                                $ruleEventDetails = Json::decode($ruleLog['event_details']);
                                $ruleId = (isset($ruleEventDetails['rule_id'])) ? $ruleEventDetails['rule_id'] : null;
                                $masterRuleId = (isset($ruleEventDetails['rule_master_id'])) ? $ruleEventDetails['rule_master_id'] : null;
                                $ruleType = (isset($ruleEventDetails['rule_type'])) ? $ruleEventDetails['rule_type'] : null;
                                $scheduledTimestamp = (isset($ruleEventDetails['schedule_timestamp'])) ? $ruleEventDetails['schedule_timestamp'] : null;
                                $userCredentials = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE credential_type = "Advertising-API" and status =1')->queryAll();
                                if (!empty($userCredentials)) {
                                    foreach ($userCredentials as $credential) {
                                        $campaignRules = $dbConnection->createCommand('SELECT * FROM rule_management WHERE rule_status = :rule_status AND id =:rule_id AND master_rule_id =:master_rule_id', [':rule_status' => ACTIVE_RULE_STATUS, ':rule_id' => $ruleId, ':master_rule_id' => $masterRuleId])->queryAll();
                                        if (!empty($campaignRules)) {
                                            foreach ($campaignRules as $campaignRule) {
                                                $campaignRuleId = $campaignRule['id'];
                                                $campaignRuleType = $campaignRule['rule_type'];
                                                $campaignMasterRuleId = $campaignRule['master_rule_id'];
                                                $campaignRuleName = $campaignRule['rule_name'];
                                                $marketplaceId = $campaignRule['marketplace_id'];
                                                $marketplaceName = $campaignRule['marketplace_name'];
                                                $campaignList = (!empty($campaignRule['campaign_list'])) ? Json::decode($campaignRule['campaign_list']) : [];
                                                $previousExecutionTime = $campaignRule['previous_execution_time'];
                                                $nextExecutionTime = $campaignRule['next_execution_time'];
                                                $nextExecutionDate = ($nextExecutionTime) ? date('Y-m-d', $nextExecutionTime) : null;
                                                $createdTime = $campaignRule['created_at'];

                                                if ($scheduledTimestamp && ($currentTimestamp >= $scheduledTimestamp)) {
                                                    $dbConnection->createCommand()->update('system_event_processes', ['event_status' => IN_PROGRESS_EVENT_STATUS, 'updated_at' => time()], ['id' => $ruleLog['id']])->execute();
                                                    /* ----- Check criteria : start -----*/
                                                    $lookBackDateRangeData = $this->campaignRuleHelperObj->getLookBackDateRange($campaignRule, $currentDate);
                                                    $lookBackStartDate = $lookBackDateRangeData['lookBackStartDate'];
                                                    $lookBackEndDate = $lookBackDateRangeData['lookBackEndDate'];
                                                    // Check criteria
                                                    if ($campaignRuleType == BUDGET_RULE_TYPE) {
                                                        $checkCriteriaStatus = $this->checkBudgetRuleCriteriaData($dbConnection, $user, $credential, $campaignRule);
                                                    } else {
                                                        $checkCriteriaStatus = $this->checkCriteriaData($dbConnection, $user, $credential, $campaignRule, $campaignRuleType, $lookBackStartDate, $lookBackEndDate);
                                                    }
                                                    /* ----- Check criteria : end -----*/

                                                    if ($checkCriteriaStatus) {
                                                        $dbConnection->createCommand()->update('system_event_processes', ['event_status' => RULE_APPLIED_EVENT_STATUS, 'updated_at' => time()], ['id' => $ruleLog['id']])->execute();
                                                    } else {
                                                        $dbConnection->createCommand()->update('system_event_processes', ['event_status' => RULE_NOT_APPLIED_EVENT_STATUS, 'updated_at' => time()], ['id' => $ruleLog['id']])->execute();
                                                    }
                                                    sleep(1);
                                                    $nextExecutionTimeData = $this->generateNextExecutionTime($dbConnection, $campaignRule, $scheduledTimestamp);
                                                    if ($nextExecutionTimeData) {
                                                        $nextScheduleTimestamp = (isset($nextExecutionTimeData['schedule_timestamp']) && !empty($nextExecutionTimeData['schedule_timestamp'])) ? $nextExecutionTimeData['schedule_timestamp'] : null;
                                                        if ($nextScheduleTimestamp) {
                                                            $dbConnection->createCommand()->update('rule_management', ['next_execution_time' => $nextScheduleTimestamp, 'updated_at' => time()], 'id = :rule_id', [':rule_id' => $campaignRuleId])->execute();
                                                            $dbConnection->createCommand()->update('master_rule_data', ['next_execution_time' => $nextScheduleTimestamp, 'updated_at' => time()], 'id = :master_rule_id', [':master_rule_id' => $campaignMasterRuleId])->execute();
                                                        } else {
                                                            $consoleMessage = (($checkCriteriaStatus) ? "Rule applied." : "Rule not applied.")." but next scheduled timestamp not found";
                                                            $this->climateObj->climate()->red($consoleMessage);
                                                        }
                                                    } else {
                                                        $consoleMessage = (($checkCriteriaStatus) ? "Rule applied." : "Rule not applied.")." Next scheduled timestamp data not found";
                                                        $this->climateObj->climate()->red($consoleMessage);
                                                    }
                                                } else {
                                                    $consoleMessage = "Rule not applied. scheduled timestamp data not found";
                                                    $this->climateObj->climate()->red($consoleMessage);
                                                }
                                            }
                                        } else {
                                            $consoleMessage = "Rule data not found.";
                                            $this->climateObj->climate()->red($consoleMessage);
                                        }
                                    }
                                } else {
                                    $consoleMessage = "User credentials not found for user: {$user->name}";
                                    $this->climateObj->climate()->red($consoleMessage);
                                }
                            }
                        } else {
                            $consoleMessage = "Scheduled rule event logs not found.";
                            $this->climateObj->climate()->red($consoleMessage);
                        }
                        $dbConnection->close();
                    }
                } catch (\Exception $e) {
                    $cronName = "Create log of campaign Rules: " . $e->getMessage();
                    $this->climateObj->climate()->red($cronName);
                    $this->logHelperObj->userSystemLog($user, 'Something went wrong while create log of campaign rule', 'Error', $e->getCode(), $e);
                }
            }
        } catch (\Exception $e) {
            echo $e->getMessage();
            $this->logHelperObj->adminSystemLog(null, 'Something went wrong while executing campaign rule', 'Error', $e->getCode(), $e);
        }
    }

    /**
     * check criteria for rule
     * @param $dbConnection
     * @param $user
     * @param $credential
     * @param $campaignRule
     * @param $campaignRuleType
     * @param $lookBackStartDate
     * @param $lookBackEndDate
     * @return bool
     * @throws \yii\db\Exception
     */
    protected function checkCriteriaData($dbConnection, $user, $credential, $campaignRule, $campaignRuleType, $lookBackStartDate, $lookBackEndDate)
    {
        try {
            $credentialDetails = Json::decode($credential['credential_details'], true);
            $filteredCampaignList = $campaignNameData = [];
            $campaignRuleId = $campaignRule['id'];
            $campaignMasterRuleId = $campaignRule['master_rule_id'];
            $campaignRuleName = $campaignRule['rule_name'];
            $marketplaceId = $campaignRule['marketplace_id'];
            $marketplaceName = $campaignRule['marketplace_name'];
            $profileId = isset($credentialDetails['profile_id']) ? $credentialDetails['profile_id']: '';
            $campaignList = (!empty($campaignRule['campaign_list'])) ? Json::decode($campaignRule['campaign_list']) : [];
            $campaignIdsArray = array_map('key', $campaignList);
            $campaignIds = array_values($campaignIdsArray);
            $campaignData = $this->getAllCampaignTargetingData($dbConnection, $campaignIds, $lookBackStartDate, $lookBackEndDate);
            $criteriaData = (!empty($campaignRule['criteria'])) ? Json::decode($campaignRule['criteria']) : [];
            $criteriaCount = count($criteriaData);
            /* ----- Check criteria : start -----*/
            $consoleMessage = "Rule: {$campaignRuleName} - Criteria is checking....";
            $this->climateObj->climate()->info($consoleMessage);
            $isRuleApplied = false;
            if ($campaignData) {
                foreach ($campaignData as $campaign) {
                    $campaignId = $campaign['campaign_id'];
                    $campaignName = $campaign['campaign_name'];
                    $targeting = $campaign['targeting'];
                    $isCriteriaSatisfiedArray = [];
                    $campaignNameData[$campaignId] = $campaignName;
                    $this->climateObj->climate()->blue("Checking for Campaign: {$campaignName}, Targeting: {$targeting}");
                    foreach ($criteriaData as $criteria) {
                        $criteriaAttribute = $criteria['attribute'];
                        $criteriaOperator = $criteria['operator'];
                        $criteriaValue = $criteria['value'];
                        $compareCriteriaAttribute = (isset($campaign[$criteriaAttribute])) ? $campaign[$criteriaAttribute] : null; // compare criteria attribute value
                        //$this->climateObj->climate()->info("Compare Criteria: {$compareCriteriaAttribute}");
                        //print_r($campaign);
                        if (!is_null($compareCriteriaAttribute)) {
                            $compareCriteriaResult = false;
                            if (!in_array($criteriaOperator, ['INCLUDES', 'NOT_INCLUDES'])) {
                                //if ($criteriaValue > 0) {
                                if ($criteriaOperator == "=") {
                                    $compareCriteriaString = "{$compareCriteriaAttribute} == {$criteriaValue}";
                                } else {
                                    $compareCriteriaString = "{$compareCriteriaAttribute} {$criteriaOperator} {$criteriaValue}";
                                }
                                $compareCriteriaResult = eval("return $compareCriteriaString;");
                                $this->climateObj->climate()->info("Compare Criteria: {$compareCriteriaString} = $compareCriteriaResult");
                                // }
                            } elseif ($criteriaOperator == "INCLUDES") {
                                $compareCriteriaString = "{$compareCriteriaAttribute} {$criteriaOperator} {$criteriaValue}";
                                $compareCriteriaResult = ($compareCriteriaAttribute == $criteriaValue) ? true : false;
                                $this->climateObj->climate()->info("Compare Criteria: {$compareCriteriaString} = $compareCriteriaResult");
                            } elseif ($criteriaOperator == "NOT_INCLUDES") {
                                $compareCriteriaString = "{$compareCriteriaAttribute} {$criteriaOperator} {$criteriaValue}";
                                $compareCriteriaResult = ($compareCriteriaAttribute != $criteriaValue) ? true : false;
                                $this->climateObj->climate()->info("Compare Criteria: {$compareCriteriaString} = $compareCriteriaResult");
                            }
                            if ($compareCriteriaResult) {
                                $isCriteriaSatisfiedArray[] = 1;
                            }
                        } else {
                            $consoleMessage = "Rule: {$campaignRuleName} - Criteria Attribute: < $criteriaAttribute > is not match due to compare criteria attribute is not found.";
                            $this->climateObj->climate()->yellow($consoleMessage);
                        }
                    }
                    $isCriteriaSatisfiedCount = count($isCriteriaSatisfiedArray);
                    if ($isCriteriaSatisfiedCount == $criteriaCount) { // if all criteria satisfied
                        $filteredCampaignList[$campaignId][$targeting] = $campaign;
                    }
                }
            } else {
                // campaigns are not found
            }
            /* ----- Check criteria : end -----*/
            if ($filteredCampaignList) {
                foreach ($filteredCampaignList as $filteredCampaignId => $targetingData) {
                    if ($campaignRuleType == BID_RULE_TYPE) { // for Bid Rule Type

                        $targetRequestBody = [
                            "campaignIdFilter" => [
                                "include" => [(string)$filteredCampaignId]
                            ]
                        ];
                        $targetingResponseData = $this->amazonAdvertisingObj->getTargetsList($dbConnection, $credential, $targetRequestBody);
                        if (isset($targetingResponseData['totalResults']) && ($targetingResponseData['totalResults'] > 0)) {
                            $targetingDataType = TARGETING_DATA_PRODUCT_N_CATEGORY_TYPE;
                            $fetchedTargetingData = $targetingResponseData['targetingClauses'];
                        } else {
                            $targetingDataType = TARGETING_DATA_KEYWORD_TYPE;
                            $targetingResponseData = $this->amazonAdvertisingObj->getKeywordList($dbConnection, $credential, $targetRequestBody);
                            $fetchedTargetingData = (isset($targetingResponseData['response']['keywords']) && !empty($targetingResponseData['response']['keywords'])) ? $targetingResponseData['response']['keywords'] : [];
                        }
                        $bidChangeType = $campaignRule['bid_change_type'];
                        $bidValue = $campaignRule['bid_value'];
                        $bidValueType = $campaignRule['bid_value_type'];
                        $minBid = $campaignRule['min_bid'];
                        $maxBid = $campaignRule['max_bid'];
                        $maxAffordBid = $campaignRule['max_afford_bid'];

                        if ($fetchedTargetingData) {
                            $isRuleApplied = false;
                            if ($targetingDataType == TARGETING_DATA_KEYWORD_TYPE) { // keywords
                                foreach ($fetchedTargetingData as $targeting) {
                                    $keywordId = $targeting['keywordId'];
                                    $campaignId = $targeting['campaignId'];
                                    $adGroupId = $targeting['adGroupId'];
                                    $keywordText = $targeting['keywordText'];
                                    $matchType = $targeting['matchType'];
                                    $keywordStatus = $targeting['state'];
                                    $oldBid = $targeting['bid'];
                                    $ruleExecutionLogData = [
                                        'rule_id' => $campaignRuleId,
                                        'master_rule_id' => $campaignMasterRuleId,
                                        'rule_name' => $campaignRuleName,
                                        'campaign_id' => $campaignId,
                                        // 'campaign_name' => $campaignName,
                                        'ad_group_id' => $adGroupId,
                                        // 'ad_group_name' => $adGroupName,
                                        'keyword_id' => $keywordId,
                                        'keyword_text' => $keywordText,
                                        'marketplace_id' => $marketplaceId,
                                        'marketplace_name' => $marketplaceName,
                                        //'profile_id' => $profileId,
                                    ];

                                    if($keywordStatus == 'ENABLED') {
                                        $filteredTargetingData = (isset($targetingData[$keywordText]) && !empty($targetingData[$keywordText])) ? $targetingData[$keywordText] : [];
                                        if ($filteredTargetingData) {
                                            $campaignName = $filteredTargetingData['campaign_name'];
                                            $campaignId = $filteredTargetingData['campaign_id'];
                                            $campaignStatus = $filteredTargetingData['campaign_status'];
                                            $adGroupId = $filteredTargetingData['ad_group_id'];
                                            $adGroupName = $filteredTargetingData['ad_group_name'];
                                            //$keywordId = $filteredTargetingData['keyword_id'];
                                            //$keywordText = $filteredTargetingData['keyword'];
                                            $targeting = $filteredTargetingData['targeting'];
                                            $matchType = $filteredTargetingData['match_type'];
                                            $profileId = $filteredTargetingData['profile_id'];
                                            $ruleExecutionLogData['campaign_name'] = $campaignName;
                                            $ruleExecutionLogData['ad_group_name'] = $adGroupName;
                                            $ruleExecutionLogData['profile_id'] = $profileId;

                                            if ($bidValue) {
                                                $newBid = $this->campaignRuleHelperObj->calculateBid($bidChangeType, $bidValueType, $bidValue, $oldBid);
                                                if ($newBid) {
                                                    if (($newBid >= $minBid) && ($newBid <= $maxBid)) {
                                                        // if ($newBid <= $maxAffordBid) {
                                                        $extraText = "";
                                                        if ($maxAffordBid && ($newBid >= $maxAffordBid)) { // if $newBid is greater than $maxAffordBid than set $maxAffordBid as $newBid
                                                            $newBid = $maxAffordBid;
                                                            $extraText = " | New bid: {$newBid} is greater than Max afford bid: {$maxAffordBid}. So, Max afford bid: {$maxAffordBid} is set as new bid.";
                                                        }
                                                        // TODO : create logic to update on amazon

                                                        $updateKeywordTargetingData[] = [
                                                            'keywordId' => $keywordId,
                                                            //'state' => $keywordTargeting['state'],
                                                            'bid' => (float)$newBid,
                                                        ];

                                                        $updateKeywordTargetingRequestBody = ["keywords" => $updateKeywordTargetingData];
                                                        try {
                                                            $updateKeywordResponse = $this->amazonAdvertisingObj->updateKeyword($dbConnection, $credential, $updateKeywordTargetingRequestBody);
                                                            $keywordTargetingResponseSuccessData = (isset($updateKeywordResponse['response']['keywords']['success']) && !empty($updateKeywordResponse['response']['keywords']['success'])) ? $updateKeywordResponse['response']['keywords']['success'] : [];
                                                        } catch (\Exception $e) {
                                                            $keywordTargetingResponseSuccessData = $updateKeywordResponse = [];
                                                            $consoleMessage = "Rule is not applied. Getting error while updating keyword bid. Error:".$e->getMessage();
                                                            $this->climateObj->climate()->yellow($consoleMessage);
                                                            $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage, $e->getTraceAsString());
                                                        }

                                                        if ($keywordTargetingResponseSuccessData) {
                                                            $remarkText = "Bid updated from {$oldBid} to {$newBid}";
                                                            $displayChangeText = "Rule: {$campaignRuleName} applied on Keyword bid ({$matchType}) - {$keywordText} | ".$remarkText." ".$extraText;
                                                            $ruleAppliedLogInsertData = [
                                                                'date' => date('Y-m-d'),
                                                                'rule_id' => $campaignRuleId,
                                                                'master_rule_id' => $campaignMasterRuleId,
                                                                'rule_type' => $campaignRuleType,
                                                                //'advertising_type',
                                                                'campaign_id' => $campaignId,
                                                                'campaign_name' => $campaignName,
                                                                'ad_group_id' => $adGroupId,
                                                                'ad_group_name' => $adGroupName,
                                                                'target_id' => '',
                                                                'keyword_id' => $keywordId,
                                                                'keyword_text' => $keywordText,
                                                                'match_type' => $matchType,
                                                                'old_bid' => $oldBid,
                                                                'new_bid' => $newBid,
                                                                'display_change_text' => $displayChangeText,
                                                                'remark' => $remarkText,
                                                                'status' => 1,
                                                                'marketplace_id' => $marketplaceId,
                                                                'marketplace_name' => $marketplaceName,
                                                                'profile_id' => $profileId,
                                                                'created_at' => time(),
                                                                'updated_at' => time(),
                                                            ];
                                                            $dbConnection->createCommand()->insert('adv_applied_rule_logs', $ruleAppliedLogInsertData)->execute();
                                                            $consoleMessage = "Rule applied. New bid ({$newBid}) is updated.".$extraText;
                                                            $this->climateObj->climate()->green($consoleMessage);
                                                            $ruleExecutionLogData['status'] = 1;
                                                            $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                                            $isRuleApplied = true;
                                                        } else {
                                                            $consoleMessage = "Rule not applied. Something went wrong while Updating Keyword. Error:".Json::encode($updateKeywordResponse);
                                                            $this->climateObj->climate()->yellow($consoleMessage);
                                                            $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                                        }
                                                    } else {
                                                        $consoleMessage = "Rule not applied. New bid ({$newBid}) is not in between min ($minBid) and max ($maxBid) bids.";
                                                        $this->climateObj->climate()->yellow($consoleMessage);
                                                        $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                                    }
                                                } else {
                                                    $consoleMessage = "Rule not applied. New bid ({$newBid}) is empty.";
                                                    $this->climateObj->climate()->yellow($consoleMessage);
                                                    $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                                }
                                            } else {
                                                $consoleMessage = "Rule not applied. Rule bid change type and value are invalid.";
                                                $this->climateObj->climate()->yellow($consoleMessage);
                                                $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                            }
                                        } else {
                                            $consoleMessage = "Skipped!!. Rule not applied. {$keywordText}: Targeting data's criteria not satisfied.";
                                            $this->climateObj->climate()->yellow($consoleMessage);
                                            $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                        }
                                    }
                                }
                                // return $isRuleApplied;
                            } else { // products or categories
                                foreach ($fetchedTargetingData as $targeting) {
                                    $targetId = $targeting['targetId'];
                                    $campaignId = $targeting['campaignId'];
                                    $adGroupId = $targeting['adGroupId'];
                                    $targetStatus = $targeting['state'];
                                    $expressionData = (isset($targeting['expression'])) ? array_shift($targeting['expression']) : [];
                                    $expressionValue = (isset($expressionData['value'])) ? $expressionData['value'] : null;
                                    //$targetingBidType = (strpos(strtolower($expressionType), 'asin') !== false) ? "Product" : "Category";
                                    //$targetingType = (strpos(strtolower($expressionType), 'asin') !== false) ? "asin" : "category";
                                    //$targetingText = ($expressionType) ? "{$targetingType}='{$expressionValue}'" : null;
                                    $oldBid = $targeting['bid'];
                                    $expressionTargetingType = (isset($expressionData['type'])) ? $expressionData['type'] : null;
                                    $expressionTargetingShortType = $this->campaignRuleHelperObj->getAutoCampaignTargetingType($expressionTargetingType);
                                    $expressionType = (isset($targeting['expressionType'])) ? $targeting['expressionType'] : null; // campaign targeting type
                                    $targetingBidType = ($expressionType != AUTO_CAMPAIGN_TYPE) ? ((strpos(strtolower($expressionTargetingType), 'asin') !== false) ? "Product" : "Category") : AUTO_CAMPAIGN_TYPE;
                                    $targetingType = ($expressionType != AUTO_CAMPAIGN_TYPE) ? ((strpos(strtolower($expressionTargetingType), 'asin') !== false) ? "asin" : "category") : null;
                                    $targetingText = ($expressionType != AUTO_CAMPAIGN_TYPE) ? $targetingType.'="'.$expressionValue.'"' : $expressionTargetingShortType;
                                    $matchType = ($expressionType != AUTO_CAMPAIGN_TYPE) ? "TARGETING_EXPRESSION" : "TARGETING_EXPRESSION_PREDEFINED";
                                    //$campaignName = (isset($campaignNameData[$campaignId])) ? $campaignNameData[$campaignId] : null;

                                    $ruleExecutionLogData = [
                                        'rule_id' => $campaignRuleId,
                                        'master_rule_id' => $campaignMasterRuleId,
                                        'rule_name' => $campaignRuleName,
                                        'campaign_id' => $campaignId,
                                        //'campaign_name' => $campaignName,
                                        'ad_group_id' => $adGroupId,
                                        'target_id' => $targetId,
                                        'keyword_text' => $targetingText,
                                        'marketplace_id' => $marketplaceId,
                                        'marketplace_name' => $marketplaceName,
                                        'match_type' => $matchType,
                                        // 'profile_id' => $profileId,
                                    ];

                                    if ($targetStatus == 'ENABLED') {
                                        #print_r($targetingData);
                                        #print_r($expressionTargetingShortType);
                                        //$filteredTargetingData = (isset($targetingData[$expressionTargetingShortType]) && !empty($targetingData[$expressionTargetingShortType])) ? $targetingData[$expressionTargetingShortType] : [];
                                        $filteredTargetingData = (isset($targetingData[$targetingText]) && !empty($targetingData[$targetingText])) ? $targetingData[$targetingText] : [];
                                        if ($filteredTargetingData) {
                                            $campaignName = $filteredTargetingData['campaign_name'];
                                            $campaignId = $filteredTargetingData['campaign_id'];
                                            $campaignStatus = $filteredTargetingData['campaign_status'];
                                            $adGroupId = $filteredTargetingData['ad_group_id'];
                                            $adGroupName = $filteredTargetingData['ad_group_name'];
                                            $keywordId = $filteredTargetingData['keyword_id'];
                                            $keywordText = $filteredTargetingData['keyword'];
                                            $targeting = $filteredTargetingData['targeting'];
                                            $matchType = $filteredTargetingData['match_type'];
                                            $profileId = $filteredTargetingData['profile_id'];

                                            $ruleExecutionLogData['campaign_name'] = $campaignName;
                                            $ruleExecutionLogData['ad_group_name'] = $adGroupName;
                                            $ruleExecutionLogData['profile_id'] = $profileId;

                                            if ($bidValue) {
                                                $newBid = $this->campaignRuleHelperObj->calculateBid($bidChangeType, $bidValueType, $bidValue, $oldBid);
                                                if ($newBid) {
                                                    if (($newBid >= $minBid) && ($newBid <= $maxBid)) {
                                                        $extraText = "";
                                                        if ($maxAffordBid && ($newBid >= $maxAffordBid)) { // if $newBid is greater than $maxAffordBid than set $maxAffordBid as $newBid
                                                            $newBid = $maxAffordBid;
                                                            $extraText = " | New bid: {$newBid} is greater than Max afford bid: {$maxAffordBid}. So, Max afford bid: {$maxAffordBid} is set as new bid.";
                                                        }
                                                        // TODO : create logic to update on amazon

                                                        $targetingRequestData[] = [
                                                            "targetId" => $targetId,
                                                            "bid" => (float)$newBid,
                                                        ];

                                                        $targetingRequestBody = ["targetingClauses" => $targetingRequestData];
                                                        try {
                                                            $updateTargetingResponse = $this->amazonAdvertisingObj->updateTargets($dbConnection, $credential, $targetingRequestBody);
                                                            $updateTargetingSuccessResponseData = (isset($updateTargetingResponse['response']['targetingClauses']['success']) && $updateTargetingResponse['response']['targetingClauses']['success']) ? $updateTargetingResponse['response']['targetingClauses']['success'] : [];
                                                        } catch (\Exception $e) {
                                                            $updateTargetingSuccessResponseData = $updateTargetingResponse = [];
                                                            $consoleMessage = "Rule is not applied. Getting error while updating targeting bid. Error:".$e->getMessage();
                                                            $this->climateObj->climate()->yellow($consoleMessage);
                                                            $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage, $e->getTraceAsString());
                                                        }

                                                        if ($updateTargetingSuccessResponseData) {
                                                            $remarkText = "Bid updated from {$oldBid} to {$newBid}";
                                                            $displayChangeText = "Rule: {$campaignRuleName} applied on {$targetingBidType} target bid - $targetingText | Bid updated from {$oldBid} to {$newBid}"." | {$remarkText}";
                                                            $ruleAppliedLogInsertData = [
                                                                'date' => date('Y-m-d'),
                                                                'rule_id' => $campaignRuleId,
                                                                'master_rule_id' => $campaignMasterRuleId,
                                                                'rule_type' => $campaignRuleType,
                                                                'campaign_id' => $campaignId,
                                                                'campaign_name' => $campaignName,
                                                                'ad_group_id' => $adGroupId,
                                                                'ad_group_name' => $adGroupName,
                                                                'target_id' => $targetId,
                                                                'targeting_expression_type' => $expressionType,
                                                                'targeting_expression_value' => $expressionValue,
                                                                'keyword_text' => $targetingText,
                                                                'old_bid' => $oldBid,
                                                                'new_bid' => $newBid,
                                                                'display_change_text' => $displayChangeText,
                                                                'remark' => $remarkText,
                                                                'status' => 1,
                                                                'marketplace_id' => $marketplaceId,
                                                                'marketplace_name' => $marketplaceName,
                                                                'profile_id' => $profileId,
                                                                'created_at' => time(),
                                                                'updated_at' => time(),
                                                            ];
                                                            $dbConnection->createCommand()->insert('adv_applied_rule_logs', $ruleAppliedLogInsertData)->execute();
                                                            $consoleMessage = "Rule applied. New bid ({$newBid}) is updated.".$extraText;
                                                            $this->climateObj->climate()->green($consoleMessage);
                                                            $ruleExecutionLogData['status'] = 1;
                                                            $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                                            $isRuleApplied = true;
                                                        } else {
                                                            $consoleMessage = "Rule not applied. Something went wrong while Updating Targeting. Error:".Json::encode($updateTargetingResponse);
                                                            $this->climateObj->climate()->yellow($consoleMessage);
                                                            $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                                        }
                                                    } else {
                                                        $consoleMessage = "Rule not applied. New bid ({$newBid}) is not in between min ($minBid) and max ($maxBid) bids.";
                                                        $this->climateObj->climate()->yellow($consoleMessage);
                                                        $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                                    }
                                                } else {
                                                    $consoleMessage = "Rule not applied. New bid ({$newBid}) is empty.";
                                                    $this->climateObj->climate()->yellow($consoleMessage);
                                                    $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                                }
                                            } else {
                                                $consoleMessage = "Rule not applied. Rule bid change type and value are invalid.";
                                                $this->climateObj->climate()->yellow($consoleMessage);
                                                $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                            }
                                        } else {
                                            $consoleMessage = "Skipped!!. Rule not applied. {$targetingText}: Targeting data's criteria not satisfied.";
                                            $this->climateObj->climate()->yellow($consoleMessage);
                                            $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                        }
                                    }
                                }
                                // return $isRuleApplied;
                            }
                        } else {
                            $consoleMessage = "Targeting data is not found.";
                            $this->climateObj->climate()->lightYellow($consoleMessage);
                        }
                        //}
                    }
                }
                //return $isRuleApplied;
            } else {
                $ruleExecutionLogData = [
                    'rule_id' => $campaignRuleId,
                    'master_rule_id' => $campaignMasterRuleId,
                    'rule_name' => $campaignRuleName,
                    'marketplace_id' => $marketplaceId,
                    'marketplace_name' => $marketplaceName,
                    'profile_id' => $profileId,
                ];
                $consoleMessage = "Rule is not applied. Any of Campaign's data did not satisfied the criteria";
                $this->climateObj->climate()->yellow($consoleMessage);
                $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
            }
            return $isRuleApplied;
        } catch (\Exception $e) {
            $this->logHelperObj->userSystemLog($user, 'Rule Execution Log', "Error", $e->getCode(), $e);
            return false;
        }
    }

    /**
     * get all campaign targeting data
     * @param $dbConnection
     * @param $campaignIdList
     * @param $startDate
     * @param $endDate
     * @param null $advertisingType
     * @return array
     */
    protected function getAllCampaignTargetingData($dbConnection, $campaignIdList, $startDate, $endDate, $advertisingType = null)
    {
        try {
            $campaignAllData = [];
            $selectedAdvertisingTypeList = ($advertisingType) ? explode(",", $advertisingType) : null;
            $spData = $sbData = $sbvData = $sdData = [];
            if (($selectedAdvertisingTypeList && in_array("SP", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                $spDataQ = SpTargetingReport::find()
                    ->select([
                        'campaign_name',
                        'campaign_id',
                        'campaign_status',
                        'ad_group_id',
                        'ad_group_name',
                        'keyword_id',
                        'keyword',
                        'keyword_bid',
                        'keyword_type',
                        'match_type',
                        'targeting',
                        'profile_id',
                        'campaign_budget_amount AS campaign_budget_amount',
                        'IFNULL(SUM(impressions), 0) AS impressions',
                        'IFNULL(SUM(clicks), 0) AS clicks',
                        'IFNULL(SUM(units_sold_clicks7d), 0) AS unit_ordered',
                        'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales',
                        'ROUND(IFNULL(SUM(cost), 0), 2) AS spends',
                        'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS cpc', // cost per click
                        'ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) AS ctr', // click through rate
                        'ROUND(IFNULL((SUM(purchases7d)/SUM(impressions)), 0), 2) AS cvr', // conversion_rate
                        'ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) AS roas',
                        'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS acos',
                    ]);
                $spDataQ->andWhere(['campaign_id' => $campaignIdList]);
                $spDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                $spDataQ->groupBy(['targeting']);
                $spDataQ->orderBy(['report_date' => SORT_DESC]);
                $spData = $spDataQ->asArray()->all($dbConnection);
                array_walk($spData, function(&$items) {
                    $items['advertising_type'] = "SP";
                });
            }
            return $spData;
        } catch (\Exception $e) {
            print_r($e->getMessage());
            return [];
        }
    }

    /**
     * generate next execution time
     * @param Connection $dbConnection
     * @param $campaignRuleData
     * @param null $executedTimestamp
     * @return false|mixed|null
     * @throws \Exception
     */
    public function generateNextExecutionTime($dbConnection, $campaignRuleData, $executedTimestamp = null)
    {
        $nextExecutionTime = null;
        $currentTimestamp = ($executedTimestamp) ? $executedTimestamp : time();
        $currentDate = date('Y-m-d', $currentTimestamp);
        $currentTime = date('H:i', $currentTimestamp);
        $campaignRuleId = $campaignRuleData['id'];
        $campaignRuleType = $campaignRuleData['rule_type'];
        $campaignMasterRuleId = $campaignRuleData['master_rule_id'];
        $campaignRuleName = $campaignRuleData['rule_name'];
        $marketplaceId = $campaignRuleData['marketplace_id'];
        $marketplaceName = $campaignRuleData['marketplace_name'];
        if ($campaignRuleType == BUDGET_RULE_TYPE) {
            $frequencyData = (!empty($campaignRuleData['recurrence'])) ? Json::decode($campaignRuleData['recurrence']) : [];
        } else {
            $frequencyData = (!empty($campaignRuleData['frequency'])) ? Json::decode($campaignRuleData['frequency']) : [];
        }
        if ($frequencyData) {
            $eventDetail['rule_id'] = $campaignRuleId;
            $eventDetail['rule_master_id'] = $campaignMasterRuleId;
            $eventDetail['rule_name'] = $campaignRuleName;
            $eventDetail['rule_type'] = $campaignRuleType;
            $eventDetail['rule_status'] = $campaignRuleData['rule_status'];
            $eventDetail['log_type'] = "rule";
            $eventName = ($campaignRuleType == BID_RULE_TYPE) ? BID_RULE_EVENT_TYPE : (($campaignRuleType == BUDGET_RULE_TYPE) ? BUDGET_RULE_EVENT_TYPE : SEARCH_TERM_RULE_EVENT_TYPE);
            $eventType = ucwords(str_replace("_", " ", $campaignRuleType))." Rule";
            $scheduledRuleLogs = $dbConnection->createCommand("SELECT * FROM system_event_processes WHERE event_status = :event_status AND event_date = :event_date AND JSON_EXTRACT(event_details, \"$.rule_type\") =:rule_type AND JSON_EXTRACT(event_details, \"$.schedule_type\") =:schedule_type AND JSON_EXTRACT(event_details, \"$.rule_id\") =:rule_id AND JSON_EXTRACT(event_details, \"$.rule_master_id\") =:rule_master_id", [':event_status' => SCHEDULED_EVENT_STATUS, ':event_date' => $currentDate, ':rule_type' => $campaignRuleType, ':schedule_type' => $frequencyData['type'], ':rule_id' => $campaignRuleId, ':rule_master_id' => $campaignMasterRuleId])->queryAll();
            if ($scheduledRuleLogs) { // If exists than use next execution event details
                foreach ($scheduledRuleLogs as $scheduledRuleLogsData) {
                    $nextExecutionTime = Json::decode($scheduledRuleLogsData['event_details']);
                    break;
                }
            } else { // else create new event logs for future execution
                if ($frequencyData['type'] == 'day') { // "Day" type frequency
                    $frequencyDayData = (isset($frequencyData['day_type']) && !empty($frequencyData['day_type'])) ? $frequencyData['day_type'] : [];
                    if ($frequencyDayData) {
                        $dayInterval = (isset($frequencyDayData['every_days_count']) && !empty($frequencyDayData['every_days_count'])) ? $frequencyDayData['every_days_count'] : null;
                        $timeIntervals = (isset($frequencyDayData['time']) && !empty($frequencyDayData['time'])) ? $frequencyDayData['time'] : [];
                        if ($dayInterval) {
                            foreach ($timeIntervals as $time) {
                                $scheduleDateTime = $currentDate . " " . $time;
                                $scheduleTimestamp = strtotime($scheduleDateTime);
                                if ($scheduleTimestamp > $currentTimestamp) { // If schedule time is less than current time then add event log for today
                                    $eventDetail['schedule_time'] = $scheduleDateTime;
                                    $eventDetail['schedule_timestamp'] = $scheduleTimestamp;
                                    $eventDetail['scheduled_date'] = $currentDate;
                                    $eventDetail['scheduled_time'] = $time;
                                    $eventDetail['schedule_type'] = $frequencyData['type'];

                                    // create rule event log
                                    $this->campaignRuleHelperObj->createRuleEventLog(
                                        $dbConnection,
                                        $campaignRuleId,
                                        $campaignMasterRuleId,
                                        $eventName,
                                        $eventType,
                                        $eventDetail,
                                        $currentDate,
                                        $scheduleTimestamp,
                                        $marketplaceName,
                                        $marketplaceId
                                    );

                                    if (empty($nextExecutionTime)) {
                                        $nextExecutionTime = $eventDetail;
                                    }
                                } else { // else add event log as per schedule time
                                    $scheduleDate = date("Y-m-d", strtotime("+{$dayInterval} days", $currentTimestamp));
                                    $scheduleDateTime = $scheduleDate . " " . $time;
                                    $scheduleTimestamp = strtotime($scheduleDateTime);
                                    $eventDetail['schedule_time'] = $scheduleDateTime;
                                    $eventDetail['schedule_timestamp'] = $scheduleTimestamp;
                                    $eventDetail['schedule_type'] = $frequencyData['type'];
                                    $eventDetail['scheduled_date'] = $scheduleDate;
                                    $eventDetail['scheduled_time'] = $time;
                                    // create rule event log
                                    $this->campaignRuleHelperObj->createRuleEventLog(
                                        $dbConnection,
                                        $campaignRuleId,
                                        $campaignMasterRuleId,
                                        $eventName,
                                        $eventType,
                                        $eventDetail,
                                        $scheduleDate,
                                        $scheduleTimestamp,
                                        $marketplaceName,
                                        $marketplaceId
                                    );
                                }

                                if (empty($nextExecutionTime)) {
                                    $nextExecutionTime = $eventDetail;
                                }
                            }
                        }
                    } else {
                        $this->climateObj->climate()->lightYellow("Day type data not found");
                    }
                } elseif ($frequencyData['type'] == 'week') {
                    $frequencyWeekData = (isset($frequencyData['week_type']) && !empty($frequencyData['week_type'])) ? $frequencyData['week_type'] : [];
                    if ($frequencyWeekData) {
                        foreach ($frequencyWeekData as $weekData) {
                            $scheduleDayName = (isset($weekData['day_name']) && !empty($weekData['day_name'])) ? $weekData['day_name'] : null;
                            $timeIntervals = (isset($weekData['time']) && !empty($weekData['time'])) ? $weekData['time'] : [];
                            $todayDayName = strtolower(date('l', $currentTimestamp));
                            if ($scheduleDayName && $timeIntervals) {
                                if ($todayDayName == $scheduleDayName) { // If today's day name is same as schedule day name
                                    foreach ($timeIntervals as $time) {
                                        $scheduleDate = $currentDate;
                                        $scheduleDateTime = $scheduleDate . " " . $time;
                                        $scheduleTimestamp = strtotime($scheduleDateTime);
                                        $nextExpectedScheduleTimestamp = strtotime("next {$scheduleDayName}");
                                        $nextScheduleDate = date('Y-m-d', $nextExpectedScheduleTimestamp);
                                        $nextScheduleDateTime = $nextScheduleDate . " " . $time;
                                        $nextScheduleTimestamp = strtotime($nextScheduleDateTime);
                                        if ($scheduleTimestamp > $currentTimestamp) { // If schedule time is less than current time then add event log for today
                                            $eventDetail['schedule_time'] = $scheduleDateTime;
                                            $eventDetail['schedule_timestamp'] = $scheduleTimestamp;
                                            $eventDetail['schedule_type'] = $frequencyData['type'];
                                            $eventDetail['scheduled_date'] = $scheduleDate;
                                            $eventDetail['scheduled_time'] = $time;
                                            // create rule event log
                                            $this->campaignRuleHelperObj->createRuleEventLog(
                                                $dbConnection,
                                                $campaignRuleId,
                                                $campaignMasterRuleId,
                                                $eventName,
                                                $eventType,
                                                $eventDetail,
                                                $scheduleDate,
                                                $scheduleTimestamp,
                                                $marketplaceName,
                                                $marketplaceId
                                            );

                                            if (empty($nextExecutionTime)) {
                                                $nextExecutionTime = $eventDetail;
                                            }
                                        }
                                        $eventDetail['schedule_time'] = $nextScheduleDateTime;
                                        $eventDetail['schedule_timestamp'] = $nextScheduleTimestamp;
                                        $eventDetail['schedule_type'] = $frequencyData['type'];
                                        $eventDetail['scheduled_date'] = $nextScheduleDate;
                                        $eventDetail['scheduled_time'] = $time;
                                        // create rule event log
                                        $this->campaignRuleHelperObj->createRuleEventLog(
                                            $dbConnection,
                                            $campaignRuleId,
                                            $campaignMasterRuleId,
                                            $eventName,
                                            $eventType,
                                            $eventDetail,
                                            $nextScheduleDate,
                                            $nextScheduleTimestamp,
                                            $marketplaceName,
                                            $marketplaceId
                                        );

                                        if (empty($nextExecutionTime)) {
                                            $nextExecutionTime = $eventDetail;
                                        }
                                    }
                                } else {
                                    $nextExpectedScheduleTimestamp = strtotime("next {$scheduleDayName}");
                                    $nextScheduleDate = date('Y-m-d', $nextExpectedScheduleTimestamp);
                                    foreach ($timeIntervals as $time) {
                                        $nextScheduleDateTime = $nextScheduleDate . " " . $time;
                                        $nextScheduleTimestamp = strtotime($nextScheduleDateTime);
                                        $eventDetail['schedule_time'] = $nextScheduleDateTime;
                                        $eventDetail['schedule_timestamp'] = $nextScheduleTimestamp;
                                        $eventDetail['schedule_type'] = $frequencyData['type'];
                                        $eventDetail['scheduled_date'] = $nextScheduleDate;
                                        $eventDetail['scheduled_time'] = $time;
                                        // create rule event log
                                        $this->campaignRuleHelperObj->createRuleEventLog(
                                            $dbConnection,
                                            $campaignRuleId,
                                            $campaignMasterRuleId,
                                            $eventName,
                                            $eventType,
                                            $eventDetail,
                                            $nextScheduleDate,
                                            $nextScheduleTimestamp,
                                            $marketplaceName,
                                            $marketplaceId
                                        );

                                        if (empty($nextExecutionTime)) {
                                            $nextExecutionTime = $eventDetail;
                                        }
                                    }
                                }
                            }
                        }
                    } else {
                        $this->climateObj->climate()->lightYellow("Week type data not found");
                    }
                } elseif ($frequencyData['type'] == 'month') {
                    $frequencyMonthData = (isset($frequencyData['month_type']) && !empty($frequencyData['month_type'])) ? $frequencyData['month_type'] : [];
                    if ($frequencyMonthData) {
                        foreach ($frequencyMonthData as $monthData) {
                            $dateNumber = (isset($monthData['date_number']) && !empty($monthData['date_number'])) ? $monthData['date_number'] : null;
                            $timeIntervals = (isset($monthData['time']) && !empty($monthData['time'])) ? $monthData['time'] : [];
                            $todayDateNumber = date('j', $currentTimestamp);
                            if ($dateNumber == $todayDateNumber) {
                                foreach ($timeIntervals as $time) {
                                    $scheduleDate = $currentDate;
                                    $scheduleDateTime = $scheduleDate . " " . $time;
                                    $scheduleTimestamp = strtotime($scheduleDateTime);
                                    $nextExpectedMonthScheduleTimestamp = strtotime(date('Y-m-d', strtotime('+1 month')));
                                    $nextExpectedScheduleTimestamp = strtotime(date('Y-m', $nextExpectedMonthScheduleTimestamp) . "-{$todayDateNumber}");
                                    $nextScheduleDate = date('Y-m-d', $nextExpectedScheduleTimestamp);
                                    $nextScheduleDateTime = $nextScheduleDate . " " . $time;
                                    $nextScheduleTimestamp = strtotime($nextScheduleDateTime);
                                    if ($scheduleTimestamp > $currentTimestamp) { // If schedule time is less than current time then add event log for today
                                        $eventDetail['schedule_time'] = $scheduleDateTime;
                                        $eventDetail['schedule_timestamp'] = $scheduleTimestamp;
                                        $eventDetail['schedule_type'] = $frequencyData['type'];
                                        $eventDetail['scheduled_date'] = $scheduleDate;
                                        $eventDetail['scheduled_time'] = $time;
                                        // create rule event log
                                        $this->campaignRuleHelperObj->createRuleEventLog(
                                            $dbConnection,
                                            $campaignRuleId,
                                            $campaignMasterRuleId,
                                            $eventName,
                                            $eventType,
                                            $eventDetail,
                                            $nextScheduleDate,
                                            $nextScheduleTimestamp,
                                            $marketplaceName,
                                            $marketplaceId
                                        );

                                        if (empty($nextExecutionTime)) {
                                            $nextExecutionTime = $eventDetail;
                                        }
                                    }
                                    $eventDetail['schedule_time'] = $nextScheduleDateTime;
                                    $eventDetail['schedule_timestamp'] = $nextScheduleTimestamp;
                                    $eventDetail['schedule_type'] = $frequencyData['type'];
                                    $eventDetail['scheduled_date'] = $nextScheduleDate;
                                    $eventDetail['scheduled_time'] = $time;

                                    // create rule event log
                                    $this->campaignRuleHelperObj->createRuleEventLog(
                                        $dbConnection,
                                        $campaignRuleId,
                                        $campaignMasterRuleId,
                                        $eventName,
                                        $eventType,
                                        $eventDetail,
                                        $nextScheduleDate,
                                        $nextScheduleTimestamp,
                                        $marketplaceName,
                                        $marketplaceId
                                    );

                                    if (empty($nextExecutionTime)) {
                                        $nextExecutionTime = $eventDetail;
                                    }
                                }
                            } else {
                                $nextExpectedMonthScheduleTimestamp = strtotime(date('Y-m-d', strtotime('+1 month')));
                                $nextExpectedScheduleTimestamp = strtotime(date('Y-m', $nextExpectedMonthScheduleTimestamp) . "-{$dateNumber}");
                                $nextScheduleDate = date('Y-m-d', $nextExpectedScheduleTimestamp);
                                foreach ($timeIntervals as $time) {
                                    $nextScheduleDateTime = $nextScheduleDate . " " . $time;
                                    $nextScheduleTimestamp = strtotime($nextScheduleDateTime);
                                    $eventDetail['schedule_time'] = $nextScheduleDateTime;
                                    $eventDetail['schedule_timestamp'] = $nextScheduleTimestamp;
                                    $eventDetail['schedule_type'] = $frequencyData['type'];
                                    $eventDetail['scheduled_date'] = $nextScheduleDate;
                                    $eventDetail['scheduled_time'] = $time;
                                    // create rule event log
                                    $this->campaignRuleHelperObj->createRuleEventLog(
                                        $dbConnection,
                                        $campaignRuleId,
                                        $campaignMasterRuleId,
                                        $eventName,
                                        $eventType,
                                        $eventDetail,
                                        $nextScheduleDate,
                                        $nextScheduleTimestamp,
                                        $marketplaceName,
                                        $marketplaceId
                                    );

                                    if (empty($nextExecutionTime)) {
                                        $nextExecutionTime = $eventDetail;
                                    }
                                }
                            }
                        }
                    } else {
                        $this->climateObj->climate()->lightYellow("Month type data not found");
                    }
                } else {
                    $this->climateObj->climate()->yellow("Invalid frequency type.");
                }
            }
        } else {
            $this->climateObj->climate()->error("Frequency data not found.");
        }
        return $nextExecutionTime;
    }

    /**
     * check budget rule crieria
     * @param $dbConnection
     * @param $user
     * @param $credential
     * @param $campaignRule
     * @return bool
     */
    protected function checkBudgetRuleCriteriaData($dbConnection, $user, $credential, $campaignRule)
    {
        try {
            $credentialDetails = Json::decode($credential['credential_details'], true);
            $budgetRuleType = $campaignRule['budget_rule_type'];
            $budgetDateRangeData = $campaignRule['budget_date_range'];
            $budgetDateRangeDataArray = Json::decode($budgetDateRangeData);
            $startDate = (isset($budgetDateRangeDataArray['start_date']) && !empty($budgetDateRangeDataArray['start_date'])) ? $budgetDateRangeDataArray['start_date'] : null;
            $endDate = (isset($budgetDateRangeDataArray['end_date']) && !empty($budgetDateRangeDataArray['end_date'])) ? $budgetDateRangeDataArray['end_date'] : null;
            $startDateInTime = strtotime($startDate);
            $endDateInTime = strtotime($endDate);
            $currentDateInTime = time();
            $marketplaceId = $campaignRule['marketplace_id'];
            $marketplaceName = $campaignRule['marketplace_name'];
            $campaignRuleName = $campaignRule['rule_name'];
            $profileId = isset($credentialDetails['profile_id']) ? $credentialDetails['profile_id'] :'';
            $campaignRuleId = $campaignRule['id'];
            $campaignMasterRuleId = $campaignRule['master_rule_id'];
            $campaignList = (!empty($campaignRule['campaign_list'])) ? Json::decode($campaignRule['campaign_list']) : [];
            $filteredCampaignList = [];
            $ruleExecutionLogData = [
                'rule_id' => $campaignRuleId,
                'master_rule_id' => $campaignMasterRuleId,
                'rule_name' => $campaignRuleName,
                'marketplace_id' => $marketplaceId,
                'marketplace_name' => $marketplaceName,
            ];
            $isRuleApplied = false;
            if ($budgetRuleType == PERFORMANCE_BUDGET_RULE_TYPE) { // PERFORMANCE type
                $campaignIdsArray = array_map('key', $campaignList);
                $campaignIds = array_values($campaignIdsArray);
                $lookBackStartDate = date("Y-m-d", strtotime("-7 days"));
                $lookBackEndDate = date("Y-m-d");
                $campaignData = $this->getAllCampaignTargetingData($dbConnection, $campaignIds, $lookBackStartDate, $lookBackEndDate);
                $criteriaData = (!empty($campaignRule['criteria'])) ? Json::decode($campaignRule['criteria']) : [];
                if (($currentDateInTime >= $startDateInTime) && ($currentDateInTime <= $endDateInTime)) {
                    if ($criteriaData) {
                        foreach ($campaignData as $campaign) {
                            $campaignId = $campaign['campaign_id'];
                            foreach ($criteriaData as $criteria) {
                                $criteriaAttribute = $criteria['attribute'];
                                $criteriaOperator = $criteria['operator'];
                                $criteriaValue = $criteria['value'];
                                $compareCriteriaAttribute = (isset($campaign[$criteriaAttribute])) ? $campaign[$criteriaAttribute] : null;
                                if ($compareCriteriaAttribute) {
                                    $compareCriteriaString = "{$compareCriteriaAttribute} {$criteriaOperator} {$criteriaValue}";
                                    $compareCriteriaResult = eval("return $compareCriteriaString;");
                                    if ($compareCriteriaResult) {
                                        $filteredCampaignList[$campaignId] = $campaign;
                                        //$newBid = $this->campaignRuleHelperObj->calculateBid($bidChangeType, $bidValueType, $bidValue, $oldBid);
                                        // fetch campaign data and update budget
                                    }
                                }
                            }
                        }
                        if ($filteredCampaignList) {
                            foreach ($filteredCampaignList as $campaignId => $filteredCampaignData) {
                                $campaignData = [
                                    'campaignIdFilter' => [
                                        'include' => [(string)$campaignId]
                                    ]
                                ];
                                $campaignResponse = $this->amazonAdvertisingObj->getCampaignList($dbConnection, $credential, $campaignData);
                                if (isset($campaignResponse['status']) && !empty($campaignResponse['status'])) {
                                    $campaignResponseData = (isset($campaignResponse['response']['campaigns'][0]) && !empty($campaignResponse['response']['campaigns'][0])) ? $campaignResponse['response']['campaigns'][0] : [];
                                    if ($campaignResponseData) {
                                        $campaignName = $campaignResponseData['name'];
                                        $oldBudget = (isset($campaignResponseData['budget']['budget'])) ? $campaignResponseData['budget']['budget'] : 0;
                                        $newBudget = $this->campaignRuleHelperObj->calculateBudget($campaignRule, $oldBudget);

                                        // TODO: update campaign budget on amazon logic
                                        $updateCampaignData[] = [
                                            'campaignId' => (string)$campaignId,
                                            'budget' => [
                                                'budgetType' => 'DAILY',
                                                'budget' => (float)$newBudget
                                            ]
                                        ];

                                        $updateCampaignBody = ['campaigns' => $updateCampaignData];
                                        $response = $this->amazonAdvertisingObj->updateCampaign($dbConnection, $credential, $updateCampaignBody);
                                        if (isset($response['status']) && $response['status']) {
                                            $remarkText = "Budget updated from {$oldBudget} to {$newBudget}";
                                            $displayChangeText = "Rule: {$campaignRuleName} applied on Campaign: '{$campaignName}' ({$campaignId}) | " . $remarkText;
                                            $ruleAppliedLogInsertData = [
                                                'date' => date('Y-m-d'),
                                                'rule_id' => $campaignRule['id'],
                                                'master_rule_id' => $campaignRule['master_rule_id'],
                                                'rule_type' => $campaignRule['rule_type'],
                                                'campaign_id' => $campaignId,
                                                'campaign_name' => $campaignName,
                                                'old_budget' => $oldBudget,
                                                'new_budget' => $newBudget,
                                                'display_change_text' => $displayChangeText,
                                                'remark' => $remarkText,
                                                'status' => 1,
                                                'marketplace_id' => $marketplaceId,
                                                'marketplace_name' => $marketplaceName,
                                                'profile_id' => $profileId,
                                                'created_at' => time(),
                                                'updated_at' => time(),
                                            ];
                                            $dbConnection->createCommand()->insert('adv_applied_rule_logs', $ruleAppliedLogInsertData)->execute();
                                            $consoleMessage = "Rule {$campaignRuleName} applied. New budget ({$newBudget}) is updated.";
                                            $this->climateObj->climate()->green($consoleMessage);
                                            $ruleExecutionLogData['status'] = 1;
                                            $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                            $isRuleApplied = true;
                                        } else {
                                            $consoleMessage = "Rule not applied. Campaign data not updated. Error:" . Json::encode($response);
                                            $this->climateObj->climate()->yellow($consoleMessage);
                                            $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                        }
                                        //return true;
                                    } else {
                                        $consoleMessage = "Rule not applied. Campaign data not found. Error:" . Json::encode($campaignResponseData);
                                        $this->climateObj->climate()->yellow($consoleMessage);
                                        $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                    }
                                } else {
                                    $consoleMessage = "Rule not applied. Campaign data not fetched from amazon. Error:" . Json::encode($campaignResponse);
                                    $this->climateObj->climate()->yellow($consoleMessage);
                                    $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                }
                                sleep(1);
                            }
                        }  else {
                            $ruleExecutionLogData = [
                                'rule_id' => $campaignRuleId,
                                'master_rule_id' => $campaignMasterRuleId,
                                'rule_name' => $campaignRuleName,
                                'marketplace_id' => $marketplaceId,
                                'marketplace_name' => $marketplaceName,
                                'profile_id' => $profileId,
                            ];
                            $consoleMessage = "Rule is not applied. Any of Campaign's data did not satisfied the criteria";
                            $this->climateObj->climate()->yellow($consoleMessage);
                            $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                        }
                    } else {
                        $consoleMessage = "Rule not applied. Rule criteria is not found.";
                        $this->climateObj->climate()->yellow($consoleMessage);
                        $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                    }
                } else {
                    $consoleMessage = "Rule not applied. Rule start date or end date is not satisfied.";
                    $this->climateObj->climate()->yellow($consoleMessage);
                    $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                }
            } else { // SCHEDULE type
                if (($currentDateInTime >= $startDateInTime) && ($currentDateInTime <= $endDateInTime)) {
                    $campaignIdsArray = array_map('key', $campaignList);
                    $campaignIds = array_values($campaignIdsArray);
                    foreach ($campaignIds as $campaignId) {
                        $campaignData = [
                            'campaignIdFilter' => [
                                'include' => [(string)$campaignId]
                            ]
                        ];
                        $campaignResponse = $this->amazonAdvertisingObj->getCampaignList($dbConnection, $credential, $campaignData);
                        if (isset($campaignResponse['status']) && !empty($campaignResponse['status'])) {
                            $campaignResponseData = (isset($campaignResponse['response']['campaigns'][0]) && !empty($campaignResponse['response']['campaigns'][0])) ? $campaignResponse['response']['campaigns'][0] : [];
                            if ($campaignResponseData) {
                                $campaignName = $campaignResponseData['name'];
                                $oldBudget = (isset($campaignResponseData['budget']['budget'])) ? $campaignResponseData['budget']['budget'] : 0;
                                $newBudget = $this->campaignRuleHelperObj->calculateBudget($campaignRule, $oldBudget);

                                // TODO: update campaign budget on amazon logic
                                $updateCampaignData[] = [
                                    'campaignId' => (string)$campaignId,
                                    'budget' => [
                                        'budgetType' => 'DAILY',
                                        'budget' => (float)$newBudget
                                    ]
                                ];
                                $updateCampaignBody = ['campaigns' => $updateCampaignData];
                                $response = $this->amazonAdvertisingObj->updateCampaign($dbConnection, $credential, $updateCampaignBody);
                                if (isset($response['status']) && $response['status']) {
                                    $displayChangeText = "Rule: {$campaignRuleName} applied on Campaign: '{$campaignName}' ({$campaignId}) | Budget updated from {$oldBudget} to {$newBudget}";
                                    $ruleAppliedLogInsertData = [
                                        'date' => date('Y-m-d'),
                                        'rule_id' => $campaignRule['id'],
                                        'master_rule_id' => $campaignRule['master_rule_id'],
                                        'rule_type' => $campaignRule['rule_type'],
                                        'campaign_id' => $campaignId,
                                        'campaign_name' => $campaignName,
                                        'old_budget' => $oldBudget,
                                        'new_budget' => $newBudget,
                                        'display_change_text' => $displayChangeText,
                                        // 'remark' => $displayChangeText,
                                        'status' => 1,
                                        'marketplace_id' => $marketplaceId,
                                        'marketplace_name' => $marketplaceName,
                                        'created_at' => time(),
                                        'updated_at' => time(),
                                    ];
                                    $dbConnection->createCommand()->insert('adv_applied_rule_logs', $ruleAppliedLogInsertData)->execute();
                                    $consoleMessage = "Rule {$campaignRuleName} applied. New budget ({$newBudget}) is updated.";
                                    $this->climateObj->climate()->green($consoleMessage);
                                    $ruleExecutionLogData['status'] = 1;
                                    $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                    $isRuleApplied = true;
                                } else {
                                    $consoleMessage = "Rule not applied. Campaign data not updated. Error:" . Json::encode($response);
                                    $this->climateObj->climate()->yellow($consoleMessage);
                                    $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                                }
                            } else {
                                $consoleMessage = "Rule not applied. Campaign data not found. Error:" . Json::encode($campaignResponseData);
                                $this->climateObj->climate()->yellow($consoleMessage);
                                $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                            }
                        } else {
                            $consoleMessage = "Rule not applied. Campaign data not fetched from amazon. Error:" . Json::encode($campaignResponse);
                            $this->climateObj->climate()->yellow($consoleMessage);
                            $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                        }
                    }
                } else {
                    $consoleMessage = "Rule not applied. Rule start date or end date is not satisfied.";
                    $this->climateObj->climate()->yellow($consoleMessage);
                    $this->logHelperObj->ruleExecutionLog($user, $ruleExecutionLogData, $consoleMessage);
                }
            }
            return $isRuleApplied;
        } catch (\Exception $e) {
            // TODO
            echo $e->getMessage();
            return false;
        }
    }

    /**
     * create rule logs
     * @param null $id
     * @param null $masterRuleId
     * @param null $ruleId
     */
    public function actionCreateRuleLogs($id = null, $masterRuleId = null)
    {
        try {
            $userData = User::find()
                ->andFilterWhere(['id' => $id])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
                ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
                ->andWhere(['deleted_at' => null])
                ->all();
            foreach ($userData as $user) {
                try {
                    if ($user && $user->db_name) {
                        $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                        $dbConnection->open();

                        $latestCampaignMasterRules = $dbConnection->createCommand('SELECT * FROM master_rule_data WHERE rule_status = :rule_status AND id = :master_rule_id AND deleted_at IS NULL ', [':rule_status' => ACTIVE_RULE_STATUS, ':master_rule_id' => $masterRuleId])->queryOne();
                        if(!empty($latestCampaignMasterRules) && $latestCampaignMasterRules['schedule_week_day_index'] == 0) {
                            $campaignMasterRuleId = $latestCampaignMasterRules['id'];
                            $scheduleType = $latestCampaignMasterRules['schedule_type'];
                            $scheduleDay = $latestCampaignMasterRules['schedule_day'];
                            $scheduleDayName = $latestCampaignMasterRules['schedule_day_name'];
                            $scheduleWeekDays = $latestCampaignMasterRules['schedule_week_days'];
                            $scheduleWeekDayIndex = $latestCampaignMasterRules['schedule_week_day_index'];
                            if($scheduleType == "custom_schedule") {
                                if($scheduleDayName == "weeks" && !empty($scheduleWeekDays)) {
                                    $scheduleWeekDays = Json::decode($scheduleWeekDays, true);
                                    $nextDayName = null;
                                    if(!empty($scheduleWeekDays[$scheduleWeekDayIndex])) {
                                        $nextDayName = $scheduleWeekDays[$scheduleWeekDayIndex];
                                        $scheduleWeekDayIndex = $scheduleWeekDayIndex + 1;
                                        $nextDate = date('Y-m-d', strtotime($nextDayName." +0 days"));
                                        $updateMasterRuleData['next_execution_time'] = strtotime($nextDate);
                                        $updateMasterRuleData['schedule_week_day_index'] = $scheduleWeekDayIndex;
                                        $dbConnection->createCommand()->update('master_rule_data', $updateMasterRuleData, ['id' => $campaignMasterRuleId])->execute();
                                    }
                                }
                            }
                        }

                        $campaignMasterRules = $dbConnection->createCommand('SELECT * FROM master_rule_data WHERE rule_status = :rule_status AND deleted_at IS NULL ', [':rule_status' => ACTIVE_RULE_STATUS])->queryAll();
                        if(!empty($campaignMasterRules)) {
                            foreach ($campaignMasterRules as $campaignMasterRule) {
                                $campaignMasterRuleId = $campaignMasterRule['id'];
                                $marketplaceId = $campaignMasterRule['marketplace_id'];
                                $marketplaceName = $campaignMasterRule['marketplace_name'];
                                $scheduleType = $campaignMasterRule['schedule_type'];
                                $scheduleDay = $campaignMasterRule['schedule_day'];
                                $scheduleDayName = $campaignMasterRule['schedule_day_name'];
                                $scheduleWeekDays = $campaignMasterRule['schedule_week_days'];
                                $scheduleWeekDayIndex = $campaignMasterRule['schedule_week_day_index'];
                                $nextExecutionTime = (!empty($campaignMasterRule['next_execution_time'])) ? $campaignMasterRule['next_execution_time'] : time();
                                $currentDate = date('Y-m-d', $nextExecutionTime);
                                if(date('Y-m-d') == $currentDate) {
                                    $campaignRules = $dbConnection->createCommand('SELECT * FROM rule_management WHERE rule_status = :rule_status AND master_rule_id = :master_rule_id AND deleted_at IS NULL ', [':rule_status' => ACTIVE_RULE_STATUS, ':master_rule_id' => $campaignMasterRuleId])->queryAll();
                                    if(!empty($campaignRules)) {
                                        foreach ($campaignRules as $campaignRule) {
                                            $campaignRuleId = $campaignRule['id'];
                                            $campaignRuleType = $campaignRule['rule_type'];
                                            $campaignRuleName = $campaignRule['rule_name'];
                                            $eventName = "Rule Execution";
                                            $eventType = ucwords(str_replace("_", " ", $campaignRuleType))." Rule";
                                            $eventDetail['rule_id'] = $campaignRuleId;
                                            $eventDetail['rule_master_id'] = $campaignMasterRuleId;
                                            $eventDetail['rule_name'] = $campaignRuleName;
                                            $eventDetail['rule_type'] = $campaignRuleType;
                                            $eventDetail['rule_status'] = $campaignRule['rule_status'];
                                            $eventDetail['log_type'] = "rule";

                                            // create rule event log
                                            $this->campaignRuleHelperObj->createRuleEventLog(
                                                $dbConnection,
                                                $campaignRuleId,
                                                $campaignMasterRuleId,
                                                $eventName,
                                                $eventType,
                                                $eventDetail,
                                                $currentDate,
                                                null,
                                                $marketplaceName,
                                                $marketplaceId
                                            );
                                        }
                                    }

                                    $nextDate = null;
                                    if(empty($scheduleDay)) {
                                        $scheduleDay = 1;
                                    }
                                    if($scheduleType == "daily") {
                                        $nextDate = date("Y-m-d", strtotime("+".$scheduleDay." days", strtotime($currentDate)));
                                    }
                                    if($scheduleType == "custom_schedule") {
                                        if($scheduleDayName == "days") {
                                            $nextDate = date("Y-m-d", strtotime("+".$scheduleDay." days", strtotime($currentDate)));
                                        }
                                        if($scheduleDayName == "weeks" && !empty($scheduleWeekDays)) {
                                            $scheduleWeekDays = Json::decode($scheduleWeekDays, true);
                                            $nextDayName = null;
                                            if(!empty($scheduleWeekDays[$scheduleWeekDayIndex])) {
                                                $nextDayName = $scheduleWeekDays[$scheduleWeekDayIndex];
                                                $scheduleWeekDayIndex = $scheduleWeekDayIndex + 1;
                                                $nextDate = date('Y-m-d', strtotime($nextDayName." +0 days"));
                                            } else {
                                                $nextDayName = $scheduleWeekDays[0];
                                                $scheduleWeekDayIndex = 1;
                                                $nextDate = date("Y-m-d", strtotime("+".$scheduleDay." weeks", strtotime($currentDate)));
                                                $nextDate = date('Y-m-d', strtotime($nextDayName." +0 days", strtotime($nextDate)));
                                            }
                                        }
                                    }
                                    $updateMasterRuleData['next_execution_time'] = strtotime($nextDate);
                                    $updateMasterRuleData['schedule_week_day_index'] = $scheduleWeekDayIndex;
                                    $dbConnection->createCommand()->update('master_rule_data', $updateMasterRuleData, ['id' => $campaignMasterRuleId])->execute();

                                }
                            }
                        }
                        $dbConnection->close();
                        $this->climateObj->climate()->green("Done!!");
                    }
                } catch(\Exception $e) {
                    $this->climateObj->climate()->red($e->getMessage());
                    $this->logHelperObj->userSystemLog($user, 'Something went wrong while create advertising campaign rule', 'Error', $e->getCode(), $e);
                }
            }
        } catch(\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $this->logHelperObj->userSystemLog($user, 'Something went wrong while create advertising campaign rule', 'Error', $e->getCode(), $e);
        }
    }


}