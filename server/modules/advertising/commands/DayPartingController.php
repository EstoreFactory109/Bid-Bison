<?php

namespace app\modules\advertising\commands;


use app\components\AwsHelper;
use app\components\ClimateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\MarketplaceHelper;
use app\models\User;
use app\models\UserCredentials;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingHelper;
use app\modules\advertising\components\CampaignHelper;
use yii\console\Controller;
use yii\db\Connection;
use yii\helpers\Json;

/**
 * Class CampaignController
 * @package app\modules\advertising\commands
 */
class DayPartingController extends Controller
{
    public $climateObj, $logHelperObj, $amazonAdvertisingObj, $dbHelperObj, $awsHelperObj;
    CONST DELAY_PROCESS = 120;

    public function __construct($id, $module, $config = [])
    {
        $this->climateObj = new ClimateHelper();
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        $this->amazonAdvertisingObj = (new AmazonAdvertisingHelper());
        $this->awsHelperObj = (new AwsHelper());

        parent::__construct($id, $module, $config);
    }

    /**
     * Get user list
     * @param null $id
     * @return array|\yii\db\ActiveRecord[]
     */
    public function getUsers($id = null)
    {
        return User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['deleted_at' => null])
            ->all();
    }

    /**
     * Create day parting logs
     * @param null $id
     */
    public function actionInsertLogs($id = null)
    {

        $userData = $this->getUsers($id);

        foreach ($userData as $user) {
            try {
                if ($user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $dbConnection->open();

                    $dayName = strtolower(date('l', time()));
                    $currentDateTime = new \DateTime();
                    $startOfHour = clone $currentDateTime;
                    $startOfHour->setTime($startOfHour->format('H'), 0);
                    $startTime = $startOfHour->format('H:i');
                    $userCredentials = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type group by marketplace_id ', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE])->queryAll();
                    if(!empty($userCredentials)) {
                        foreach ($userCredentials as $userCredential) {
                            $marketplaceId = $userCredential['marketplace_id'];
                            $dayPartingData = $dbConnection->createCommand("SELECT * FROM `day_parting_data` WHERE marketplace_id = '{$marketplaceId}' AND status = 1 ")->queryAll();
                            if(!empty($dayPartingData)) {
                                foreach ($dayPartingData as $dayPartingDataItem) {
                                    $dayPartingId = $dayPartingDataItem['id'];
                                    $dayPartingConfigData = $dbConnection->createCommand("SELECT * FROM `day_parting_configuration` WHERE day_parting_id = {$dayPartingId} AND day_name = '{$dayName}' AND time_value = '{$startTime}' ")->queryAll();
                                    if (!empty($dayPartingConfigData)) {
                                        foreach ($dayPartingConfigData as $dayPartingConfigDataItem) {
                                            $dayPartingConfigId = $dayPartingConfigDataItem['id'];
                                            $dayName = $dayPartingConfigDataItem['day_name'];
                                            $timing = $dayPartingConfigDataItem['time_value'];
                                            $cellValue = $dayPartingConfigDataItem['cell_value'];

                                            $dayPartingCampaignData = $dbConnection->createCommand("SELECT * FROM `day_parting_campaign` WHERE day_parting_id = {$dayPartingId} AND marketplace_id = '{$marketplaceId}' ")->queryAll();
                                            if(!empty($dayPartingCampaignData)) {
                                                foreach ($dayPartingCampaignData as $dayPartingCampaignDataItem) {
                                                    $campaignId = $dayPartingCampaignDataItem['campaign_id'];

                                                    $currentDate = date('Y-m-d');
                                                    $eventName = "Day Parting Execution";
                                                    $eventType = "Day Parting";
                                                    $eventDetail['day_parting_id'] = $dayPartingId;
                                                    //$eventDetail['day_parting_config_id'] = $dayPartingConfigId;
                                                    $eventDetail['campaign_id'] = $campaignId;
                                                    $eventDetail['day_name'] = $dayName;
                                                    $eventDetail['timing'] = $timing;
                                                    $eventDetail['cell_value'] = $cellValue;
                                                    $eventDetail['log_type'] = "day_parting";
                                                    $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplaceId);

                                                    $eventDetailJson = Json::encode($eventDetail);
                                                    $eventLogData = [
                                                        'event_date' => $currentDate,
                                                        'event_name' => $eventName,
                                                        'event_type' => $eventType,
                                                        'event_status' => PENDING_EVENT_STATUS,
                                                        'event_details' => $eventDetailJson,
                                                        'priority' => HIGH_PRIORITY,
                                                        'marketplace_type' => 'amazon',
                                                        'marketplace' => isset($marketplaceData['name']) ? $marketplaceData['name'] : null,
                                                        'region' => isset($marketplaceData['region_name']) ? $marketplaceData['region_name'] : null,
                                                        'marketplace_id' => $marketplaceId,
                                                        'status' => 1, // Rule Scheduled
                                                        'retry_count' => 0,
                                                        'created_at' => time(),
                                                        'updated_at' => time()
                                                    ];
                                                    $dbConnection->createCommand()->insert('system_event_processes', $eventLogData)->execute();
                                                    $systemEventId = $dbConnection->getLastInsertID();

                                                    $message = $eventType . " Insert log is saved successfully for User {$user->id} {$dayName} {$startTime}. | ";
                                                    $this->climateObj->climate()->green($message);
                                                    $lambdaParams = ['user_id' => $user->id, 'system_event_id' => $systemEventId];
                                                    $this->awsHelperObj->callLambdaSyncData($lambdaParams, 'day_parting');
                                                    sleep(5);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    $dbConnection->close();
                }
            } catch (\Exception $e) {
                $this->climateObj->climate()->red($e->getMessage());
                $this->logHelperObj->userSystemLog($user, 'Something went wrong while create day parting logs', 'Error', $e->getCode(), $e);
            }
        }
    }


}