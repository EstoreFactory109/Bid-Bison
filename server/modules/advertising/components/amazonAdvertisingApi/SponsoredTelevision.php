<?php

namespace app\modules\advertising\components\amazonAdvertisingApi;

use app\components\AwsHelper;
use app\components\ClimateHelper;
use app\components\DateHelper;
use app\components\DbHelper;
use app\models\Apps;
use app\modules\advertising\components\amazonAdvertising\Client;
use app\components\LogHelper;
use app\models\User;
use Carbon\Carbon;
use yii\base\Component;
use yii\db\Connection;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

class SponsoredTelevision extends Component
{
    protected $amazonService;
    protected $logHelperObj, $dbHelperObj, $dateHelperObj, $climateObj, $awsHelperObj;

    public function __construct($config = [])
    {
        $this->amazonService = (new AmazonAdvertisingService());
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        $this->dateHelperObj = (new DateHelper());
        $this->climateObj = new ClimateHelper();
        $this->awsHelperObj = (new AwsHelper());
        parent::__construct($config);
    }


    /**
     * @param $userId
     * @param $logData
     * @return void
     * @throws \yii\db\Exception
     */
    public function requestReport($userId, $logData = null)
    {
        $user = User::find()->andFilterWhere(['id' => $userId])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->one();

        $eventDetails = json_decode($logData['event_details'], 1);
        $reportType = $eventDetails['record_type'];
        $reportTypeId = $this->getReportTypeId($reportType);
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
            "apiType" => "sp", // Sponsored Product
            "sandbox" => false,
        ];
        try {
            $client = new Client($config);
            $client->profileId = $credentialDetails['profile_id'];
            $reportRequestDate = date('Y-m-d',strtotime($logData['event_date']));
            $groupBy = $this->getGroupBy($reportType);
            $adProduct = 'SPONSORED_TELEVISION';

            $columns = $this->getColumns($reportType);
            $filters = $this->getFilters($reportType);
            $reportName = $reportType . "_daily_" . $reportRequestDate . "_report";
            $requestData = [
                'reportName' => $reportName,
                'startDate' => $reportRequestDate,
                'endDate' => $reportRequestDate,
                'adProduct' => $adProduct,
                'groupBy' => $groupBy,
                'filters' => $filters,
                'columns' => $columns,
                'reportTypeId' => $reportTypeId,
                'timeUnit' => 'DAILY'
            ];
            $result = $this->amazonService->requestV3Report($client, $requestData);
            if ($result && $result['success']) {
                $response = Json::decode($result['response'], true);
                $configuration = $response['configuration'];
                $reportTypeId = $configuration['reportTypeId'];
                $eventDetail = [
                    'report_id' => $response['reportId'],
                    'record_type' => $reportType,
                    'report_status' => $response['status'],
                    'campaign_type' => $adProduct,
                    'profile_id' => $credentialDetails['profile_id'],
                    'tactic_name' => null,
                    'tactic_type' => null,
                    'sync_process' => $eventDetails['sync_process'],
                    'frequency_slot' =>  $eventDetails['frequency_slot'],
                ];
                $eventDetailJson = Json::encode($eventDetail);
                $data = ['event_details' => $eventDetailJson, 'updated_at' => (time() + DELEY_MINITE)];//manually status add
                $dbConnection->createCommand()->update('system_event_processes', $data, 'id = :id', [':id' => $systemEventId])->execute();
                $message = $adProduct . " is requested. | of date " . $reportRequestDate . " of campaignType " . $reportTypeId . " of System event Id ".$systemEventId;
                $this->climateObj->climate()->green($message);
                $lambdaParams = ['user_id' => $user->id, 'system_event_id' => $systemEventId];
                $this->awsHelperObj->callLambda($lambdaParams);
                sleep(2);

            } else {
                if ($result['code'] && $result['code'] == 400) {
                    $response = Json::decode($result['response'], true);
                    $notes = isset($response['details']) ? $response['details']:null;
                    $eventDetail = [
                        'report_id' => null,
                        'record_type' => $reportType,
                        'report_status' => 'FAILED',
                        'campaign_type' => $adProduct,
                        'profile_id' => $credentialDetails['profile_id'],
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
                        'note' => $notes,
                        'updated_at' => time()
                    ];
                } else {
                    $eventDetail = [
                        'report_id' => null,
                        'record_type' => $reportType,
                        'report_status' => 'UNAUTHORIZED',
                        'campaign_type' => $adProduct,
                        'profile_id' => $credentialDetails['profile_id'],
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
                        'updated_at' => (time() + DELEY_MINITE)
                    ];
                }
                $dbConnection->createCommand()->update('system_event_processes', $data, 'id = :id', [':id' => $systemEventId])->execute();
            }
            $dbConnection->close();

        } catch (\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $cronName = "Something went wrong while request of advertising sponsored products report: " . $e->getMessage();
            $this->logHelperObj->userSystemLog($user, $cronName, 'Error', $e->getCode(), $e);
        }

    }


    private function getColumns($reportTypeId)
    {
        $columns =[];
        if ($reportTypeId == 'stCampaigns') {
            $columns = [
                "addToCart",
                "addToCartClicks",
                "addToCartViews",
                "brandedSearches",
                "brandedSearchesClicks",
                "brandedSearchesViews",
                "clicks",
                "clickThroughRate",
                "cost",
                "costPerThousandImpressions",
                "date",
                "detailPageViews",
                "detailPageViewsClicks",
                "detailPageViewsViews",
                "impressions",
                "newToBrandDetailPageViewClicks",
                "newToBrandDetailPageViews",
                "newToBrandDetailPageViewViews",
                "newToBrandPurchases",
                "newToBrandPurchasesClicks",
                "newToBrandPurchasesViews",
                "newToBrandSales",
                "newToBrandSalesClicks",
                "newToBrandSalesViews",
                "portfolioId",
                "purchases",
                "purchasesClicks",
                "purchasesViews",
                "roas",
                "sales",
                "salesClicks",
                "salesViews",
                "unitsSold",
                "unitsSoldClicks",
                "unitsSoldViews",
                "videoCompleteViews",
                "videoFirstQuartileViews",
                "videoMidpointViews",
                "videoThirdQuartileViews",
                "campaignName",
                "campaignId",
                "campaignStatus",
                "campaignBudgetAmount",
                "campaignBudgetType",
                "campaignBudgetCurrencyCode"
             ];
        } else if ($reportTypeId == 'stTargeting') {
            $columns = [
                "addToCart",
                "addToCartClicks",
                "addToCartViews",
                "brandedSearches",
                "brandedSearchesClicks",
                "brandedSearchesViews",
                "clicks",
                "clickThroughRate",
                "cost",
                "costPerThousandImpressions",
                "date",
                "detailPageViews",
                "detailPageViewsClicks",
                "detailPageViewsViews",
                //"endDate",
                "impressions",
                "keyword",
                "keywordBid",
                "keywordId",
                "keywordType",
                "matchType",
                "newToBrandDetailPageViewClicks",
                "newToBrandDetailPageViews",
                "newToBrandDetailPageViewViews",
                "newToBrandPurchases",
                "newToBrandPurchasesClicks",
                "newToBrandPurchasesViews",
                "newToBrandSales",
                "newToBrandSalesClicks",
                "newToBrandSalesViews",
                "portfolioId",
                "purchases",
                "purchasesClicks",
                "purchasesViews",
                "roas",
                "sales",
                "salesClicks",
                "salesViews",
                //"startDate",
                "targetingText",
                "unitsSold",
                "unitsSoldClicks",
                "unitsSoldViews",
                "videoCompleteViews",
                "videoFirstQuartileViews",
                "videoMidpointViews",
                "videoThirdQuartileViews"
            ];
        }

        return $columns;
    }

    private function getGroupBy($reportTypeId)
    {
        $groupBy = [];
        if ($reportTypeId == 'stCampaigns') {
            $groupBy = ["campaign"];
        } else if ($reportTypeId == 'adGroups') {
            $groupBy = ["campaign", "adGroup"];
        } else if ($reportTypeId == 'keywords') {
            $groupBy = ["targeting"];
        } else if ($reportTypeId == 'spSearchTerm') {
            $groupBy = ["searchTerm"];
        } else if ($reportTypeId == 'spTargeting') {
            $groupBy = ["targeting"];
        } else if ($reportTypeId == 'campaignPlacement') {
            $groupBy = ["campaign", "campaignPlacement"];
        } else if ($reportTypeId == 'spPurchasedProduct') {
            $groupBy = ["asin"];
        } else if ($reportTypeId == 'spAdvertisedProduct') {
            $groupBy = ["advertiser"];
        } else if ($reportTypeId == 'sbPurchasedProduct') {
            $groupBy = ["purchasedAsin"];
        } else if ($reportTypeId == 'stTargeting') {
            $groupBy = ["campaign"];
        }
        return $groupBy;
    }

    private function getReportTypeId($reportName)
    {
        if (in_array($reportName, ['stCampaigns', 'campaignPlacement', 'adGroups'])) {
            $reportTypeId = 'stCampaigns';
        } else if (in_array($reportName, ['keywords', 'spTargeting'])) {
            $reportTypeId = 'spTargeting';
        } else {
            $reportTypeId = $reportName;
        }
        return $reportTypeId;
    }

    private function getFilters($reportName)
    {
        $filters = [];
        if ($reportName == 'keywords') {
            $filters = [
                "field" => "keywordType",
                "values" => ["BROAD", "PHRASE", "EXACT"]
            ];
        }
        if ($reportName == 'keywords') {
            $filters = [
                "field" => "keywordType",
                "values" => ["BROAD", "PHRASE", "EXACT"]
            ];
        } else if ($reportName == 'spTargeting') {
            $filters = [
                ["field" => "keywordType",
                    "values" => ["TARGETING_EXPRESSION", "TARGETING_EXPRESSION_PREDEFINED"]
                ],
                ["field" => "adKeywordStatus",
                    "values" => ["ENABLED", "PAUSED", "ARCHIVED"]
                ]
            ];
        } else if ($reportName == 'spSearchTerm') {
            $filters = [
                "field" => "keywordType",
                "values" => ["BROAD",
                    "PHRASE",
                    "EXACT",
                    "TARGETING_EXPRESSION",
                    "TARGETING_EXPRESSION_PREDEFINED"]
            ];
        }
        return $filters;
    }
}
