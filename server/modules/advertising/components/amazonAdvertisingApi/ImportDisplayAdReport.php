<?php

namespace app\modules\advertising\components\amazonAdvertisingApi;

use app\components\AwsHelper;
use app\components\ClimateHelper;
use app\components\DateHelper;
use app\components\DbHelper;
use app\models\Apps;
use app\models\SystemEventProcesses;
use app\modules\advertising\components\amazonAdvertising\Client;
use app\components\LogHelper;
use app\models\User;
use Carbon\Carbon;
use yii\base\Component;
use yii\db\Connection;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

class ImportDisplayAdReport extends Component
{
    protected $amazonService;
    protected $storeAdvertising, $logHelperObj, $dbHelperObj, $dateHelperObj, $climateObj, $awsHelperObj;

    const SP_PRODUCT_ADS = 'productAds';

    const SP_CAMPAIGNS = 'campaigns';

    const SP_AD_GROUPS = 'adGroups';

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
            "apiType" => "sd",
            "sandbox" => false,
        ];
        try {
            $client = new Client($config);
            $client->profileId = $credentialDetails['profile_id'];
            $reportRequestDate = date('Y-m-d', strtotime($logData['event_date']));
            $reportDate = str_replace('-', '', $reportRequestDate);
            $sponsoredType = 'sponsoredDisplay';
            $metrics = $this->getMetrics($reportType);
            $recordType = $reportType;
            $tacticName = $eventDetails['tactic_name'];
            $tacticType = $eventDetails['tactic_type'];
            $result = $this->amazonService->requestDisplayReport($client, $reportDate, $metrics, $recordType, $tacticName);
            if ($result && $result['success']) {
                $response = Json::decode($result['response'], true);
                $eventDetail = [
                    'report_id' => $response['reportId'],
                    'record_type' => $reportType,
                    'report_status' => $response['status'],
                    'campaign_type' => $sponsoredType,
                    'is_search_term' => 0,
                    'profile_id' => $credentialDetails['profile_id'],
                    'segment' => null,
                    'tactic_name' => $tacticName,
                    'tactic_type' => $tacticType,
                    'sync_process' => $eventDetails['sync_process'],
                    'frequency_slot' => $eventDetails['frequency_slot'],
                ];
                $eventDetailJson = Json::encode($eventDetail);
                $data = ['event_details' => $eventDetailJson, 'updated_at' => (time() + DELEY_MINITE)];
                $dbConnection->createCommand()->update('system_event_processes', $data, 'id = :id', [':id' => $systemEventId])->execute();

                // called the lambda function
                 $lambdaParams = ['user_id' => $user->id, 'system_event_id' => $systemEventId];
                 $this->awsHelperObj->callLambda($lambdaParams);

                $message = $sponsoredType . " is requested. | of date " . $reportRequestDate . " of campaignType " . $response['recordType'] . " Tactic name " . $tacticName;
                $this->climateObj->climate()->green($message);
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
                        'segment' => null,
                        'tactic_name' => $tacticName,
                        'tactic_type' => $tacticType,
                        'sync_process' => $eventDetails['sync_process'],
                        'frequency_slot' => $eventDetails['frequency_slot'],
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
                        'segment' => null,
                        'tactic_name' => $tacticName,
                        'tactic_type' => $tacticType,
                        'sync_process' => $eventDetails['sync_process'],
                        'frequency_slot' => $eventDetails['frequency_slot'],
                    ];
                    $eventDetailJson = Json::encode($eventDetail);
                    $eventType = SystemEventProcesses::getEventTypes('advertising_report');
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
            $cronName = "Something went wrong while request of advertising sponsored display report: " . $e->getMessage();
            $this->logHelperObj->userSystemLog($user, $cronName, 'Error', $e->getCode(), $e);
        }

    }




    private function getReportType($reportType)
    {
        if ($reportType == 'productAds') {
            $adReportType = 'productAds';
        } else if ($reportType == 'campaigns') {
            $adReportType = 'campaigns';
        } else if ($reportType == 'adGroups') {
            $adReportType = 'adGroups';
        } else if ($reportType == 'targets') {
            $adReportType = 'targets';
        } else if ($reportType == 'asins') {
            $adReportType = 'asins';
        }

        return $adReportType;
    }

    private function getMetrics($reportType)
    {
        if ($reportType == 'productAds') {
            $matrics = 'campaignName,campaignId,adGroupName,adGroupId,adId,currency,asin,sku,impressions,clicks,cost,attributedConversions1d,attributedConversions7d,attributedConversions14d,attributedConversions30d,attributedConversions1dSameSKU,attributedConversions7dSameSKU,attributedConversions14dSameSKU,attributedConversions30dSameSKU,attributedUnitsOrdered1d,attributedUnitsOrdered7d,attributedUnitsOrdered14d,attributedUnitsOrdered30d,attributedSales1d,attributedSales7d,attributedSales14d,attributedSales30d,attributedSales1dSameSKU,attributedSales7dSameSKU,attributedSales14dSameSKU,attributedSales30dSameSKU';
        } else if ($reportType == 'campaigns') {
            $matrics = 'campaignName,campaignId,campaignStatus,currency,impressions,clicks,cost,attributedConversions7d,attributedConversions14d,attributedConversions30d,attributedConversions7dSameSKU,attributedConversions14dSameSKU,attributedConversions30dSameSKU,attributedUnitsOrdered1d,attributedUnitsOrdered7d,attributedUnitsOrdered14d,attributedUnitsOrdered30d,attributedSales1d,attributedSales7d,attributedSales14d,attributedSales30d,attributedSales1dSameSKU,attributedSales7dSameSKU,attributedSales14dSameSKU,attributedSales30dSameSKU';
        } else if ($reportType == 'adGroups') {
            $matrics = 'campaignName,campaignId,adGroupName,adGroupId,impressions,clicks,cost,attributedConversions1d,attributedConversions7d,attributedConversions14d,attributedConversions30d,attributedConversions1dSameSKU,attributedConversions7dSameSKU,attributedConversions14dSameSKU,attributedConversions30dSameSKU,attributedUnitsOrdered1d,attributedUnitsOrdered7d,attributedUnitsOrdered14d,attributedUnitsOrdered30d,attributedSales1d,attributedSales7d,attributedSales14d,attributedSales30d,attributedSales1dSameSKU,attributedSales7dSameSKU,attributedSales14dSameSKU,attributedSales30dSameSKU';
        } else if ($reportType == 'targets') {
            $matrics = 'campaignName,campaignId,adGroupId,adGroupName,targetId,targetingExpression,targetingText,targetingType,impressions,clicks,cost,attributedConversions1d,attributedConversions7d,attributedConversions14d,attributedConversions30d,attributedConversions1dSameSKU,attributedConversions7dSameSKU,attributedConversions14dSameSKU,attributedConversions30dSameSKU,attributedUnitsOrdered1d,attributedUnitsOrdered7d,attributedUnitsOrdered14d,attributedUnitsOrdered30d,attributedSales1d,attributedSales7d,attributedSales14d,attributedSales30d,attributedSales1dSameSKU,attributedSales7dSameSKU,attributedSales14dSameSKU,attributedSales30dSameSKU';
        } else if ($reportType == 'asins') {
            $matrics = 'campaignName,campaignId,adGroupId,adGroupName,asin,otherAsin,sku,currency,attributedUnitsOrdered1dOtherSKU,attributedUnitsOrdered7dOtherSKU,attributedUnitsOrdered14dOtherSKU,attributedUnitsOrdered30dOtherSKU,attributedSales1dOtherSKU,attributedSales7dOtherSKU,attributedSales14dOtherSKU,attributedSales30dOtherSKU';
        }
        return $matrics;
    }

    protected function getTacticType($tactic)
    {
        $tacticNames = ['T00001' => 'Tactic01', 'T00020' => 'Contextual targeting', 'T00030' => 'Audiences targeting', 'remarketing' => 'Views'];
        $reportType = isset($tacticNames[$tactic]) ? $tacticNames[$tactic] : null;
        return $reportType;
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
            $adProduct = 'SPONSORED_DISPLAY';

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
            $cronName = "Something went wrong while request of advertising sponsored products report: " . $e->getMessage();
            $this->logHelperObj->userSystemLog($user, $cronName, 'Error', $e->getCode(), $e);
        }

    }

    private function getReportTypeId($reportName)
    {
        if (in_array($reportName, ['sdCampaigns', 'campaignPlacement', 'adGroups'])) {
            $reportTypeId = 'sdCampaigns';
        } else if (in_array($reportName, ['keywords', 'sdTargeting'])) {
            $reportTypeId = 'sdTargeting';
        } else {
            $reportTypeId = $reportName;
        }
        return $reportTypeId;
    }

    private function getGroupBy($reportTypeId)
    {
        $groupBy = [];
        if ($reportTypeId == 'sdCampaigns' || $reportTypeId == 'sdGrossAndInvalids') {
            $groupBy = ["campaign"];
        } else if ($reportTypeId == 'sdTargeting') {
            $groupBy = ["targeting"];
        } else if ($reportTypeId == 'sdPurchasedProduct') {
            $groupBy = ["asin"];
        } else if ($reportTypeId == 'sdAdGroup') {
            $groupBy = ["adGroup"];
        } else if ($reportTypeId == 'sdAdvertisedProduct') {
            $groupBy = ["advertiser"];
        }
        return $groupBy;
    }

    private function getColumns($reportTypeId)
    {
        $columns = [];
        if ($reportTypeId == 'sdCampaigns') {
            $columns = [
                "addToCart",
                "addToCartClicks",
                "addToCartRate",
                "addToCartViews",
                "brandedSearches",
                "brandedSearchesClicks",
                "brandedSearchesViews",
                "brandedSearchRate",
                "campaignBudgetCurrencyCode",
                "campaignId",
                "campaignName",
                "clicks",
                "cost",
                "date",
                "detailPageViews",
                "detailPageViewsClicks",
                "eCPAddToCart",
                "eCPBrandSearch",
                "impressions",
                "impressionsViews",
                "newToBrandPurchases",
                "newToBrandPurchasesClicks",
                "newToBrandSalesClicks",
                "newToBrandUnitsSold",
                "newToBrandUnitsSoldClicks",
                "purchases",
                "purchasesClicks",
                "purchasesPromotedClicks",
                "sales",
                "salesClicks",
                "salesPromotedClicks",
                "unitsSold",
                "unitsSoldClicks",
                "videoCompleteViews",
                "videoFirstQuartileViews",
                "videoMidpointViews",
                "videoThirdQuartileViews",
                "videoUnmutes",
                "viewabilityRate",
                "viewClickThroughRate",
                "campaignBudgetAmount",
                "campaignStatus",
                "costType",
                "cumulativeReach",
                "impressionsFrequencyAverage",
                "newToBrandDetailPageViewClicks",
                "newToBrandDetailPageViewRate",
                "newToBrandDetailPageViews",
                "newToBrandDetailPageViewViews",
                "newToBrandECPDetailPageView",
                "newToBrandSales"
            ];
        } else if ($reportTypeId == 'sdTargeting') {
            $columns = ["addToCart",
                "addToCartClicks",
                "addToCartRate",
                "addToCartViews",
                "adGroupId",
                "adGroupName",
                "brandedSearches",
                "brandedSearchesClicks",
                "brandedSearchesViews",
                "brandedSearchRate",
                "campaignBudgetCurrencyCode",
                "campaignId",
                "campaignName",
                "clicks",
                "cost",
                "date",
                "detailPageViews",
                "detailPageViewsClicks",
                "eCPAddToCart",
                "eCPBrandSearch",
                "impressions",
                "impressionsViews",
                "newToBrandPurchases",
                "newToBrandPurchasesClicks",
                "newToBrandSales",
                "newToBrandSalesClicks",
                "newToBrandUnitsSold",
                "newToBrandUnitsSoldClicks",
                "purchases",
                "purchasesClicks",
                "purchasesPromotedClicks",
                "sales",
                "salesClicks",
                "salesPromotedClicks",
                "targetingExpression",
                "targetingId",
                "targetingText",
                "unitsSold",
                "unitsSoldClicks",
                "videoCompleteViews",
                "adKeywordStatus",
                "newToBrandDetailPageViewClicks",
                "newToBrandDetailPageViewRate",
                "newToBrandDetailPageViews",
                "newToBrandDetailPageViewViews",
                "newToBrandECPDetailPageView"
            ];
        } else if ($reportTypeId == 'sdPurchasedProduct') {
            $columns = ["adGroupId",
                "adGroupName",
                "asinBrandHalo",
                "campaignBudgetCurrencyCode",
                "campaignId",
                "campaignName",
                "conversionsBrandHalo",
                "conversionsBrandHaloClicks",
                "date",
                "promotedAsin",
                "promotedSku",
                "salesBrandHalo",
                "salesBrandHaloClicks",
                "unitsSoldBrandHalo",
                "unitsSoldBrandHaloClicks"
            ];
        } else if ($reportTypeId == 'sdAdGroup') {
            $columns = [
                "addToCart",
                "addToCartClicks",
                "addToCartRate",
                "addToCartViews",
                "adGroupId",
                "adGroupName",
                "bidOptimization",
                "brandedSearches",
                "brandedSearchesClicks",
                "brandedSearchesViews",
                "brandedSearchRate",
                "campaignBudgetCurrencyCode",
                "campaignId",
                "campaignName",
                "clicks",
                "cost",
                "date",
                "detailPageViews",
                "detailPageViewsClicks",
                "eCPAddToCart",
                "eCPBrandSearch",
                //"endDate",
                "impressions",
                "impressionsViews",
                "leadFormOpens",
                "leads",
                "linkOuts",
                "newToBrandPurchases",
                "newToBrandPurchasesClicks",
                "newToBrandSales",
                "newToBrandSalesClicks",
                "newToBrandUnitsSold",
                "newToBrandUnitsSoldClicks",
                "purchases",
                "purchasesClicks",
                "purchasesPromotedClicks",
                "sales",
                "salesClicks",
                "salesPromotedClicks",
                //"startDate",
                "unitsSold",
                "unitsSoldClicks",
                "videoCompleteViews",
                "videoFirstQuartileViews",
                "videoMidpointViews",
                "videoThirdQuartileViews",
                "videoUnmutes",
                "viewabilityRate",
                "viewClickThroughRate"
            ];
        } else if ($reportTypeId == 'sdAdvertisedProduct') {
            $columns = [
                "addToCart",
                "addToCartClicks",
                "addToCartRate",
                "addToCartViews",
                "adGroupId",
                "adGroupName",
                "adId",
                "bidOptimization",
                "brandedSearches",
                "brandedSearchesClicks",
                "brandedSearchesViews",
                "brandedSearchRate",
                "campaignBudgetCurrencyCode",
                "campaignId",
                "campaignName",
                "clicks",
                "cost",
                "cumulativeReach",
                "date",
                "detailPageViews",
                "detailPageViewsClicks",
                "eCPAddToCart",
                "eCPBrandSearch",
                //"endDate",
                "impressions",
                "impressionsFrequencyAverage",
                "impressionsViews",
                "leadFormOpens",
                "leads",
                "linkOuts",
                "newToBrandDetailPageViewClicks",
                "newToBrandDetailPageViewRate",
                "newToBrandDetailPageViews",
                "newToBrandDetailPageViewViews",
                "newToBrandECPDetailPageView",
                "newToBrandPurchases",
                "newToBrandPurchasesClicks",
                "newToBrandSales",
                "newToBrandSalesClicks",
                "newToBrandUnitsSold",
                "newToBrandUnitsSoldClicks",
                "promotedAsin",
                "promotedSku",
                "purchases",
                "purchasesClicks",
                "purchasesPromotedClicks",
                "sales",
                "salesClicks",
                "salesPromotedClicks",
                //"startDate",
                "unitsSold",
                "unitsSoldClicks",
                "videoCompleteViews",
                "videoFirstQuartileViews",
                "videoMidpointViews",
                "videoThirdQuartileViews",
                "videoUnmutes",
                "viewabilityRate",
                "viewClickThroughRate"
            ];
        } else if ($reportTypeId == 'sdGrossAndInvalids') {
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
        }

        return $filters;
    }


}
