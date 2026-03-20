<?php

namespace app\modules\advertising\components\amazonAdvertisingApi;

use app\components\AwsHelper;
use app\models\Apps;
use app\modules\advertising\components\amazonAdvertising\Client;
use app\components\ClimateHelper;
use app\components\DateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\models\User;
use yii\base\Component;
use yii\db\Connection;
use yii\helpers\Json;

class ImportBrandAdReport extends Component
{
    protected $amazonService;
    protected $storeAdvertising, $logHelperObj, $dbHelperObj, $dateHelperObj, $climateObj,$awsHelperObj;

    const SP_CAMPAIGNS = 'campaigns';

    const SP_AD_GROUPS = 'adGroups';

    const SP_KEYWORDS = 'keywords';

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
            $sponsoredType = 'sponsoredBrands';
            $metrics = $this->getMetrics($reportType);
            $recordType = $reportType;
            $result = $this->amazonService->requestReport($client, $reportDate, $metrics, $recordType);
            if ($result && $result['success']) {
                $response = Json::decode($result['response'], true);
                $eventDetail = [
                    'report_id' => $response['reportId'],
                    'record_type' => $reportType,
                    'report_status' => $response['status'],
                    'campaign_type' => $sponsoredType,
                    'is_search_term' => 0,
                    'segment' => null,
                    'profile_id' => $credentialDetails['profile_id'],
                    'tactic_name' => null,
                    'tactic_type' => null,
                    'sync_process' => $eventDetails['sync_process'],
                    'frequency_slot' =>  $eventDetails['frequency_slot'],
                ];
                $eventDetailJson = Json::encode($eventDetail);
                $data = ['event_details' => $eventDetailJson, 'updated_at' => (time() + DELEY_MINITE)];
                $dbConnection->createCommand()->update('system_event_processes', $data, 'id = :id', [':id' => $systemEventId])->execute();

                // called the lambda function
                $lambdaParams = ['user_id' => $user->id, 'system_event_id' => $systemEventId];
                $this->awsHelperObj->callLambda($lambdaParams);
                sleep(5);

                $message = $sponsoredType . " is requested. | of date " . $reportRequestDate . " of campaignType " . $response['recordType'];
                $this->climateObj->climate()->green($message);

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
                        'segment' => null,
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
                        'segment' => null,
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
                        'note' => Json::encode($result),
                        'updated_at' => time()
                    ];
                }
                $dbConnection->createCommand()->update('system_event_processes', $data, 'id = :id', [':id' => $systemEventId])->execute();

            }
            $dbConnection->close();


        } catch (\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $cronName = "Something went wrong while request of advertising sponsored brands report: " . $e->getMessage();
            $this->logHelperObj->userSystemLog($user, $cronName, 'Error', $e->getCode(), $e);
        }
    }

    /**
     * Get advertising report data
     * @param null $reportType
     * @throws \yii\db\Exception
     */
    public function getReportData($id, $reportType = null)
    {
        $userData = User::find()->andFilterWhere(['u_id' => $id])
            ->andWhere(['AND', ['IS NOT', 'u_db_name', null], ['<>', 'u_db_name', '']])
            ->andWhere(['u_type' => User::ROLE_USER])
            ->all();
        foreach ($userData as $user) {
            try {
                $userId = $user->u_id;
                $advertisingData = UserAdvertisingCredentials::find()
                    ->andWhere(['uac_user_id' => $userId])
                    ->all();
                $dbConnection = new Connection([
                    'dsn' => 'mysql:host=' . DB_HOST . ';port=' . DB_PORT . ';dbname=' . $user->u_db_name,
                    'username' => DB_USERNAME,
                    'password' => DB_PASSWORD,
                    'charset' => 'utf8',
                ]);
                $dbConnection->open();
                foreach ($advertisingData as $adCredential) {
                    $clientId = $adCredential->uac_client_id;
                    $clientSecret = $adCredential->uac_client_secret;
                    $accessToken = $this->amazonService->getAccessToken($adCredential->uac_user_id, $clientId, $clientSecret);
                    $config = [
                        "clientId" => $clientId,
                        "clientSecret" => $clientSecret,
                        "accessToken" => $accessToken,
                        "region" => "na",
                        "apiType" => "hsa",
                        "sandbox" => false,
                    ];
                    $client = new Client($config);
                    $client->profileId = $adCredential->uac_profile_id;
                    $reportAdType = $this->getReportType($reportType);
                    AdvertisingReportLog::setDb($user->u_db_name);
                    $adLogData = AdvertisingReportLog::find()
                        ->andWhere(['is_done' => 0, 'record_type' => $reportAdType, 'campaign_type' => 'sponsoredBrands'])
                        ->limit(20)
                        ->asArray()
                        ->all();
                    if ($adLogData) {
                        foreach ($adLogData as $logData) {
                            $result = $this->amazonService->getReport($client, $logData['report_id']);
                            if ($result && $result['success'] && $result['response']) {
                                $response = Json::decode($result['response'], true);
                                if (!empty($response)) {
                                    if ($logData['record_type'] == 'campaign') {
                                        $saveResult = $this->storeAdvertising->saveAdvertisingCampaignData($user, $response, $logData);
                                    }
                                    if ($logData['record_type'] == 'adGroup') {
                                        $saveResult = $this->storeAdvertising->saveAdvertisingAdGroupData($user, $response, $logData);
                                    }
                                    if ($logData['record_type'] == 'keyword') {
                                        $saveResult = $this->storeAdvertising->saveAdvertisingKeywordData($user, $response, $logData);
                                    }
                                    if ($saveResult) {
                                        $logData['is_done'] = 1;
                                        $logData['report_status'] = 'DONE';
                                    }
                                } else {
                                    $logData['is_done'] = 1;
                                    $logData['report_status'] = 'EMPTY';
                                }
                            } else {
                                $logData['is_done'] = 1;
                                $logData['report_status'] = 'NOT_FOUND';
                            }
                            $saveStatus = $dbConnection->createCommand()->update('advertising_report_log', $logData, ['id' => $logData['id']])->execute();
                            echo "Report ID: " . $logData['report_id'] . " is saved | ";
                            sleep(10);
                        }
                    }
                }
                $dbConnection->close();

            } catch (\Exception $e) {
                $cronName = "Something went wrong while get sponsoredBrands reports : " . $reportType . " " . $e->getMessage();
                $this->logHelperObj->systemLog($cronName, 4, $user, $e);
            }

        }

    }

    private function getReportType($reportType)
    {
        if ($reportType == 'campaigns') {
            $adReportType = 'campaigns';
        } else if ($reportType == 'adGroups') {
            $adReportType = 'adGroups';
        } else if ($reportType == 'keywords') {
            $adReportType = 'keywords';
        }
        return $adReportType;
    }

    private function getMetrics($reportType)
    {
        if ($reportType == 'campaigns') {
            $matrics = 'campaignBudget,campaignName,campaignId,campaignRuleBasedBudget,applicableBudgetRuleId,applicableBudgetRuleName,campaignBudgetType,campaignStatus,impressions,clicks,cost,attributedDetailPageViewsClicks14d,attributedSales14d,attributedSales14dSameSKU,attributedConversions14d,attributedConversions14dSameSKU,attributedOrdersNewToBrand14d,attributedOrdersNewToBrandPercentage14d,attributedOrderRateNewToBrand14d,attributedSalesNewToBrand14d,attributedSalesNewToBrandPercentage14d,attributedUnitsOrderedNewToBrand14d,attributedUnitsOrderedNewToBrandPercentage14d,unitsSold14d,dpv14d';
        } else if ($reportType == 'adGroups') {
            $matrics = 'campaignId,campaignName,campaignBudget,campaignBudgetType,campaignStatus,adGroupName,adGroupId,impressions,clicks,cost,attributedDetailPageViewsClicks14d,attributedSales14d,attributedSales14dSameSKU,attributedConversions14d,attributedConversions14dSameSKU,attributedOrdersNewToBrand14d,attributedOrdersNewToBrandPercentage14d,attributedOrderRateNewToBrand14d,attributedSalesNewToBrand14d,attributedSalesNewToBrandPercentage14d,attributedUnitsOrderedNewToBrand14d,attributedUnitsOrderedNewToBrandPercentage14d,unitsSold14d,dpv14d';
        } else if ($reportType == 'keywords') {
            $matrics = 'campaignId,campaignName,campaignBudget,adGroupId,adGroupName,campaignBudgetType,campaignStatus,keywordId,keywordStatus,searchTermImpressionRank,targetingExpression,targetingText,targetingType,keywordBid,keywordText,matchType,impressions,clicks,cost,attributedDetailPageViewsClicks14d,attributedSales14d,attributedSales14dSameSKU,attributedConversions14d,attributedConversions14dSameSKU,attributedOrdersNewToBrand14d,attributedOrdersNewToBrandPercentage14d,attributedOrderRateNewToBrand14d,attributedSalesNewToBrand14d,attributedSalesNewToBrandPercentage14d,attributedUnitsOrderedNewToBrand14d,attributedUnitsOrderedNewToBrandPercentage14d,unitsSold14d,dpv14d';
        }
        return $matrics;
    }

    /**
     * @param $userId
     * @param $logData
     * @return void
     * @throws \yii\db\Exception
     */
    public function requestReportV3($userId, $logData = null)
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
            $reportRequestDate = date('Y-m-d', strtotime($logData['event_date']));
            $groupBy = $this->getGroupBy($reportType);
            $adProduct = 'SPONSORED_BRANDS';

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
                    'frequency_slot' => $eventDetails['frequency_slot'],
                ];
                $eventDetailJson = Json::encode($eventDetail);
                $data = ['event_details' => $eventDetailJson, 'updated_at' => (time() + DELEY_MINITE)];//manually status add
                $dbConnection->createCommand()->update('system_event_processes', $data, 'id = :id', [':id' => $systemEventId])->execute();
                $message = $adProduct . " is requested. | of date " . $reportRequestDate . " of campaignType " . $reportTypeId . "of System event Id " . $systemEventId;
                $this->climateObj->climate()->green($message);
                $lambdaParams = ['user_id' => $user->id, 'system_event_id' => $systemEventId];
                $this->awsHelperObj->callLambda($lambdaParams);
                sleep(2);

            } else {
                if ($result['code'] && $result['code'] == 400) {
                    $response = Json::decode($result['response'], true);
                    $notes = isset($response['details']) ? $response['details'] : null;
                    $eventDetail = [
                        'report_id' => null,
                        'record_type' => $reportType,
                        'report_status' => 'FAILED',
                        'campaign_type' => $adProduct,
                        'profile_id' => $credentialDetails['profile_id'],
                        'tactic_name' => null,
                        'tactic_type' => null,
                        'sync_process' => $eventDetails['sync_process'],
                        'frequency_slot' => $eventDetails['frequency_slot'],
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
                        'frequency_slot' => $eventDetails['frequency_slot'],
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
            $cronName = "Something went wrong while request of advertising sponsored brands report: " . $e->getMessage();
            $this->logHelperObj->userSystemLog($user, $cronName, 'Error', $e->getCode(), $e);
        }

    }

    private function getReportTypeId($reportName)
    {
        if (in_array($reportName, ['sbCampaigns','adGroups'])) {
            $reportTypeId = 'sbCampaigns';
        } else if (in_array($reportName, ['keywords', 'sbTargeting'])) {
            $reportTypeId = 'sbTargeting';
        } else {
            $reportTypeId = $reportName;
        }
        return $reportTypeId;
    }

    private function getGroupBy($reportTypeId)
    {
        $groupBy = [];
        if ($reportTypeId == 'sbCampaigns' || $reportTypeId == 'sbGrossAndInvalids') {
            $groupBy = ["campaign"];
        } else if ($reportTypeId == 'sbTargeting' || $reportTypeId == 'keywords') {
            $groupBy = ["targeting"];
        } else if ($reportTypeId == 'sbPurchasedProduct') {
            $groupBy = ["purchasedAsin"];
        } else if ($reportTypeId == 'sbCampaignPlacement') {
            $groupBy = ["campaignPlacement"];
        } else if ($reportTypeId == 'sbAdGroup') {
            $groupBy = ["adGroup"];
        } else if ($reportTypeId == 'sbSearchTerm') {
            $groupBy = ["searchTerm"];
        }
        return $groupBy;
    }

    private function getColumns($reportTypeId)
    {
        $columns =[];
        if ($reportTypeId == 'sbCampaigns') {
            $columns = [
                "addToCart",
                "addToCartClicks",
                "addToCartRate",
                "brandedSearches",
                "brandedSearchesClicks",
                "campaignBudgetAmount",
                "campaignBudgetCurrencyCode",
                "campaignBudgetType",
                "campaignId",
                "campaignName",
                "campaignStatus",
                "clicks",
                "cost",
                "costType",
                "date",
                "detailPageViews",
                "detailPageViewsClicks",
                "eCPAddToCart",
                "impressions",
                "newToBrandDetailPageViewRate",
                "newToBrandDetailPageViews",
                "newToBrandDetailPageViewsClicks",
                "newToBrandECPDetailPageView",
                "newToBrandPurchases",
                "newToBrandPurchasesClicks",
                "newToBrandPurchasesPercentage",
                "newToBrandPurchasesRate",
                "newToBrandSales",
                "newToBrandSalesClicks",
                "newToBrandSalesPercentage",
                "newToBrandUnitsSold",
                "newToBrandUnitsSoldClicks",
                "newToBrandUnitsSoldPercentage",
                "purchases",
                "purchasesClicks",
                "purchasesPromoted",
                "sales",
                "salesClicks",
                "salesPromoted",
                "topOfSearchImpressionShare",
                "unitsSold",
                "unitsSoldClicks",
                "video5SecondViewRate",
                "video5SecondViews",
                "videoCompleteViews",
                "videoFirstQuartileViews",
                "videoMidpointViews",
                "videoThirdQuartileViews",
                "videoUnmutes",
                "viewabilityRate",
                "viewableImpressions",
                "viewClickThroughRate",
            ];
        } else if ($reportTypeId == 'sbTargeting' || $reportTypeId == 'keywords') {
            $columns = [
                "addToCart",
                "addToCartClicks",
                "addToCartRate",
                "adGroupId",
                "adGroupName",
                "brandedSearches",
                "brandedSearchesClicks",
                "campaignBudgetAmount",
                "campaignBudgetCurrencyCode",
                "campaignBudgetType",
                "campaignId",
                "campaignName",
                "campaignStatus",
                "clicks",
                "cost",
                "costType",
                "date",
                "detailPageViews",
                "detailPageViewsClicks",
                "eCPAddToCart",
                "impressions",
                "keywordBid",
                "keywordId",
                "adKeywordStatus",
                "keywordText",
                "keywordType",
                "matchType",
                "newToBrandDetailPageViewRate",
                "newToBrandDetailPageViews",
                "newToBrandDetailPageViewsClicks",
                "newToBrandECPDetailPageView",
                "newToBrandPurchases",
                "newToBrandPurchasesClicks",
                "newToBrandPurchasesPercentage",
                "newToBrandPurchasesRate",
                "newToBrandSales",
                "newToBrandSalesClicks",
                "newToBrandSalesPercentage",
                "newToBrandUnitsSold",
                "newToBrandUnitsSoldClicks",
                "newToBrandUnitsSoldPercentage",
                "purchases",
                "purchasesClicks",
                "purchasesPromoted",
                "unitsSold",
                "sales",
                "salesClicks",
                "salesPromoted",
                "targetingExpression",
                "targetingId",
                "targetingText",
                "targetingType",
                "topOfSearchImpressionShare"
            ];
        }else if ($reportTypeId == 'sbPurchasedProduct') {
            $columns = [
                "campaignId",
                "adGroupId",
                "date",
                "campaignBudgetCurrencyCode",
                "campaignName",
                "campaignPriceTypeCode",
                "adGroupName",
                "attributionType",
                "purchasedAsin",
                "ordersClicks14d",
                "productName",
                "productCategory",
                "sales14d",
                "salesClicks14d",
                "orders14d",
                "unitsSold14d",
                "newToBrandSales14d",
                "newToBrandPurchases14d",
                "newToBrandUnitsSold14d",
                "newToBrandSalesPercentage14d",
                "newToBrandPurchasesPercentage14d",
                //"newToBrandUnitsSoldPercentage14d".
                //"unitsSoldClicks14d",
            ];
        } else if($reportTypeId == 'sbCampaignPlacement') {
            $columns = [
                "addToCart",
                "addToCartClicks",
                "addToCartRate",
                "brandedSearches",
                "brandedSearchesClicks",
                "campaignBudgetAmount",
                "campaignBudgetCurrencyCode",
                "campaignBudgetType",
                "campaignId",
                "campaignName",
                "campaignStatus",
                "clicks",
                "cost",
                "costType",
                "date",
                "detailPageViews",
                "detailPageViewsClicks",
                "eCPAddToCart",
                "impressions",
                "newToBrandDetailPageViewRate",
                "newToBrandDetailPageViews",
                "newToBrandDetailPageViewsClicks",
                "newToBrandECPDetailPageView",
                "newToBrandPurchases",
                "newToBrandPurchasesClicks",
                "newToBrandPurchasesPercentage",
                "newToBrandPurchasesRate",
                "newToBrandSales",
                "newToBrandSalesClicks",
                "newToBrandSalesPercentage",
                "newToBrandUnitsSold",
                "newToBrandUnitsSoldClicks",
                "newToBrandUnitsSoldPercentage",
                "purchases",
                "purchasesClicks",
                "purchasesPromoted",
                "sales",
                "salesClicks",
                "salesPromoted",
                "unitsSold",
                "unitsSoldClicks",
                "video5SecondViewRate",
                "video5SecondViews",
                "videoCompleteViews",
                "videoFirstQuartileViews",
                "videoMidpointViews",
                "videoThirdQuartileViews",
                "videoUnmutes",
                "viewabilityRate",
                "viewableImpressions",
                "viewClickThroughRate",
                "placementClassification"
            ];
        } else if($reportTypeId == 'sbAdGroup') {
            $columns = [
                "addToCart",
                "addToCartClicks",
                "addToCartRate",
                "adGroupId",
                "adGroupName",
                "adStatus",
                "brandedSearches",
                "brandedSearchesClicks",
                "campaignBudgetAmount",
                "campaignBudgetCurrencyCode",
                "campaignBudgetType",
                "campaignId",
                "campaignName",
                "campaignStatus",
                "clicks",
                "cost",
                "costType",
                "date",
                "detailPageViews",
                "detailPageViewsClicks",
                "eCPAddToCart",
                //"endDate",
                "impressions",
                "newToBrandDetailPageViewRate",
                "newToBrandDetailPageViews",
                "newToBrandDetailPageViewsClicks",
                "newToBrandECPDetailPageView",
                "newToBrandPurchases",
                "newToBrandPurchasesClicks",
                "newToBrandPurchasesPercentage",
                "newToBrandPurchasesRate",
                "newToBrandSales",
                "newToBrandSalesClicks",
                "newToBrandSalesPercentage",
                "newToBrandUnitsSold",
                "newToBrandUnitsSoldClicks",
                "newToBrandUnitsSoldPercentage",
                "purchases",
                "purchasesClicks",
                "purchasesPromoted",
                "sales",
                "salesClicks",
                "salesPromoted",
                //"startDate",
                "unitsSold",
                "unitsSoldClicks",
                "video5SecondViewRate",
                "video5SecondViews",
                "videoCompleteViews",
                "videoFirstQuartileViews",
                "videoMidpointViews",
                "videoThirdQuartileViews",
                "videoUnmutes",
                "viewabilityRate"
            ];
        } else if($reportTypeId == 'sbSearchTerm') {
            $columns = [
                "adGroupId",
                "adGroupName",
                "campaignBudgetAmount",
                "campaignBudgetCurrencyCode",
                "campaignBudgetType",
                "campaignId",
                "campaignName",
                "campaignStatus",
                "clicks",
                "cost",
                "costType",
                "date",
                "impressions",
                "keywordBid",
                "keywordId",
                "keywordText",
                "matchType",
                "adKeywordStatus",
                "purchases",
                "purchasesClicks",
                "sales",
                "salesClicks",
                "searchTerm",
                "unitsSold",
                "video5SecondViewRate",
                "video5SecondViews",
                "videoCompleteViews",
                "videoFirstQuartileViews",
                "videoMidpointViews",
                "videoThirdQuartileViews",
                "videoUnmutes",
                "viewabilityRate",
                "viewableImpressions",
                "viewClickThroughRate",
            ];
        } else if ($reportTypeId == 'sbGrossAndInvalids') {
            $columns = [
                'campaignName',
                'campaignStatus',
                'clicks',
                'date',
                'grossClickThroughs',
                'grossImpressions',
                'impressions',
                'invalidClickThroughRate',
                'invalidClickThroughs',
                'invalidImpressionRate',
                'invalidImpressions',
            ];
        }

        return $columns;
    }

    private function getFilters($reportName)
    {
        $filters = [];
        if ($reportName == 'keywords') {
            $filters = [
                "field" => "keywordType",
                "values" => ["BROAD", "PHRASE", "EXACT"]
            ];
        } else if ($reportName == 'sbTargeting') {
            $filters = [
                ["field" => "keywordType",
                    "values" => ["BROAD", "PHRASE", "EXACT", "TARGETING_EXPRESSION", "TARGETING_EXPRESSION_PREDEFINED"]
                ],
                ["field" => "adKeywordStatus",
                    "values" => ["ENABLED", "PAUSED", "ARCHIVED"]
                ]
            ];
        }
        return $filters;
    }


}
