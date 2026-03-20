<?php

namespace app\modules\report\commands;

use app\components\AwsHelper;
use app\components\ClimateHelper;
use app\components\DateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\MarketplaceHelper;
use app\components\ReportHelper;
use app\models\SystemEventProcesses;
use app\models\User;
use app\models\UserCredentials;
use yii\console\Controller;
use yii\db\Connection;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;


class LogController extends Controller
{
    public $reportHelperObj, $climateObj, $logHelperObj, $dbHelperObj, $awsHelperObj, $marketplaceHelperObj, $dateHelperObj;

    public function __construct($id, $module, $config = [])
    {
        $this->reportHelperObj = new ReportHelper();
        $this->climateObj = new ClimateHelper();
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        $this->awsHelperObj = (new AwsHelper());
        $this->marketplaceHelperObj = (new MarketplaceHelper());
        $this->dateHelperObj = (new DateHelper());
        parent::__construct($id, $module, $config);
    }

    public function actionInsertPreviousDaysLog($id = null, $marketplaceId = null, $region =null)
    {
        $userData = $this->getUserData($id);
        foreach ($userData as $user) {
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $userName = $user->name;
                    $dbConnection->open();
                    $userDataScheduler = $dbConnection->createCommand('SELECT * FROM user_data_scheduler WHERE status=:status AND (event_process_type=:event_process_type OR event_process_type ="FINANCES_API") AND marketplace_id=:marketplace_id', [':status' => 1, ':event_process_type' => 'SP_API', ':marketplace_id' => $marketplaceId])->queryAll();
                    if (!empty($userDataScheduler)) {
                        foreach ($userDataScheduler as $schedule) {
                            $previousDays = $schedule['previous_days'];
                            $schedulerId = $schedule['id'];
                            $reportName = $schedule['event_name'];
                            if (!empty($previousDays) && $previousDays > 0) {
                                $logDataArray = [];
                                $endDate = date("Y-m-d", strtotime('-1 day', time()));
                                $subtractDays = ($schedule['previous_days'] > 1) ? ($schedule['previous_days'] - 1) : 1;
                                $startDate = date('Y-m-d', strtotime('-' . $subtractDays . ' days', strtotime($endDate)));
                                $dateRange = DateHelper::getDateRange($startDate, $endDate);
                                foreach ($dateRange as $date) {
                                    if ($reportName == 'Financial API') {
                                        $startDateTime = $date . " 00:00:00";
                                        $endDateTime = $date . " 23:59:59";
                                    } else {
                                        $startDateTime = $date . " 00:00:00";
                                        $endDateTime = $date . " 23:59:59";
                                    }

                                    $priority = SystemEventProcesses::LOW_PRIORITY;
                                    $logData = $this->createLogData($schedule, $startDateTime, $endDateTime, $priority, null);
                                    $logDataArray [] = $logData;
                                }
                                $dataColumns = array_keys($logDataArray[0]);
                                $dataValues = [];
                                foreach ($logDataArray as $logValue) {
                                    $dataValues [] = array_values($logValue);
                                }
                                $dbConnection->createCommand()->batchInsert('system_event_processes', $dataColumns, $dataValues)->execute();
                            } else {
                                $date = date('Y-m-d');
                                if ($reportName == 'Financial API') {
                                    $startDateTime = $date . " 00:00:00";
                                    $endDateTime = $date . " 23:59:59";
                                } else {
                                    $startDateTime = $date . " 00:00:00";
                                    $endDateTime = $date . " 23:59:59";
                                }
                                $priority = SystemEventProcesses::HIGH_PRIORITY;
                                $logData = $this->createLogData($schedule, $startDateTime, $endDateTime, $priority, null);
                                $dbConnection->createCommand()->insert('system_event_processes', $logData)->execute();
                            }

                            $updateData = ['previous_status' => 'DONE', 'updated_at' => time()];
                            $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();
                            $message = $reportName . " create report log is saved successfully for User {$userName}. | ";
                            $this->climateObj->climate()->green($message);
                            sleep(2);

                        }
                    }
                    $dbConnection->close();
                }
            } catch (\Exception $e) {
                $cronName = "Something went wrong while created previous days sp-api report log " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                $this->logHelperObj->userSystemLog($user, 'Something went wrong while created previous days sp-api report log', 'Error', $e->getCode(), $e);
            }
        }
    }

    public function actionCreateReportLog($id = null, $marketplaceId = null)
    {
        $user = User::findOne($id);
        try {
            if ($user && $user->db_name) {
                $userName = $user->name;
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $dbConnection->open();
                if($marketplaceId) {
                    $userDataScheduler = $dbConnection->createCommand("SELECT * FROM user_data_scheduler WHERE status=:status AND (event_process_type=:event_process_type OR event_process_type ='FINANCES_API' OR event_process_type ='SHIPMENT_API') AND update_daily_status = 'PENDING' AND marketplace_id=:marketplace_id ", [':status' => 1, ':event_process_type' => 'SP_API', ':marketplace_id' => $marketplaceId])->queryAll();
                } else {
                    $userDataScheduler = $dbConnection->createCommand("SELECT * FROM user_data_scheduler WHERE status=:status AND (event_process_type=:event_process_type OR event_process_type ='FINANCES_API' OR event_process_type ='SHIPMENT_API') AND update_daily_status = 'PENDING' ", [':status' => 1, ':event_process_type' => 'SP_API'])->queryAll();
                }
                if (!empty($userDataScheduler)) {
                    foreach ($userDataScheduler as $schedule) {
                        $updateDailyDays = $schedule['update_daily_days'];
                        $schedulerId = $schedule['id'];
                        $reportName = $schedule['event_name'];
                        $dailyFrequencySlots = $schedule['daily_frequency_slots'];
                        $marketplaceId = $schedule['marketplace_id'];
                        $reportType = $schedule['event_type'];
                        $groupByDays = $schedule['groupby_days'];
                        if($reportType == "Financial API") {
                            $reportType = "Financial API";
                        } else if($reportType == "Shipment API") {
                            $reportType = "Shipment API";
                        } else {
                            $reportType = "SP API Report";
                        }
                        $frequencyStatus = $schedule['frequency_status'];
                        $dailyFrequencySlots = $schedule['daily_frequency_slots'];
                        $frequencySlots = json_decode($dailyFrequencySlots, 1);
                        $currentDayHrFrequency = $schedule['current_day_hr_frequency'];
                        $currentDayDelayHrFrequency = $schedule['current_day_delay_hr_frequency'];
                        $lastExecutionTime = $schedule['last_execution_time'];
                        $delayHrTime = date('H:i', strtotime("+{$currentDayDelayHrFrequency} hour", strtotime(INSERT_REPORT_START_TIME)));
                        $currentDate = date('Y-m-d');
                        $timezone = $this->marketplaceHelperObj->getTimezoneWordByMarketplaceId($marketplaceId);
                        $currentTimezoneDateTime = $this->dateHelperObj->convertTimeZone($currentDate, $timezone);
                        $currentTimezoneDate = date('Y-m-d', strtotime($currentTimezoneDateTime));
                        $currentTimezoneTime = date('H:i', strtotime($currentTimezoneDateTime));
                        if (!empty($updateDailyDays) && $updateDailyDays > 0) {
                            if ($currentTimezoneTime >= $delayHrTime && $currentTimezoneTime < SCHEDULE_STATUS_START_TIME) {

                                $pendingReportList = $dbConnection->createCommand("SELECT * FROM system_event_processes WHERE event_date >= '{$currentTimezoneDate}' AND event_date <= '{$currentTimezoneDate}' AND event_name = '{$reportName}' AND event_type = '{$reportType}' AND event_status = 'PENDING' AND marketplace_id = '{$marketplaceId}'  ")->queryAll();
                                if(!empty($pendingReportList)) {
                                    continue;
                                }

                                $logDataArray = [];
                                $endDate = date("Y-m-d", strtotime('-1 day', time()));
                                $subtractDays = ($schedule['update_daily_days'] > 1) ? ($schedule['update_daily_days'] - 1) : 1;
                                $today = date('D');
                                if ($today == 'Sun' && ($reportName == 'Financial API' || $reportName == 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL')) {
                                    $subtractDays = 30;
                                }
                                $startDate = date('Y-m-d', strtotime('-' . $subtractDays . ' days', strtotime($endDate)));
                                $dateRange = DateHelper::getDateRange($startDate, $endDate);
                                if (!empty($frequencySlots) && $frequencyStatus == "PENDING") {
                                    foreach ($dateRange as $date) {
                                        if ($reportName == 'Financial API') {
                                            $startDateTime = $date . " 00:00:00";
                                            $endDateTime = $date . " 23:59:59";
                                        } else {
                                            $startDateTime = $date . " 00:00:00";
                                            $endDateTime = $date . " 23:59:59";
                                        }
                                        $priority = SystemEventProcesses::MEDIUM_PRIORITY;
                                        $logData = $this->createLogData($schedule, $startDateTime, $endDateTime, $priority, null);
                                        $logDataArray[] = $logData;
                                    }
                                    $dataColumns = array_keys($logDataArray[0]);
                                    $dataValues = [];
                                    foreach ($logDataArray as $logValue) {
                                        $dataValues[] = array_values($logValue);
                                    }
                                    $dbConnection->createCommand()->batchInsert('system_event_processes', $dataColumns, $dataValues)->execute();
                                    $updateData = ['update_daily_status' => 'DONE', 'updated_at' => time()];
                                    $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();
                                }
                                if($currentTimezoneDateTime >= $lastExecutionTime && $currentDayHrFrequency > 0) {
                                    if ($reportName == 'Financial API') {
                                        $startDateTime = date('Y-m-d H:i:s', strtotime('-10 minutes', strtotime($currentTimezoneDateTime)));
                                        $endDateTime = date('Y-m-d H:i:s', strtotime('-10 minutes', strtotime($currentTimezoneDateTime)));
                                    } else {
                                        $startDateTime = $currentTimezoneDate . " 00:00:00";
                                        $endDateTime = $currentTimezoneDate . " 23:59:59";
                                    }
                                    $priority = SystemEventProcesses::MEDIUM_PRIORITY;
                                    $logDataWithFrequency = $this->createLogData($schedule, $startDateTime, $endDateTime, $priority, null);
                                    $dbConnection->createCommand()->insert('system_event_processes', $logDataWithFrequency)->execute();
    
                                    $newLastExecutionTime = date('Y-m-d H:i:s', strtotime("+{$currentDayHrFrequency} hour", strtotime($currentTimezoneDateTime)));
                                    $updateData = ['last_execution_time' => $newLastExecutionTime, 'updated_at' => time()];
                                    $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();
                                }
                            }
                        } else {
                            $updateData = ['update_daily_status' => 'DONE', 'updated_at' => time()];
                            $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();
                        }
                        // logic of daily frequency slots log
                        /*if (!empty($frequencySlots)) {
                            $date = date('Y-m-d');
                            foreach ($frequencySlots as $slot) {
                                if ($reportName == 'Financial API') {
                                    $startDateTime = date('Y-m-d', strtotime('-1 days', strtotime($date))) . " 00:00:00";
                                    $endDateTime = date('Y-m-d', strtotime('-1 days', strtotime($date))) . " 23:59:59";
                                } else {
                                    $startDateTime = $date . " 00:00:00";
                                    $endDateTime = $date . " 23:59:59";
                                }
                                $priority = SystemEventProcesses::HIGH_PRIORITY;
                                $logDataWithFrequency = $this->createLogData($schedule, $startDateTime, $endDateTime, $priority, $slot);
                                $dbConnection->createCommand()->insert('system_event_processes', $logDataWithFrequency)->execute();
                            }
                            $updateData = ['frequency_status' => 'DONE', 'updated_at' => time()];
                            $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();
                        }*/
                        $message = $reportName . " create log of update daily frequency {$userName}. | ";
                        $this->climateObj->climate()->green($message);
                        sleep(1);

                    }
                }

                $dbConnection->close();
            }
        } catch (\Exception $e) {
            $cronName = "Something went wrong while create sp-api report log for update daily frequency: " . $e->getMessage();
            $this->climateObj->climate()->red($cronName);
            $this->logHelperObj->userSystemLog($user, 'Something went wrong while create report log for update daily frequency', 'Error', $e->getCode(), $e);
        }

    }

    public function actionProcessLog($id = null)
    {
        $userData = $this->getUserData($id);

        foreach ($userData as $user) {
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $dbConnection->open();
                    $pendingReports = $dbConnection->createCommand("SELECT id,event_name FROM  system_event_processes WHERE event_status = 'PENDING' AND status = 0 AND (event_type = 'SP API Report') ORDER BY event_date DESC, priority ASC  limit 50 ")->queryAll();
                    foreach ($pendingReports as $report) {
                        $sytemEventId = $report['id'];
                        $eventName = $report['event_name'];
                        // called the lambda function
                        $lambdaParams = ['user_id' => $user->id, 'system_event_id' => $sytemEventId];
                        $this->awsHelperObj->callLambda($lambdaParams);
                        $this->climateObj->climate()->green('call lambda function of system event name ' . $eventName);
                        sleep(120);
                    }
                    $dbConnection->close();

                }
            } catch (\Exception $e) {
                $cronName = "Something went wrong while process the pending report of SP-API " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                $this->logHelperObj->userSystemLog($user, 'Something went wrong while process the pending report of SP-API', 'Error', $e->getCode(), $e);
            }


        }
    }

    protected function createLogData($userSchedule, $startDateTime, $endDateTime, $priority, $frequencySlot = null)
    {

        $event_process_type = $userSchedule['event_process_type'];
        $schedulerId = $userSchedule['id'];
        $reportName = $userSchedule['event_name'];
        $reportType = $userSchedule['event_type'];
        $marketplace = $userSchedule['marketplace'];
        $marketplace_id = $userSchedule['marketplace_id'];
        $region = $userSchedule['region'];
        if ($event_process_type == 'SP_API') {
            $eventType = SystemEventProcesses::getEventTypes('sp_api_report');
        } else if ($event_process_type == 'VENDOR_API') {
            $eventType = SystemEventProcesses::getEventTypes('vendor_api_report');
        } else if ($event_process_type == 'FINANCES_API') {
            $eventType = SystemEventProcesses::getEventTypes('financial_api');
        }

        $eventDetail = [
            'report_name' => $reportName,
            'report_type' => $reportType,
            'report_document_id' => null,
            'report_id' => null,
            'report_schedule_id' => null,
            'processing_status' => null,
            'data_start_time' => $startDateTime,
            'data_end_time' => $endDateTime,
            'processing_start_time' => null,
            'processing_end_time' => null,
            'report_request_status' => 0,
            'created_time' => null,
            'sync_process' => $userSchedule['sync_process'],
            'frequency_slot' => $frequencySlot,
            'region' => $region
        ];
        $eventDetailJson = Json::encode($eventDetail);
        $logData = [
            'user_data_scheduler_id' => $schedulerId,
            'event_date' => date("Y-m-d", strtotime($startDateTime)),
            'event_name' => $reportName,
            'event_type' => $eventType,
            'event_status' => SystemEventProcesses::PENDING_EVENT_STATUS,
            'event_details' => $eventDetailJson,
            'priority' => $priority,
            'marketplace' => $marketplace,
            'marketplace_id' => $marketplace_id,
            'region' => $region,
            'status' => 0,
            'retry_count' => 0,
            'created_at' => time(),
            'updated_at' => time()
        ];
        return $logData;
    }

    public function actionUpdatePendingCount($id = null)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['deleted_at' => null])
            ->all();
        foreach ($userData as $user) {
            try {
                $pendingReports = 0;
                if ($user && $user->db_name) {

                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $dbConnection->open();
                    $pendingReports = $dbConnection->createCommand("select count(*) as pending_count from  system_event_processes where (event_status = 'PENDING' OR event_status = 'SCHEDULED') ")->queryScalar();
                    $dbConnection->close();

                    $user->pending_reports = $pendingReports;
                    $user->updated_at = time();
                    $user->save();

                    sleep(10);
                }
            } catch (\Exception $e) {
                $cronName = "Something went wrong while update pending report log in user table: " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                $this->logHelperObj->userSystemLog($user, 'Something went wrong while update pending report log in user table', 'Error', $e->getCode(), $e);
            }
        }
    }

    public function actionUpdateUserScheduleStatus($id = null, $marketplaceId = null)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['deleted_at' => null])
            ->all();
        foreach ($userData as $user) {
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $dbConnection->open();
                    $updateData = ['update_daily_status' => 'PENDING', 'frequency_status' => 'PENDING', 'updated_at' => time()];
                    $where['update_daily_status'] = 'DONE';
                    if($marketplaceId) {
                        $where['marketplace_id'] = $marketplaceId;
                    }
                    $dbConnection->createCommand()->update('user_data_scheduler', $updateData, $where)->execute();
                    $dbConnection->close();
                    sleep(1);
                }
            } catch (\Exception $e) {
                $cronName = "Something went wrong while update user scheduler frequency status: " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                $this->logHelperObj->userSystemLog($user, 'Something went wrong while update user scheduler frequency status', 'Error', $e->getCode(), $e);
            }


        }
    }

    protected function getUserData($id = null)
    {

        return User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['deleted_at' => null])
            ->all();
    }

    /**
     * Insert current day report logs
     * @param null $id
     * @param null $marketplaceId
     */
    public function actionCreateCurrentDayReportLogs($id = null, $marketplaceId = null)
    {
        $user = User::findOne($id);
        try {
            if ($user && $user->db_name) {
                $userName = $user->name;
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $dbConnection->open();
                if($marketplaceId) {
                    $userDataScheduler = $dbConnection->createCommand('SELECT * FROM user_data_scheduler WHERE status=:status AND (event_process_type=:event_process_type OR event_process_type ="SHIPMENT_API") AND marketplace_id=:marketplace_id ', [':status' => 1, ':event_process_type' => 'SP_API', ':marketplace_id' => $marketplaceId])->queryAll();
                } else {
                    $userDataScheduler = $dbConnection->createCommand('SELECT * FROM user_data_scheduler WHERE status=:status AND (event_process_type=:event_process_type OR event_process_type ="SHIPMENT_API") ', [':status' => 1, ':event_process_type' => 'SP_API'])->queryAll();
                }
                if (!empty($userDataScheduler)) {
                    foreach ($userDataScheduler as $schedule) {
                        $schedulerId = $schedule['id'];
                        $marketplaceId = $schedule['marketplace_id'];
                        $reportName = $schedule['event_name'];
                        $reportType = $schedule['event_type'];
                        $groupByDays = $schedule['groupby_days'];
                        if($reportType == "Financial API") {
                            $reportType = "Financial API";
                        } else if($reportType == "Shipment API") {
                            $reportType = "Shipment API";
                        } else {
                            $reportType = "SP API Report";
                        }
                        $frequencyStatus = $schedule['frequency_status'];
                        $dailyFrequencySlots = $schedule['daily_frequency_slots'];
                        $frequencySlots = json_decode($dailyFrequencySlots, 1);
                        $currentDayHrFrequency = $schedule['current_day_hr_frequency'];
                        $currentDayDelayHrFrequency = $schedule['current_day_delay_hr_frequency'];
                        $lastExecutionTime = $schedule['last_execution_time'];
                        $delayHrTime = date('H:i', strtotime("+{$currentDayDelayHrFrequency} hour", strtotime(INSERT_REPORT_START_TIME)));
                        $currentDate = date('Y-m-d');
                        $timezone = $this->marketplaceHelperObj->getTimezoneWordByMarketplaceId($marketplaceId);
                        $currentTimezoneDateTime = $this->dateHelperObj->convertTimeZone($currentDate, $timezone);
                        $currentTimezoneDate = date('Y-m-d', strtotime($currentTimezoneDateTime));
                        $currentTimezoneTime = date('H:i', strtotime($currentTimezoneDateTime));
                        if($currentTimezoneTime >= $delayHrTime && $currentTimezoneTime < SCHEDULE_STATUS_START_TIME) {

                            $pendingReportList = $dbConnection->createCommand("SELECT * FROM system_event_processes WHERE event_date >= '{$currentTimezoneDate}' AND event_date <= '{$currentTimezoneDate}' AND event_name = '{$reportName}' AND event_type = '{$reportType}' AND event_status = 'PENDING' AND marketplace_id = '{$marketplaceId}'  ")->queryAll();
                            if(!empty($pendingReportList)) {
                                continue;
                            }

                            // logic of daily frequency slots log
                            if (!empty($frequencySlots) && $frequencyStatus == "PENDING") {
                                foreach ($frequencySlots as $slot) {
                                    if ($reportName == 'Financial API') {
                                        $startDateTime = date('Y-m-d', strtotime('-1 days', strtotime($currentTimezoneDate))) . " 00:00:00";
                                        $endDateTime = date('Y-m-d', strtotime('-1 days', strtotime($currentTimezoneDate))) . " 23:59:59";
                                    } else {
                                        $startDateTime = $currentTimezoneDate . " 00:00:00";
                                        $endDateTime = $currentTimezoneDate . " 23:59:59";
                                    }
                                    $priority = SystemEventProcesses::HIGH_PRIORITY;
                                    $logDataWithFrequency = $this->createLogData($schedule, $startDateTime, $endDateTime, $priority, $slot);
                                    $dbConnection->createCommand()->insert('system_event_processes', $logDataWithFrequency)->execute();
                                }
                                $updateData = ['frequency_status' => 'DONE', 'updated_at' => time()];
                                $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();
                            }

                            if($currentTimezoneDateTime >= $lastExecutionTime && $currentDayHrFrequency > 0) {
                                if ($reportName == 'Financial API') {
                                    $startDateTime = date('Y-m-d H:i:s', strtotime('-10 minutes', strtotime($currentTimezoneDateTime)));
                                    $endDateTime = date('Y-m-d H:i:s', strtotime('-10 minutes', strtotime($currentTimezoneDateTime)));
                                } else {
                                    $startDateTime = $currentTimezoneDate . " 00:00:00";
                                    $endDateTime = $currentTimezoneDate . " 23:59:59";
                                }
                                $priority = SystemEventProcesses::HIGH_PRIORITY;
                                $logDataWithFrequency = $this->createLogData($schedule, $startDateTime, $endDateTime, $priority);
                                $dbConnection->createCommand()->insert('system_event_processes', $logDataWithFrequency)->execute();

                                $newLastExecutionTime = date('Y-m-d H:i:s', strtotime("+{$currentDayHrFrequency} hour", strtotime($currentTimezoneDateTime)));
                                $updateData = ['last_execution_time' => $newLastExecutionTime, 'updated_at' => time()];
                                $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();
                            }

                        }
                        $message = $reportName . " create log of update hourly frequency {$userName}. | ";
                        $this->climateObj->climate()->green($message);
                        sleep(1);

                    }
                }

                $dbConnection->close();
            }
        } catch (\Exception $e) {
            $cronName = "Something went wrong while create sp-api report log for update hourly frequency: " . $e->getMessage();
            $this->climateObj->climate()->red($cronName);
            $this->logHelperObj->userSystemLog($user, 'Something went wrong while create report log for update hourly frequency', 'Error', $e->getCode(), $e);
        }

    }

}