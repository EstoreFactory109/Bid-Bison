<?php

namespace app\modules\advertising\commands;


use app\components\ClimateHelper;
use app\components\DateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\MarketplaceHelper;
use app\models\SystemEventProcesses;
use app\models\User;
use app\models\UserDataScheduler;
use app\models\UserTimezone;
use app\modules\advertising\components\amazonAdvertisingApi\ImportBrandAdReport;
use app\modules\advertising\components\amazonAdvertisingApi\ImportBrandVideoAdReport;
use app\modules\advertising\components\amazonAdvertisingApi\ImportDisplayAdReport;
use app\modules\advertising\components\amazonAdvertisingApi\ImportProductAdReport;
use app\modules\advertising\components\amazonAdvertisingApi\SponsoredTelevision;
use yii\console\Controller;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

class LogController extends Controller
{
    public $climateObj,
        $logHelperObj,
        $importProductAdReport,
        $importBrandAdReport,
        $importBrandVideoAdReport,
        $importDisplayAdReport,
        $dbHelperObj, $sponsoredTelevisionObj, $marketplaceHelperObj, $dateHelperObj;
    CONST DELAY_PROCESS = 120;

    public function __construct($id, $module, $config = [])
    {
        $this->climateObj = new ClimateHelper();
        $this->logHelperObj = (new LogHelper());
        $this->importProductAdReport = (new ImportProductAdReport());
        $this->importBrandAdReport = (new ImportBrandAdReport());
        $this->importBrandVideoAdReport = (new ImportBrandVideoAdReport());
        $this->importDisplayAdReport = (new ImportDisplayAdReport());
        $this->sponsoredTelevisionObj = (new SponsoredTelevision());
        $this->marketplaceHelperObj = (new MarketplaceHelper());
        $this->dbHelperObj = (new DbHelper());
        $this->dateHelperObj = (new DateHelper());
        parent::__construct($id, $module, $config);
    }

    /**
     * @param $id
     * @param $marketplaceId
     * @return void
     */
    public function actionCreateAdvertisingLog($id = null, $marketplaceId = null)
    {
        $userData = $this->getUserData($id);
        foreach ($userData as $user) {
            try {
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $dbConnection->open();
                $adSchedulers = $dbConnection->createCommand('SELECT * FROM user_data_scheduler WHERE status=:status AND event_process_type=:event_process_type AND marketplace_id=:marketplace_id', [':status' => 1, ':event_process_type' =>'ADVERTISING_API', ':marketplace_id' =>$marketplaceId])->queryAll();
                if (!empty($adSchedulers)) {
                    foreach ($adSchedulers as $schedule) {
                        $schedulerId = $schedule['id'];
                        $previousDays = ($schedule['previous_days'] > 1) ? ($schedule['previous_days'] - 1) : 1;
                        $eventType = $schedule['event_type'];
                        if (!empty($previousDays) && $previousDays > 0) {
                            $logDataArray = [];
                            $endDate = date('Y-m-d');
                            $startDate = date('Y-m-d', strtotime('-' . $previousDays . ' days', strtotime($endDate)));
                            $dateRange = DateHelper::getDateRange($startDate, $endDate);
                            foreach ($dateRange as $date) {
                                $priority = SystemEventProcesses::LOW_PRIORITY;
                                if ($eventType == 'sponsoredDisplay') {
                                    $tacticNames = ['T00020', 'T00030'];
                                    foreach ($tacticNames as $tactic) {
                                        $logData = $this->createAdLogData($schedule, $date, $priority, $tactic, null, true);
                                        $logDataArray [] = $logData;
                                    }
                                } else {
                                    $logData = $this->createAdLogData($schedule, $date, $priority, null, null, true);
                                    $logDataArray [] = $logData;
                                }

                            }
                            $dataColumns = array_keys($logDataArray[0]);
                            $dataValues = [];
                            foreach ($logDataArray as $reValue) {
                                $dataValues [] = array_values($reValue);
                            }
                            $dbConnection->createCommand()->batchInsert('system_event_processes', $dataColumns, $dataValues)->execute();

                            $message = " previous log has been inserted of report name {$eventType} . | ";
                            $this->climateObj->climate()->green($message);
                            $updateData = ['previous_status' => 'DONE', 'updated_at' => time()];
                            $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();

                            sleep(2);
                        } else {
                            $updateData = ['previous_status' => 'DONE', 'updated_at' => time()];
                            $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();
                        }
                    }
                }
                $dbConnection->close();

            }catch (\Exception $e) {
                $cronName = "Something went wrong while create advertising log of previous days: " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                $this->logHelperObj->userSystemLog($user, $cronName, 'Error', $e->getCode(), $e);
            }



        }

    }

