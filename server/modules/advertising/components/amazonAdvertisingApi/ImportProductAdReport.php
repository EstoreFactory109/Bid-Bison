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

class ImportProductAdReport extends Component
{
    protected $amazonService;
    protected $storeAdvertising, $logHelperObj, $dbHelperObj, $dateHelperObj, $climateObj, $awsHelperObj;

    const SP_PRODUCT_ADS = 'productAds';

    const SP_CAMPAIGNS = 'campaigns';

    const SP_AD_GROUPS = 'adGroups';

    const SP_KEYWORDS = 'keywords';

    const SP_SEARCH_TERM = 'search_term';

    const SP_TARGETS = 'targets';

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
            $adProduct = 'SPONSORED_PRODUCTS';
            if ($reportTypeId == 'sbPurchasedProduct') {
                $sponsoredType = 'sponsoredBrands';
                $adProduct = 'SPONSORED_BRANDS';
            } else {
                $sponsoredType = 'sponsoredProducts';
            }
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
                    'campaign_type' => $sponsoredType,
                    'profile_id' => $credentialDetails['profile_id'],
                    'tactic_name' => null,
                    'tactic_type' => null,
                    'sync_process' => $eventDetails['sync_process'],
                    'frequency_slot' =>  $eventDetails['frequency_slot'],
                ];
                $eventDetailJson = Json::encode($eventDetail);
                $data = ['event_details' => $eventDetailJson, 'updated_at' => (time() + DELEY_MINITE)];//manually status add
                $dbConnection->createCommand()->update('system_event_processes', $data, 'id = :id', [':id' => $systemEventId])->execute();
                $message = $sponsoredType . " is requested. | of date " . $reportRequestDate . " of campaignType " . $reportTypeId;
                $this->climateObj->climate()->green($message);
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
                        'note' => Json::encode($result),
                        'updated_at' => time()
                    ];
                } else {
                    $eventDetail = [
                        'report_id' => null,
                        'record_type' => $reportType,
                        'report_status' => 'UNAUTHORIZED',
                        'campaign_type' => $sponsoredType,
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
                        'note' => Json::encode($result),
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
                $dbConnection = new Connection([
                    'dsn' => 'mysql:host=' . DB_HOST . ';port=' . DB_PORT . ';dbname=' . $user->u_db_name,
                    'username' => DB_USERNAME,
                    'password' => DB_PASSWORD,
                    'charset' => 'utf8',
                ]);
                $dbConnection->open();
                $advertisingData = UserAdvertisingCredentials::find()
                    ->andWhere(['uac_user_id' => $userId])
                    ->all();
                foreach ($advertisingData as $adCredential) {
                    $clientId = $adCredential->uac_client_id;
                    $clientSecret = $adCredential->uac_client_secret;
                    $accessToken = $this->amazonService->getAccessToken($adCredential->uac_user_id, $clientId, $clientSecret);
                    $config = [
                        "clientId" => $clientId,
                        "clientSecret" => $clientSecret,
                        "accessToken" => $accessToken,
                        "region" => "na",
                        "apiType" => "sp",
                        "sandbox" => false,
                    ];
                    $client = new Client($config);
                    $client->profileId = $adCredential->uac_profile_id;
                    $reportAdType = $this->getReportType($reportType);
                    AdvertisingReportLog::setDb($user->u_db_name);
                    $adLogData = AdvertisingReportLog::find()
                        ->andWhere(['is_done' => 0, 'record_type' => $reportAdType, 'campaign_type' => 'sponsoredProducts'])
                        ->limit(10)
                        ->asArray()
                        ->all();

                    if ($adLogData) {
                        foreach ($adLogData as $logData) {
                            $result = $this->amazonService->getReport($client, $logData['report_id']);

                            if ($result && $result['success'] && $result['response']) {
                                $response = Json::decode($result['response'], true);
                                if (!empty($response)) {
                                    if ($logData['record_type'] == 'productAd') {
                                        $saveResult = $this->storeAdvertising->saveAdvertisingProductData($user, $response, $logData);
                                    }
                                    if ($logData['record_type'] == 'campaign') {
                                        $saveResult = $this->storeAdvertising->saveAdvertisingCampaignData($user, $response, $logData);
                                    }
                                    if ($logData['record_type'] == 'adGroup') {
                                        $saveResult = $this->storeAdvertising->saveAdvertisingAdGroupData($user, $response, $logData);
                                    }
                                    if ($logData['record_type'] == 'keyword' && $logData['is_customer_term'] == 0) {
                                        $saveResult = $this->storeAdvertising->saveAdvertisingKeywordData($user, $response, $logData);
                                    }
                                    if ($logData['record_type'] == 'keyword' && $logData['is_customer_term'] == 1) {
                                        $saveResult = $this->storeAdvertising->saveAdvertisingSearchTermData($user, $response, $logData);
                                    }
                                    if ($logData['record_type'] == 'targets') {
                                        $saveResult = $this->storeAdvertising->saveAdvertisingTargetData($user, $response, $logData);
                                    }
                                    if ($logData['record_type'] == 'asins' || $logData['record_type'] == 'otherAsin') {
                                        $saveResult = $this->storeAdvertising->saveAdvertisingProductAsinData($user, $response, $logData);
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
                $cronName = "Something went wrong while get sponsoredProduct reports : " . $reportType . " " . $e->getMessage();
                $this->logHelperObj->systemLog($cronName, 4, $user, $e);
            }

        }
        echo "Done!";
    }

    private function getColumns($reportTypeId)
    {
        if ($reportTypeId == 'spCampaigns') {
            $columns = ["impressions",
                "clicks",
                "cost",
                "purchases1d",
                "purchases7d",
                "purchases14d",
                "purchases30d",
                "purchasesSameSku1d",
                "purchasesSameSku7d",
                "purchasesSameSku14d",
                "purchasesSameSku30d",
                "unitsSoldClicks1d",
                "unitsSoldClicks7d",
                "unitsSoldClicks14d",
                "unitsSoldClicks30d",
                "sales1d",
                "sales7d",
                "sales14d",
                "sales30d",
                "attributedSalesSameSku1d",
                "attributedSalesSameSku7d",
                "attributedSalesSameSku14d",
                "attributedSalesSameSku30d",
                "unitsSoldSameSku1d",
                "unitsSoldSameSku7d",
                "unitsSoldSameSku14d",
                "unitsSoldSameSku30d",
                "kindleEditionNormalizedPagesRead14d",
                "kindleEditionNormalizedPagesRoyalties14d",
                "topOfSearchImpressionShare",
                "date",
                "campaignBiddingStrategy",
                "costPerClick",
                "clickThroughRate",
                "spend",
                "campaignName",
                "campaignId",
                "campaignStatus",
                "campaignBudgetType",
                "campaignBudgetAmount",
                "campaignRuleBasedBudgetAmount",
                "campaignApplicableBudgetRuleId",
                "campaignApplicableBudgetRuleName",
                "campaignBudgetCurrencyCode"];
        } else if ($reportTypeId == 'adGroups') {
            $columns = ["impressions",
                "clicks",
                "cost",
                "purchases1d",
                "purchases7d",
                "purchases14d",
                "purchases30d",
                "purchasesSameSku1d",
                "purchasesSameSku7d",
                "purchasesSameSku14d",
                "purchasesSameSku30d",
                "unitsSoldClicks1d",
                "unitsSoldClicks7d",
                "unitsSoldClicks14d",
                "unitsSoldClicks30d",
                "sales1d",
                "sales7d",
                "sales14d",
                "sales30d",
                "attributedSalesSameSku1d",
                "attributedSalesSameSku7d",
                "attributedSalesSameSku14d",
                "attributedSalesSameSku30d",
                "unitsSoldSameSku1d",
                "unitsSoldSameSku7d",
                "unitsSoldSameSku14d",
                "unitsSoldSameSku30d",
                "kindleEditionNormalizedPagesRead14d",
                "kindleEditionNormalizedPagesRoyalties14d",
                "date",
                "campaignBiddingStrategy",
                "costPerClick",
                "clickThroughRate",
                "spend",
                "campaignName",
                "campaignId",
                "campaignStatus",
                "campaignBudgetType",
                "campaignBudgetAmount",
                "campaignRuleBasedBudgetAmount",
                "campaignApplicableBudgetRuleId",
                "campaignApplicableBudgetRuleName",
                "campaignBudgetCurrencyCode",
                "adGroupName",
                "adGroupId",
                "adStatus"];
        } else if ($reportTypeId == 'campaignPlacement') {
            $columns = ["impressions",
                "clicks",
                "cost",
                "purchases1d",
                "purchases7d",
                "purchases14d",
                "purchases30d",
                "purchasesSameSku1d",
                "purchasesSameSku7d",
                "purchasesSameSku14d",
                "purchasesSameSku30d",
                "unitsSoldClicks1d",
                "unitsSoldClicks7d",
                "unitsSoldClicks14d",
                "unitsSoldClicks30d",
                "sales1d",
                "sales7d",
                "sales14d",
                "sales30d",
                "attributedSalesSameSku1d",
                "attributedSalesSameSku7d",
                "attributedSalesSameSku14d",
                "attributedSalesSameSku30d",
                "unitsSoldSameSku1d",
                "unitsSoldSameSku7d",
                "unitsSoldSameSku14d",
                "unitsSoldSameSku30d",
                "kindleEditionNormalizedPagesRead14d",
                "kindleEditionNormalizedPagesRoyalties14d",
                "date",
                "campaignBiddingStrategy",
                "costPerClick",
                "clickThroughRate",
                "spend",
                "campaignName",
                "campaignId",
                "campaignStatus",
                "campaignBudgetType",
                "campaignBudgetAmount",
                "campaignRuleBasedBudgetAmount",
                "campaignApplicableBudgetRuleId",
                "campaignApplicableBudgetRuleName",
                "campaignBudgetCurrencyCode",
                "placementClassification"];
        } else if ($reportTypeId == 'spAdvertisedProduct') {
            $columns = ["date",
                "campaignName",
                "campaignId",
                "adGroupName",
                "adGroupId",
                "adId",
                "portfolioId",
                "impressions",
                "clicks",
                "costPerClick",
                "clickThroughRate",
                "cost",
                "spend",
                "campaignBudgetCurrencyCode",
                "campaignBudgetAmount",
                "campaignBudgetType",
                "campaignStatus",
                "advertisedAsin",
                "advertisedSku",
                "purchases1d",
                "purchases7d",
                "purchases14d",
                "purchases30d",
                "purchasesSameSku1d",
                "purchasesSameSku7d",
                "purchasesSameSku14d",
                "purchasesSameSku30d",
                "unitsSoldClicks1d",
                "unitsSoldClicks7d",
                "unitsSoldClicks14d",
                "unitsSoldClicks30d",
                "sales1d",
                "sales7d",
                "sales14d",
                "sales30d",
                "attributedSalesSameSku1d",
                "attributedSalesSameSku7d",
                "attributedSalesSameSku14d",
                "attributedSalesSameSku30d",
                "salesOtherSku7d",
                "unitsSoldSameSku1d",
                "unitsSoldSameSku7d",
                "unitsSoldSameSku14d",
                "unitsSoldSameSku30d",
                "unitsSoldOtherSku7d",
                "kindleEditionNormalizedPagesRead14d",
                "kindleEditionNormalizedPagesRoyalties14d",
                "acosClicks7d",
                "acosClicks14d",
                "roasClicks7d",
                "roasClicks14d"];
        } else if ($reportTypeId == 'spTargeting') {
            $columns = ["impressions",
                "clicks",
                "costPerClick",
                "clickThroughRate",
                "cost",
                "purchases1d",
                "purchases7d",
                "purchases14d",
                "purchases30d",
                "purchasesSameSku1d",
                "purchasesSameSku7d",
                "purchasesSameSku14d",
                "purchasesSameSku30d",
                "unitsSoldClicks1d",
                "unitsSoldClicks7d",
                "unitsSoldClicks14d",
                "unitsSoldClicks30d",
                "sales1d",
                "sales7d",
                "sales14d",
                "sales30d",
                "attributedSalesSameSku1d",
                "attributedSalesSameSku7d",
                "attributedSalesSameSku14d",
                "attributedSalesSameSku30d",
                "unitsSoldSameSku1d",
                "unitsSoldSameSku7d",
                "unitsSoldSameSku14d",
                "unitsSoldSameSku30d",
                "kindleEditionNormalizedPagesRead14d",
                "kindleEditionNormalizedPagesRoyalties14d",
                "salesOtherSku7d",
                "unitsSoldOtherSku7d",
                "acosClicks7d",
                "acosClicks14d",
                "roasClicks7d",
                "roasClicks14d",
                "keywordId",
                "keyword",
                "campaignBudgetCurrencyCode",
                "topOfSearchImpressionShare",
                "date",
                "portfolioId",
                "campaignName",
                "campaignId",
                "campaignBudgetType",
                "campaignBudgetAmount",
                "campaignStatus",
                "keywordBid",
                "adGroupName",
                "adGroupId",
                "keywordType",
                "matchType",
                "targeting",
                "adKeywordStatus"];
        } else if ($reportTypeId == 'keywords') {
            $columns = ["impressions",
                "clicks",
                "costPerClick",
                "clickThroughRate",
                "cost",
                "purchases1d",
                "purchases7d",
                "purchases14d",
                "purchases30d",
                "purchasesSameSku1d",
                "purchasesSameSku7d",
                "purchasesSameSku14d",
                "purchasesSameSku30d",
                "unitsSoldClicks1d",
                "unitsSoldClicks7d",
                "unitsSoldClicks14d",
                "unitsSoldClicks30d",
                "sales1d",
                "sales7d",
                "sales14d",
                "sales30d",
                "attributedSalesSameSku1d",
                "attributedSalesSameSku7d",
                "attributedSalesSameSku14d",
                "attributedSalesSameSku30d",
                "unitsSoldSameSku1d",
                "unitsSoldSameSku7d",
                "unitsSoldSameSku14d",
                "unitsSoldSameSku30d",
                "kindleEditionNormalizedPagesRead14d",
                "kindleEditionNormalizedPagesRoyalties14d",
                "salesOtherSku7d",
                "unitsSoldOtherSku7d",
                "acosClicks7d",
                "acosClicks14d",
                "roasClicks7d",
                "roasClicks14d",
                "keywordId",
                "keyword",
                "campaignBudgetCurrencyCode",
                "topOfSearchImpressionShare",
                "date",
                "portfolioId",
                "campaignName",
                "campaignId",
                "campaignBudgetType",
                "campaignBudgetAmount",
                "campaignStatus",
                "keywordBid",
                "adGroupName",
                "adGroupId",
                "keywordType",
                "matchType",
                "targeting",
                "adKeywordStatus"];
        } else if ($reportTypeId == 'spSearchTerm') {
            $columns = ["impressions",
                "clicks",
                "costPerClick",
                "clickThroughRate",
                "cost",
                "purchases1d",
                "purchases7d",
                "purchases14d",
                "purchases30d",
                "purchasesSameSku1d",
                "purchasesSameSku7d",
                "purchasesSameSku14d",
                "purchasesSameSku30d",
                "unitsSoldClicks1d",
                "unitsSoldClicks7d",
                "unitsSoldClicks14d",
                "unitsSoldClicks30d",
                "sales1d",
                "sales7d",
                "sales14d",
                "sales30d",
                "attributedSalesSameSku1d",
                "attributedSalesSameSku7d",
                "attributedSalesSameSku14d",
                "attributedSalesSameSku30d",
                "unitsSoldSameSku1d",
                "unitsSoldSameSku7d",
                "unitsSoldSameSku14d",
                "unitsSoldSameSku30d",
                "kindleEditionNormalizedPagesRead14d",
                "kindleEditionNormalizedPagesRoyalties14d",
                "salesOtherSku7d",
                "unitsSoldOtherSku7d",
                "acosClicks7d",
                "acosClicks14d",
                "roasClicks7d",
                "roasClicks14d",
                "keywordId",
                "date",
                "keyword",
                "campaignBudgetCurrencyCode",
                "portfolioId",
                "searchTerm",
                "campaignName",
                "campaignId",
                "campaignBudgetType",
                "campaignBudgetAmount",
                "campaignStatus",
                "keywordBid",
                "adGroupName",
                "adGroupId",
                "keywordType",
                "matchType",
                "targeting",
                "adKeywordStatus"];
        } else if ($reportTypeId == 'spPurchasedProduct') {
            $columns = ["date",
                "portfolioId",
                "campaignName",
                "campaignId",
                "adGroupName",
                "adGroupId",
                "keywordId",
                "keyword",
                "keywordType",
                "advertisedAsin",
                "purchasedAsin",
                "advertisedSku",
                "campaignBudgetCurrencyCode",
                "matchType",
                "unitsSoldClicks1d",
                "unitsSoldClicks7d",
                "unitsSoldClicks14d",
                "unitsSoldClicks30d",
                "sales1d",
                "sales7d",
                "sales14d",
                "sales30d",
                "purchases1d",
                "purchases7d",
                "purchases14d",
                "purchases30d",
                "unitsSoldOtherSku1d",
                "unitsSoldOtherSku7d",
                "unitsSoldOtherSku14d",
                "unitsSoldOtherSku30d",
                "salesOtherSku1d",
                "salesOtherSku7d",
                "salesOtherSku14d",
                "salesOtherSku30d",
                "purchasesOtherSku1d",
                "purchasesOtherSku7d",
                "purchasesOtherSku14d",
                "purchasesOtherSku30d",
                "kindleEditionNormalizedPagesRead14d",
                "kindleEditionNormalizedPagesRoyalties14d"];
        } else if ($reportTypeId == 'sbPurchasedProduct') {
            $columns = [
                "date",
                "budgetCurrency",
                "campaignBudgetCurrencyCode",
                "campaignName",
                "adGroupName",
                "attributionType",
                "purchasedAsin",
                "productName",
                "productCategory",
                "sales14d",
                "orders14d",
                "unitsSold14d",
                "newToBrandSales14d",
                "newToBrandOrders14d",
                "newToBrandPurchases14d",
                "newToBrandUnitsSold14d",
                "newToBrandSalesPercentage14d",
                "newToBrandOrdersPercentage14d",
                "newToBrandPurchasesPercentage14d",
                "newToBrandUnitsSoldPercentage14d"
            ];
        } else if ($reportTypeId == 'spGrossAndInvalids') {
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

    private function getGroupBy($reportTypeId)
    {
        $groupBy = [];
        if ($reportTypeId == 'spCampaigns' || $reportTypeId == 'spGrossAndInvalids') {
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
        }
        return $groupBy;
    }

    private function getReportTypeId($reportName)
    {
        if (in_array($reportName, ['spCampaigns', 'campaignPlacement', 'adGroups'])) {
            $reportTypeId = 'spCampaigns';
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
