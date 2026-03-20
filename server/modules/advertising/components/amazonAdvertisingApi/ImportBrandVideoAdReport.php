<?php

namespace app\modules\advertising\components\amazonAdvertisingApi;

use app\components\AwsHelper;
use app\models\SystemEventProcesses;
use app\modules\advertising\components\amazonAdvertising\Client;
use app\components\ClimateHelper;
use app\components\DateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\models\User;
use app\models\UserCredentials;
use Carbon\Carbon;
use yii\base\Component;
use yii\db\Connection;
use yii\db\Exception;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

class ImportBrandVideoAdReport extends Component
{
    protected $amazonService;
    protected $storeAdvertising, $logHelperObj, $dbHelperObj, $dateHelperObj, $climateObj, $awsHelperObj;

    const SP_CAMPAIGNS = 'campaigns';

    public function __construct($config = [])
    {
        $this->amazonService = (new AmazonAdvertisingService());
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        $this->dateHelperObj = (new DateHelper());
        $this->climateObj = new ClimateHelper();
        $this->awsHelperObj = (new AwsHelper());
        $this->storeAdvertising = (new StoreBrandsVideoAdvertising());

        parent::__construct($config);
    }


    public function requestReport($userId, $logData = null)
    {
        $user = User::find()->andFilterWhere(['id' => $userId])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->one();

        $eventDetails = json_decode($logData['event_details'], 1);
        $reportType = $eventDetails['record_type'];
        $marketplace_id = $logData['marketplace_id'];
        $systemEventId = $logData['id'];
        $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
        $dbConnection->open();
        $advertisingCredentials = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => \app\models\UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplace_id])->queryOne();
        $credentialDetails = Json::decode($advertisingCredentials['credential_details'], 1);
        $clientId = $credentialDetails['client_id'];
        $clientSecret = $credentialDetails['client_secret'];
        $region = $credentialDetails['region'];
        $accessToken = $this->amazonService->getAccessToken($dbConnection, $advertisingCredentials);
        $config = [
            "clientId" => $clientId,
            "clientSecret" => $clientSecret,
            "accessToken" => $accessToken,
            "region" => $region,
            "apiType" => "hsa",
            "sandbox" => false,
        ];
        try {
            $client = new Client($config);
            $client->profileId = $credentialDetails['profile_id'];
            $reportRequestDate = date('Y-m-d', strtotime($logData['event_date']));
            $reportDate = str_replace('-', '', $reportRequestDate);
            $sponsoredType = 'sponsoredBrandsVideo';
            $metrics = $this->getMetrics($reportType);
            $recordType = $reportType;
            $creativeType = 'video';
            $result = $this->amazonService->requestReport($client, $reportDate, $metrics, $recordType, null, $creativeType);
            if ($result && $result['success']) {
                $response = Json::decode($result['response'], true);
                $eventDetail = [
                    'report_id' => $response['reportId'],
                    'record_type' => $reportType,
                    'report_status' => $response['status'],
                    'campaign_type' => $sponsoredType,
                    'is_search_term' => 0,
                    'profile_id' => $credentialDetails['profile_id'],
                    'segment' => $creativeType,
                    'tactic_name' => null,
                    'tactic_type' => null,
                    'sync_process' => $eventDetails['sync_process'],
                    'frequency_slot' =>  $eventDetails['frequency_slot'],
                ];
                $eventDetailJson = Json::encode($eventDetail);
                $data = ['event_details' => $eventDetailJson, 'updated_at' => (time() + DELEY_MINITE)];
                $dbConnection->createCommand()->update('system_event_processes', $data, 'id = :id', [':id' => $systemEventId])->execute();
                $message = $sponsoredType . " is requested. | of date " . $reportRequestDate . " of campaignType " . $response['recordType'];
                $this->climateObj->climate()->green($message);
                // called the lambda function
                $lambdaParams = ['user_id' => $user->id, 'system_event_id' => $systemEventId];
                $this->awsHelperObj->callLambda($lambdaParams);
                sleep(5);

            } else {
                if ($result['code'] && $result['code'] == 400) {
                    $response = Json::decode($result['response'], true);
                    $notes = isset($response['details']) ? $response['details']:null;
                    $eventDetail = [
                        'report_id' => null,
                        'record_type' => $reportType,
                        'report_status' => 'FAILED',
                        'campaign_type' => $sponsoredType,
                        'is_search_term' => 0,
                        'profile_id' => $credentialDetails['profile_id'],
                        'segment' => $creativeType,
                        'tactic_name' => null,
                        'tactic_type' => null,
                        'sync_process' => $eventDetails['sync_process'],
                        'frequency_slot' =>  $eventDetails['frequency_slot'],
                    ];
                    $eventDetailJson = Json::encode($eventDetail);
                    $data = [
                        'event_status' => 'FAILED',
                        'event_details' => $eventDetailJson,
                        'status' => 1,
                        'note' => Json::encode($result),
                        'updated_at' => time()
                    ];
                } else {
                    $eventDetail = [
                        'report_id' => null,
                        'record_type' => $reportType,
                        'report_status' => 'UNAUTHORIZED',
                        'campaign_type' => $sponsoredType,
                        'is_search_term' => 0,
                        'profile_id' => $credentialDetails['profile_id'],
                        'segment' => $creativeType,
                        'tactic_name' => null,
                        'tactic_type' => null,
                        'sync_process' => $eventDetails['sync_process'],
                        'frequency_slot' =>  $eventDetails['frequency_slot'],
                    ];
                    $eventDetailJson = Json::encode($eventDetail);
                    $data = [
                        'event_status' => 'UNAUTHORIZED',
                        'event_details' => $eventDetailJson,
                        'status' => 0,
                        'note' => Json::encode($result),
                        'updated_at' => time()
                    ];
                }
                $dbConnection->createCommand()->update('system_event_processes', $data, 'id = :id', [':id' => $systemEventId])->execute();
            }
            $dbConnection->close();
        } catch (\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $cronName = "Something went wrong while request of advertising sponsored brands video report: " . $e->getMessage();
            $this->logHelperObj->userSystemLog($user, $cronName, 'Error', $e->getCode(), $e);
        }

    }

    /**
     * Get advertising report data
     * @param null $reportType
     * @throws \yii\db\Exception
     */
    public function getReportData($id=null, $reportType = null)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->all();
        foreach ($userData as $user) {
            try {
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $dbConnection->open();
                $advertisingCredentials = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE])->queryAll();
                foreach ($advertisingCredentials as $credential) {
                    $credentialDetails = Json::decode($credential['credential_details'], 1);
                    $clientId = $credentialDetails['client_id'];
                    $clientSecret = $credentialDetails['client_secret'];
                    $accessToken = $this->amazonService->getAccessToken($dbConnection, $credential);
                    $config = [
                        "clientId" => $clientId,
                        "clientSecret" => $clientSecret,
                        "accessToken" => $accessToken,
                        "region" => "na",
                        "apiType" => "hsa",
                        "sandbox" => false,
                    ];
                    try {
                        $client = new Client($config);
                        $client->profileId = $credentialDetails['profile_id'];
                        $logAdData = $dbConnection->createCommand("SELECT * FROM `system_event_processes` WHERE  event_status = :event_status AND event_name = :event_name limit 20", [':event_status' => SystemEventProcesses::PENDING_EVENT_STATUS, ':event_name' => 'sponsoredBrandsVideo'])->queryAll();
                        foreach ($logAdData as $logData) {
                            $eventDatails = Json::decode($logData['event_details'], 1);
                            $reportId = $eventDatails['report_id'];
                            $profileId = $eventDatails['profile_id'];
                            $result = $this->amazonService->getReport($client, $reportId);
                            if ($result && $result['success'] && $result['response']) {
                                $response = Json::decode($result['response'], true);
                                if (!empty($response)) {
                                    if ($eventDatails['record_type'] == 'campaigns') {
                                        $saveResult = $this->storeAdvertising->saveAdvertisingCampaignData($user, $response, $logData, $profileId);
                                    }
                                    if ($saveResult) {
                                        $logData['event_status'] = 'DONE';
                                    }
                                } else {
                                    $logData['event_status'] = 'EMPTY';
                                }
                            } else {
                                $logData['event_status'] = 'NOT_FOUND';
                            }
                            $dbConnection->createCommand()->update('system_event_processes', $logData, ['id' => $logData['id']])->execute();
                            $message = "Report ID: " . $reportId . " is saved | for this accont ".$user->name;
                            $this->climateObj->climate()->green($message);
                            sleep(10);
                        }

                    } catch (\Exception $e) {
                        $this->climateObj->climate()->red($e->getMessage());
                    }
                }

                $dbConnection->close();

            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'Get sponsoredBrandsVideo Report', 'Advertising Report', $e->getCode(), $e);
            }

        }

    }

    private function getReportType($reportType)
    {
        if ($reportType == 'campaigns') {
            $adReportType = 'campaigns';
        }
        return $adReportType;
    }

    private function getMetrics($reportType)
    {
        if ($reportType == 'campaigns') {
            $matrics = 'campaignBudget,campaignName,campaignId,campaignBudgetType,campaignStatus,impressions,clicks,cost,attributedSales14d,attributedSales14dSameSKU,attributedConversions14d,attributedConversions14dSameSKU';
        }
        return $matrics;
    }
}