    public function actionInsertLog($id = null, $marketplaceId = null)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['deleted_at' => null])
            ->all();
        foreach ($userData as $user) {
            try {
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $dbConnection->open();
                if($marketplaceId) {
                    $userDataScheduler = $dbConnection->createCommand('SELECT * FROM user_data_scheduler WHERE status=:status AND event_process_type=:event_process_type AND update_daily_status=:update_daily_status AND marketplace_id=:marketplace_id ', [':status' => 1, ':event_process_type' =>'ADVERTISING_API', ':update_daily_status' =>'PENDING', ':marketplace_id' => $marketplaceId])->queryAll();
                } else {
                    $userDataScheduler = $dbConnection->createCommand('SELECT * FROM user_data_scheduler WHERE status=:status AND event_process_type=:event_process_type AND update_daily_status=:update_daily_status', [':status' => 1, ':event_process_type' =>'ADVERTISING_API', ':update_daily_status' =>'PENDING'])->queryAll();
                }
                if (!empty($userDataScheduler)) {
                    foreach ($userDataScheduler as $schedule) {
                        $schedulerId = $schedule['id'];
                        $marketplaceId = $schedule['marketplace_id'];
                        $delay = $schedule['update_daily_days'];
                        $durationType = 'day';
                        $eventType = $schedule['event_type'];
                        $eventName = $schedule['event_name'];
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
                        if (!empty($delay) && $delay > 0) {
                            $logDataArray = [];
                            $startDate = date("Y-m-d", strtotime('-' . $delay . ' ' . $durationType, time()));
                            $endDate = date("Y-m-d", strtotime('-1' . ' ' . $durationType, time()));
                            $dateRange = DateHelper::getDateRange($startDate, $endDate);
                            foreach ($dateRange as $date) {
                                $pendingReportIds = $dbConnection->createCommand("SELECT id FROM system_event_processes WHERE event_date = '{$date}' AND event_name = '{$eventType}' AND event_type = 'Advertising Report' AND event_status = 'PENDING' AND JSON_EXTRACT(event_details, '$.record_type') = '{$eventName}' AND marketplace_id = '{$marketplaceId}'  ")->queryAll();
                                if(!empty($pendingReportIds)) {
                                    $pendingEventIds = ArrayHelper::getColumn($pendingReportIds, 'id');
                                    $dbConnection->createCommand()->update('system_event_processes', ['event_status' => NOT_PROCESS_EVENT_STATUS, 'note' => 'As a new log is inserted, this old log is not processed', 'updated_at' => time()], ['id' => $pendingEventIds])->execute();
                                }
                                $priority = SystemEventProcesses::MEDIUM_PRIORITY;
                                if ($eventType == 'sponsoredDisplay') {
                                    $tacticNames = ['T00020', 'T00030'];
                                    foreach ($tacticNames as $tactic) {
                                        $logData = $this->createAdLogData($schedule, $date, $priority, $tactic, null, false);
                                        $logDataArray [] = $logData;
                                    }
                                } else {
                                    $logData = $this->createAdLogData($schedule, $date, $priority, null, null, false);
                                    $logDataArray [] = $logData;
                                }
                            }
                            $dataColumns = array_keys($logDataArray[0]);
                            $dataValues = [];
                            foreach ($logDataArray as $reValue) {
                                $dataValues [] = array_values($reValue);
                            }
                            $dbConnection->createCommand()->batchInsert('system_event_processes', $dataColumns, $dataValues)->execute();
                            $message = " update daily days log has been inserted of report name {$eventType} . | ";
                            $this->climateObj->climate()->green($message);
                            $updateData = ['update_daily_status' => 'DONE', 'updated_at' => time()];
                            $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();
                            sleep(2);
                        } else {
                            $updateData = ['update_daily_status' => 'DONE', 'updated_at' => time()];
                            $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();
                        }

                        // logic of daily frequency slots log
                        /*if (!empty($frequencySlots)) {
                            foreach ($frequencySlots as $slot) {
                                $date = date('Y-m-d');
                                $priority = SystemEventProcesses::HIGH_PRIORITY;
                                if ($eventType == 'sponsoredDisplay') {
                                    $tacticNames = ['T00020', 'T00030'];
                                    foreach ($tacticNames as $tactic) {
                                        $logData = $this->createAdLogData($schedule, $date, $priority, $tactic, $slot, false);
                                        $dbConnection->createCommand()->insert('system_event_processes', $logData)->execute();
                                    }
                                } else {
                                    $logData = $this->createAdLogData($schedule, $date, $priority, null, $slot, false);
                                    $dbConnection->createCommand()->insert('system_event_processes', $logData)->execute();

                                }
                            }
                            $updateData = ['frequency_status' => 'DONE', 'updated_at' => time()];
                            $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();

                        }*/

                    }
                }
                $dbConnection->close();
            } catch (\Exception $e) {
                $cronName = "Something went wrong while create advertising report log for update daily basis: " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                $this->logHelperObj->userSystemLog($user, 'Something went wrong while create advertising report log for update daily basis', 'Error', $e->getCode(), $e);
            }

        }
    }

    public function actionProcessLog($id = null, $isDayParting = 0)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['deleted_at' => null])
            ->all();
        foreach ($userData as $user) {
            try {
                $userId = $user['id'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $dbConnection->open();
                $where = "";
                if(!empty($isDayParting)) {
                    $where = " AND is_day_parting = 1 ";
                }
                $pendingReports = $dbConnection->createCommand("SELECT * FROM  system_event_processes WHERE event_status = 'PENDING' AND status = 0 AND (event_type = 'Advertising Report') AND (event_name <> 'GET_ALL_CAMPAIGN_LIST') {$where} ORDER BY event_date DESC, priority ASC limit 50 ")->queryAll();
                foreach ($pendingReports as $log) {
                    $eventName = $log['event_name'];
                    if ($eventName == 'SPONSORED_PRODUCTS') {
                        $this->importProductAdReport->requestReport($userId, $log);
                    } else if($eventName == 'SPONSORED_BRANDS') {
                        $this->importBrandAdReport->requestReportV3($userId, $log);
                    } else if($eventName == 'SPONSORED_DISPLAY') {
                        $this->importDisplayAdReport->requestReportV3($userId, $log);
                    } else if ($eventName == 'SPONSORED_TELEVISION') {
                        $this->sponsoredTelevisionObj->requestReport($userId, $log);
                    }
                    $message = $eventName . " process report log is saved successfully for User {$userId} {$log['id']}. | ";
                    $this->climateObj->climate()->green($message);
                    sleep(120);
                }
                $dbConnection->close();
            } catch (\Exception $e) {
                $cronName = "Something went wrong while process log of advertising: " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                $this->logHelperObj->userSystemLog($user, 'Something went wrong while process log of advertising', 'Error', $e->getCode(), $e);
            }
        }
    }

    /**

     * @param $userSchedule
     * @param $startDateTime
     * @param $endDateTime
     * @param null $frequencySlot
     * @return array
     */

    public function createAdLogData($userSchedule, $reportDate, $priority, $tactic = null, $frequencySlot = null, $isPreviousDay = false, $isDayParting = 0)
    {

        $schedulerId = $userSchedule['id'];
        $reportName = $userSchedule['event_name'];
        $eventType = $userSchedule['event_type'];
        $marketplace = $userSchedule['marketplace'];
        $marketplace_id = $userSchedule['marketplace_id'];
        $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplace_id);
        $eventProcessType = SystemEventProcesses::getEventTypes('advertising_report');
        $tacticName = null;
        $tacticType = null;
        if ($tactic) {
            $tacticName = $tactic;
            $tacticType = $this->getTacticType($tactic);
        }
        $eventName = ($eventType == 'All Campaign List') ? $reportName:$eventType;

        $eventDetail = [
            'report_id' => '',
            'record_type' => $reportName,
            'report_status' => SystemEventProcesses::PENDING_EVENT_STATUS,
            'campaign_type' => $eventType,
            'profile_id' => '',
            'data_start_time' => $reportDate,
            'data_end_time' => $reportDate,
            'tactic_name' => $tacticName,
            'tactic_type' => $tacticType,
            'sync_process' => $userSchedule['sync_process'],
            'frequency_slot' => $frequencySlot
        ];
        $eventDetailJson = Json::encode($eventDetail);
        $logData = [
            'user_data_scheduler_id' => $schedulerId,
            'event_date' => $reportDate,
            'event_name' => $eventName,
            'event_type' => $eventProcessType,
            'event_status' => SystemEventProcesses::PENDING_EVENT_STATUS,
            'event_details' => $eventDetailJson,
            'priority' => $priority,
            'is_day_parting' => isset($isDayParting) ? $isDayParting : 0,
            'marketplace' => $marketplace,
            'marketplace_id' => $marketplace_id,
            'region' => isset($marketplaceData['region_name']) ? $marketplaceData['region_name'] : null,
            'status' => 0,
            'retry_count' => 0,
            'created_at' => time(),
            'updated_at' => time()
        ];
        return $logData;
    }

    protected function getTacticType($tactic)
    {
        $tacticNames = ['T00001' => 'Tactic01', 'T00020' => 'Contextual targeting', 'T00030' => 'Audiences targeting', 'remarketing' => 'Views'];
        $reportType = isset($tacticNames[$tactic]) ? $tacticNames[$tactic] : null;
        return $reportType;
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
     * Reprocess adv report logs
     * @param null $id
     */
    public function actionUpdateReprocessLogs($id = null)
    {
        $userData = $this->getUserData($id);
        foreach ($userData as $user) {
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $userName = $user->name;
                    $dbConnection->open();

                    $startDate = date('Y-m-d', strtotime('-60 days', time()));
                    $endDate = date('Y-m-d');
                    $eventLogs = $dbConnection->createCommand("SELECT * FROM system_event_processes WHERE 
                    event_type = 'Advertising Report' AND 
                    ((event_status = 'PENDING' && retry_count >= 3) || (event_status = 'UNAUTHORIZED'))
                    AND event_date >= '{$startDate}' AND event_date <= '{$endDate}'
                    order by event_date DESC, priority ASC ")->queryAll();

                    if(!empty($eventLogs)) {
                        foreach ($eventLogs as $eventLog) {
                            $id = $eventLog['id'];
                            $eventStatus = $eventLog['event_status'];
                            $eventName = $eventLog['event_name'];
                            $eventDetails = $eventLog['event_details'];
                            $status = $eventLog['status'];
                            if($eventStatus == 'PENDING' && $status == 1) {
                                if(!empty($eventDetails)) {
                                    $eventDetails = Json::decode($eventDetails, true);
                                    if(!empty($eventDetails['report_id'])) {
                                        $dbConnection->createCommand()->update('system_event_processes', ['retry_count' => 0, 'note' => null], ['id' => $id])->execute();
                                    }
                                }
                            } else if($eventStatus == 'UNAUTHORIZED') {
                                $dbConnection->createCommand()->update('system_event_processes', ['event_status' => 'PENDING', 'retry_count' => 0, 'note' => null], ['id' => $id])->execute();
                            }
                            $message = $eventName . " Reprocess report log is updated successfully for User {$userName}. | {$id} ";
                            $this->climateObj->climate()->green($message);
                            sleep(3);
                        }
                    }

                    $dbConnection->close();
                }

            } catch (\Exception $e) {
                $cronName = "Something went wrong while update reprocess Advertising-API report log " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                $this->logHelperObj->userSystemLog($user, 'Something went wrong while update reprocess Advertising-API report log', 'Error', $e->getCode(), $e);
            }
        }
    }

    public function actionInsertLogManually($id = null)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['deleted_at' => null])
            ->all();
        foreach ($userData as $user) {
            try {
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $dbConnection->open();
                $userDataScheduler = $dbConnection->createCommand('SELECT * FROM user_data_scheduler WHERE marketplace_id = "ATVPDKIKX0DER" AND status=:status AND event_process_type=:event_process_type ', [':status' => 1, ':event_process_type' =>'ADVERTISING_API'])->queryAll();
                $logDataArray = [];
                if (!empty($userDataScheduler)) {
                    foreach ($userDataScheduler as $schedule) {
                        $eventType = $schedule['event_type'];
                        $startDate = '2024-09-26';
                        $endDate = '2024-09-26';
                        $dateRange = DateHelper::getDateRange($startDate, $endDate);
                        foreach ($dateRange as $date) {
                            $priority = SystemEventProcesses::MEDIUM_PRIORITY;
                            if ($eventType == 'sponsoredDisplay') {
                                $tacticNames = ['T00020', 'T00030'];
                                foreach ($tacticNames as $tactic) {
                                    $logData = $this->createAdLogData($schedule, $date, $priority, $tactic, null, false);
                                    $logDataArray [] = $logData;
                                }
                            } else {
                                $logData = $this->createAdLogData($schedule, $date, $priority, null, null, false);
                                $logDataArray [] = $logData;
                            }
                        }
                    }
                }
                if(!empty($logDataArray)) {
                    $dataColumns = array_keys($logDataArray[0]);
                    $dataValues = [];
                    foreach ($logDataArray as $reValue) {
                        $dataValues [] = array_values($reValue);
                    }
                    $dbConnection->createCommand()->batchInsert('system_event_processes', $dataColumns, $dataValues)->execute();
                    $message = " update daily days log has been inserted . | ";
                    $this->climateObj->climate()->green($message);
                }
                $dbConnection->close();
            } catch (\Exception $e) {
                $cronName = "Something went wrong while create advertising report log for update daily basis: " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                $this->logHelperObj->userSystemLog($user, 'Something went wrong while create advertising report log for update daily basis', 'Error', $e->getCode(), $e);
            }

        }
    }

    public function actionInsertLogHourly($id = null)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['deleted_at' => null])
            ->all();
        foreach ($userData as $user) {
            try {
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $dbConnection->open();
                $userDataScheduler = $dbConnection->createCommand('SELECT * FROM user_data_scheduler WHERE status=:status AND event_process_type=:event_process_type AND event_type IN ("SPONSORED_PRODUCTS") AND event_name IN ("spCampaigns") ', [':status' => 1, ':event_process_type' =>'ADVERTISING_API'])->queryAll();
                if (!empty($userDataScheduler)) {
                    foreach ($userDataScheduler as $schedule) {
                        $schedulerId = $schedule['id'];
                        $eventName = $schedule['event_name'];
                        $logDataArray = [];
                        $startDate = date("Y-m-d");
                        $endDate = date("Y-m-d");
                        $dateRange = DateHelper::getDateRange($startDate, $endDate);
                        foreach ($dateRange as $date) {
                            $priority = SystemEventProcesses::HIGH_PRIORITY;
                            $logData = $this->createAdLogData($schedule, $date, $priority, null, null, false, 1);
                            $logDataArray [] = $logData;
                        }
                        $dataColumns = array_keys($logDataArray[0]);
                        $dataValues = [];
                        foreach ($logDataArray as $reValue) {
                            $dataValues [] = array_values($reValue);
                        }
                        $dbConnection->createCommand()->batchInsert('system_event_processes', $dataColumns, $dataValues)->execute();
                        $message = " Create hourly log has been inserted of report name {$eventName} . | ";
                        $this->climateObj->climate()->green($message);
                        sleep(2);
                    }
                }
                $dbConnection->close();
                $this->actionProcessLog($id, 1);
            } catch (\Exception $e) {
                $cronName = "Something went wrong while create advertising report log hourly: " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                $this->logHelperObj->userSystemLog($user, 'Something went wrong while create advertising report log hourly', 'Error', $e->getCode(), $e);
            }

        }
    }

    /**
     * Insert Current day report logs
     * @param null $id
     */
    public function actionInsertCurrentDayReportLogs($id = null, $marketplaceId = null)
    {
        $userData = User::getUserData($id);
        foreach ($userData as $user) {
            try {
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $dbConnection->open();
                if($marketplaceId) {
                    $userDataScheduler = $dbConnection->createCommand('SELECT * FROM user_data_scheduler WHERE status=:status AND event_process_type=:event_process_type AND marketplace_id=:marketplace_id ', [':status' => 1, ':event_process_type' =>'ADVERTISING_API', ':marketplace_id' => $marketplaceId])->queryAll();
                } else {
                    $userDataScheduler = $dbConnection->createCommand('SELECT * FROM user_data_scheduler WHERE status=:status AND event_process_type=:event_process_type ', [':status' => 1, ':event_process_type' =>'ADVERTISING_API'])->queryAll();
                }
                if (!empty($userDataScheduler)) {
                    foreach ($userDataScheduler as $schedule) {
                        $schedulerId = $schedule['id'];
                        $marketplaceId = $schedule['marketplace_id'];
                        $eventName = $schedule['event_name'];
                        $eventType = $schedule['event_type'];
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
                        $logDataArray = [];
                        if($currentTimezoneTime >= $delayHrTime) {

                            $pendingReportList = $dbConnection->createCommand("SELECT * FROM system_event_processes WHERE event_date >= '{$currentTimezoneDate}' AND event_date <= '{$currentTimezoneDate}' AND event_name = '{$eventType}' AND event_type = 'Advertising Report' AND event_status = 'PENDING' AND JSON_EXTRACT(event_details, '$.record_type') = '{$eventName}' AND marketplace_id = '{$marketplaceId}'  ")->queryAll();
                            if(!empty($pendingReportList)) {
                                continue;
                            }

                            // logic of daily frequency slots log
                            if (!empty($frequencySlots) && $frequencyStatus == "PENDING") {
                                foreach ($frequencySlots as $slot) {
                                    $priority = SystemEventProcesses::HIGH_PRIORITY;
                                    $logData = $this->createAdLogData($schedule, $currentTimezoneDate, $priority, null, $slot, false);
                                    $dbConnection->createCommand()->insert('system_event_processes', $logData)->execute();
                                }
                                $updateData = ['frequency_status' => 'DONE', 'updated_at' => time()];
                                $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();

                            }

                            if($currentTimezoneDateTime >= $lastExecutionTime && $currentDayHrFrequency > 0) {
                                $priority = SystemEventProcesses::HIGH_PRIORITY;
                                $logData = $this->createAdLogData($schedule, $currentTimezoneDate, $priority, null, null, false);
                                $dbConnection->createCommand()->insert('system_event_processes', $logData)->execute();
                                $eventId = $dbConnection->getLastInsertID();

                                $newLastExecutionTime = date('Y-m-d H:i:s', strtotime("+{$currentDayHrFrequency} hour", strtotime($currentTimezoneDateTime)));
                                $updateData = ['last_execution_time' => $newLastExecutionTime, 'updated_at' => time()];
                                $dbConnection->createCommand()->update('user_data_scheduler', $updateData, ['id' => $schedulerId])->execute();

                            }
                        }

                        $message = " Current day log has been inserted of report name {$eventName} . | ";
                        $this->climateObj->climate()->green($message);
                        sleep(2);
                    }
                }
                $dbConnection->close();

            } catch (\Exception $e) {
                $cronName = "Something went wrong while create advertising report log hourly: " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                $this->logHelperObj->userSystemLog($user, 'Something went wrong while create advertising report log hourly', 'Error', $e->getCode(), $e);
            }

        }
    }

    public function actionSyncUserTimezone($id = null)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['deleted_at' => null])
            ->all();
        foreach ($userData as $user) {
            try {
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $dbConnection->open();
                $userCredentials = $dbConnection->createCommand('SELECT marketplace_id FROM user_credentials group by marketplace_id ')->queryAll();
                if (!empty($userCredentials)) {
                    foreach ($userCredentials as $userCredential) {
                        $marketplaceId = $userCredential['marketplace_id'];
                        $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplaceId);
                        $checkTimezone = UserTimezone::find()->andWhere(['user_id' => $user->id])
                            ->andWhere(['marketplace_id' => $marketplaceId])->asArray()->one();
                        if(empty($checkTimezone)) {
                            $timezone = $this->marketplaceHelperObj->getTimezoneWordByMarketplaceId($marketplaceId);
                            $userTimezoneModel = new UserTimezone();
                            $userTimezoneModel->user_id = $user->id;
                            $userTimezoneModel->time_zone = $timezone;
                            $userTimezoneModel->marketplace_id = $marketplaceId;
                            $userTimezoneModel->marketplace = isset($marketplaceData['name']) ? $marketplaceData['name'] : null;
                            $userTimezoneModel->region = $marketplaceData['region_name'];
                            $userTimezoneModel->created_at = time();
                            $userTimezoneModel->updated_at = time();
                            $userTimezoneModel->save(false);
                        }
                        sleep(2);
                    }
                }
                $dbConnection->close();
            } catch (\Exception $e) {
                print_r($e->getMessage());die;
            }

        }
    }

}