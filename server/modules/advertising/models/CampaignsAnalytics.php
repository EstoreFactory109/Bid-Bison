<?php

namespace app\modules\advertising\models;

use app\components\DateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\UserAuth;
use app\models\DbConnection;
use app\models\UserCredentials;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingHelper;
use Yii;
use yii\base\Model;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

/**
 * Class CampaignsAnalytics
 * @package app\modules\advertising\models
 * @author <GAMITG>
 */
class CampaignsAnalytics extends Model
{
    public $start_date, $end_date, $advertising_type, $metrics, $profile_id, $marketplace_id, $logHelperObj,
        $campaign_id, $dbHelperObj, $amazonAdvertisingObj;

    public function __construct($config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        $this->amazonAdvertisingObj = (new AmazonAdvertisingHelper());
        parent::__construct($config);
    }

    public function rules()
    {
        return [
            [['start_date', 'end_date', 'advertising_type', 'metrics', 'profile_id', 'marketplace_id', 'campaign_id'], 'safe'],
        ];
    }

    /**
     * get all campaign table header labels
     * @param array $selectedColumnList
     * @return string[]
     */
    public function getAllCampaignsTableLabels($selectedColumnList = [])
    {
        $tableColumnList = [
            "type" => 'Type',
            "campaign_name" => 'Campaign Name',
            "campaign_id" => 'Campaign ID',
            "campaign_status" => 'Campaign Status',
            "campaign_budget_amount" => 'Campaign Budget',
            "campaign_bidding_strategy" => 'Campaign Bidding Strategy',
            "start_date" => 'Start Date',
            "end_date" => 'End Date',
            "impressions" => 'Impressions',
            "clicks" => 'Clicks',
            "unit_ordered" => 'Unit Ordered',
            "sales" => 'Sales',
            "spend" => 'Spend',
            "CPC" => 'Cost-per-click (CPC)',
            "CTR" => 'Click Through Rate (CTR)',
            "CVR" => 'Conversion Rate',
            "ROAS" => 'Return on Ad spend (ROAS)',
            "ACoS" => 'Advertising cost of sales (ACOS)',
            "ACoS_percentage" => 'Advertising cost of sales (ACOS %)',
            "top_of_search_impression_share" => 'Top-of-search impression share (IS)',
            "new_to_brand_orders" => 'New-to-brand (NTB) orders',
            "percentage_of_order_new_to_brand" => '% of orders new-to-brand (NTB)',
            "new_to_brand_sales" => 'New-to-brand (NTB) sales',
            "percentage_of_sales_new_to_brand" => '% of sales new-to-brand (NTB)',
        ];

        /*if ($selectedColumnList) {
            foreach ($tableColumnList as $tcKey => $tcVal) {
                if (in_array($tcKey, $selectedColumnList)) {
                    continue;
                }
                unset($tableColumnList[$tcKey]);
            }
            return $tableColumnList;
        }*/
        return $tableColumnList;
    }

    /**
     * get all campaigns data
     * @return array
     * @throws \yii\db\Exception
     */
    public function getAllCampaignsData()
    {
        try {
            $selectedColumnList = [];
            return [
                'table_column_headers' => $this->getAllCampaignsTableLabels($selectedColumnList),
                'table_data' => $this->getAllCampaignsTableData($selectedColumnList),
            ];
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get All Campaigns Table Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get All Campaigns Table Data', "Error", $e->getCode(), $e);
            }
            return [];
        }
    }

    public function getAllCampaignsListData($allCampaignData)
    {
        try {
            $selectedColumnList = [];
            return [
                'table_column_headers' => $this->getAllCampaignsTableLabels($selectedColumnList),
                'table_data' => $this->getAllCampaignsList($selectedColumnList, $allCampaignData),
            ];
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get All Campaigns Table Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get All Campaigns Table Data', "Error", $e->getCode(), $e);
            }
            return [];
        }
    }

    /**
     * get day wise performance data
     * @return array
     * @throws \yii\db\Exception
     */
    public function getDayWisePerformanceData()
    {
        try {
            $selectedColumnList = [];
            return [
                'table_data' => $this->getDayWiseCampaignsData($selectedColumnList),
                'total_data' => $this->getTotalPerformanceData($this->getDayWiseCampaignsData($selectedColumnList)),
            ];
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Day Wise Performance Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Day Wise Performance Data', "Error", $e->getCode(), $e);
            }
            return [];
        }
    }

    /**
     * fetch all campaigns table data
     * @param array $selectedColumnList
     * @return array
     * @throws \yii\db\Exception
     */
    protected function getAllCampaignsTableData($selectedColumnList = [])
    {
        try {
            $startDate = $this->start_date;
            $endDate = $this->end_date;
            $advertisingType = $this->advertising_type;
            $marketplaceId = $this->marketplace_id;
            $profileId = ($this->profile_id) ? $this->profile_id : null;
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            $loggedUserDb = ($loggedUser) ? $loggedUser['db_name'] : null;
            AllCampaignList::setDb($loggedUserDb);
            $campaignAllData = [];
            if ($loggedUserDb) {
                $selectedAdvertisingTypeList = ($advertisingType) ? explode(",", $advertisingType) : null;
                $spData = $sbData = $sbvData = $sdData = [];
                if (($selectedAdvertisingTypeList && in_array("SP", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    // SpCampaignsReport::setDb($loggedUserDb);
                    // $spDataQ = SpCampaignsReport::find()
                    //     ->select([
                    //        // 'report_date',
                    //         'campaign_name',
                    //         'campaign_id',
                    //         'campaign_status',
                    //         'profile_id',
                    //         'campaign_budget_amount AS campaign_budget_amount',
                    //         //'campaign_budget_currency_code',
                    //         'SUM(campaign_bidding_strategy) AS campaign_bidding_strategy',
                    //         'IFNULL(SUM(impressions), 0) AS impressions',
                    //         'IFNULL(SUM(clicks), 0) AS clicks',
                    //         'IFNULL(SUM(units_sold_clicks7d), 0) AS unit_ordered',
                    //         'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales',
                    //         'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                    //         'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                    //         'ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) AS CTR', // click through rate
                    //         'ROUND(IFNULL((SUM(purchases7d)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                    //         'ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) AS ROAS',
                    //         'ROUND(IFNULL((SUM(cost)/SUM(sales7d) * 100), 0), 2) AS ACoS',
                    //         'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS_percentage',
                    //     ]);
                    // $spDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    // $spDataQ->andFilterWhere(['profile_id' => $profileId]);
                    // $spDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    // $spDataQ->groupBy(['campaign_name']);
                    // $spDataQ->orderBy(['report_date' => SORT_DESC]);
                    // $spData = $spDataQ->asArray()->all();
                    SpTargetingReport::setDb($loggedUserDb);
                    $spDataQ = SpTargetingReport::find()
                        ->select([
                           // 'report_date',
                            'campaign_name',
                            'campaign_id',
                            'campaign_status',
                            'profile_id',
                            'campaign_budget_amount AS campaign_budget_amount',
                            //'campaign_budget_currency_code',
                            // 'SUM(campaign_bidding_strategy) AS campaign_bidding_strategy',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'IFNULL(SUM(units_sold_clicks7d), 0) AS unit_ordered',
                            'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                            'ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) AS CTR', // click through rate
                            'ROUND(IFNULL((SUM(purchases7d)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                            'ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) AS ROAS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales7d) * 100), 0), 2) AS ACoS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS_percentage',
                        ]);
                    $spDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $spDataQ->andFilterWhere(['profile_id' => $profileId]);
                    $spDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $spDataQ->groupBy(['campaign_id']);
                    $spDataQ->orderBy(['report_date' => SORT_DESC]);
                    $spData = $spDataQ->asArray()->all();
                    array_walk($spData, function(&$items) {
                        $items['start_date'] = "-";
                        $items['end_date'] = "-";
                        $items['portfolio_id'] = "-";
                        $items['top_of_search_impression_share'] = "-";
                        $items['new_to_brand_orders'] = "-";
                        $items['percentage_of_order_new_to_brand'] = "-";
                        $items['new_to_brand_sales'] = "-";
                        $items['percentage_of_sales_new_to_brand'] = "-";
                        $items['type'] = "SPONSORED_PRODUCTS";
                    });
                }
                if (($selectedAdvertisingTypeList && in_array("SB", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    SbCampaignsReport::setDb($loggedUserDb);
                    $sbDataQ = SbCampaignsReport::find()
                        ->select([
                           // 'report_date',
                            'campaign_id',
                            'campaign_name',
                            'campaign_status',
                            'profile_id',
                            'campaign_budget_amount AS campaign_budget_amount',
                            //'campaign_budget_currency_code', // not available in SB
                            //'campaign_bidding_strategy',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'IFNULL(SUM(units_sold), 0) AS unit_ordered',
                            //'ROUND(IFNULL(SUM(attributed_sales_14d), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                            'ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) AS CTR', // click through rate
                            //'ROUND(IFNULL((SUM(attributed_conversions_14d)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                            //'ROUND(IFNULL((SUM(attributed_sales_14d)/SUM(cost)), 0), 2) AS ROAS',
                            //'ROUND(IFNULL((SUM(cost)/SUM(attributed_sales_14d)), 0), 2) AS ACoS',
                            //'ROUND(IFNULL((SUM(cost)/SUM(attributed_sales_14d))*100, 0), 2) AS ACoS_percentage',
                            //'ROUND(IFNULL(SUM(attributed_orders_new_to_brand_14d), 0)) AS new_to_brand_orders',
                            //'ROUND(IFNULL(SUM(attributed_orders_new_to_brand_percentage_14d)/COUNT(cost), 0), 2) AS percentage_of_order_new_to_brand',
                            //'ROUND(IFNULL(SUM(attributed_sales_new_to_brand_14d), 0), 2) AS new_to_brand_sales',
                            //'ROUND(IFNULL(SUM(attributed_sales_new_to_brand_percentage_14d)/COUNT(cost), 0), 2) AS percentage_of_sales_new_to_brand',
                        ]);
                    $sbDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $sbDataQ->andFilterWhere(['profile_id' => $profileId]);
                    $sbDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $sbDataQ->groupBy(['campaign_name']);
                    $sbDataQ->orderBy(['report_date' => SORT_DESC]);
                    $sbData = $sbDataQ->asArray()->all();
                    array_walk($sbData, function(&$items) {
                        $items['start_date'] = "-";
                        $items['end_date'] = "-";
                        $items['portfolio_id'] = "-";
                        $items['top_of_search_impression_share'] = "-";
                        $items['campaign_bidding_strategy'] = 0;
                        $items['type'] = "SPONSORED_BRANDS";
                    });
                }
                if (($selectedAdvertisingTypeList && in_array("SBV", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    // TODO
                }
                if (($selectedAdvertisingTypeList && in_array("SD", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    SdCampaignsReport::setDb($loggedUserDb);
                    $sdDataQ = SdCampaignsReport::find()
                        ->select([
                           // 'report_date',
                            'campaign_id',
                            'campaign_name',
                            //'campaign_status',
                            'profile_id',
                            //'campaign_budget AS campaign_budget_amount',
                           // 'currency AS campaign_budget_currency_code',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            //'IFNULL(SUM(attributed_units_ordered14d), 0) AS unit_ordered',
                            //'ROUND(IFNULL(SUM(attributed_sales14d), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                            'ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) AS CTR', // click through rate
                            //'ROUND(IFNULL((SUM(attributed_units_ordered14d)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                            //'ROUND(IFNULL((SUM(attributed_sales14d)/SUM(cost)), 0), 2) AS ROAS',
                            //'ROUND(IFNULL((SUM(cost)/SUM(attributed_sales14d)), 0), 2) AS ACoS',
                            //'ROUND(IFNULL((SUM(cost)/SUM(attributed_sales14d))*100, 0), 2) AS ACoS_percentage',
                        ]);
                    $sdDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $sdDataQ->andFilterWhere(['profile_id' => $profileId]);
                    $sdDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $sdDataQ->groupBy(['campaign_name']);
                    $sdDataQ->orderBy(['report_date' => SORT_DESC]);
                    $sdData = $sdDataQ->asArray()->all();
                    array_walk($sdData, function(&$items) {
                        $items['start_date'] = "-";
                        $items['end_date'] = "-";
                        $items['portfolio_id'] = "-";
                        $items['top_of_search_impression_share'] = "-";
                        $items['new_to_brand_orders'] = "-";
                        $items['percentage_of_order_new_to_brand'] = "-";
                        $items['new_to_brand_sales'] = "-";
                        $items['percentage_of_sales_new_to_brand'] = "-";
                        $items['campaign_bidding_strategy'] = 0;
                        $items['type'] = "SPONSORED_DISPLAY";
                    });
                }
                $campaignAllDataTemp = ArrayHelper::merge($spData, $sbData, $sdData);
                $campaignAllData = $this->getCampaignAnalyticsData($campaignAllDataTemp);
                return $this->getFilteredData($this, $campaignAllData);
            }
            return [];
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Campaign Table Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Campaign Table Data', "Error", $e->getCode(), $e);
            }
            return [];
        }
    }

    public function getAllCampaignsList($selectedColumnList = [], $allCampaignData = [], $userObject = null, $isExport = 0)
    {
        try {
            // print_r($this->campaign_id);exit;
            $campaignIds = $this->campaign_id;
            $startDate = $this->start_date;
            $endDate = $this->end_date;
            if(empty($startDate) || empty($endDate)) {
                $endDate = date('Y-m-d', strtotime('-1 days', time()));
                $startDate = date('Y-m-d', strtotime('-6 days', strtotime($endDate)));
            }
            $advertisingType = $this->advertising_type;
            $marketplaceId = $this->marketplace_id;
            $profileId = ($this->profile_id) ? $this->profile_id : null;
            if(!empty($userObject)) {
                $loggedUserDb = ($userObject) ? $userObject->db_name : null;
            } else {
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $loggedUserDb = ($loggedUser) ? $loggedUser['db_name'] : null;
            }
            UserCredentials::setDb($loggedUserDb, $userObject);
            AllCampaignList::setDb($loggedUserDb, $userObject);
            $portfolioData = $this->getPortfolioData($userObject);
            $campaignAllData = $finalCampaignData = [];
            if ($loggedUserDb) {
                $selectedAdvertisingTypeList = ($advertisingType) ? explode(",", $advertisingType) : null;
                $spData = $sbData = $sbvData = $sdData = [];
                if (($selectedAdvertisingTypeList && in_array("SP", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    // SpCampaignsReport::setDb($loggedUserDb, $userObject);
                    // $spDataQ = SpCampaignsReport::find()
                    //     ->select([
                    //         'campaign_id',
                    //         'IFNULL(SUM(impressions), 0) AS impressions',
                    //         'IFNULL(SUM(clicks), 0) AS clicks',
                    //         'ROUND(IFNULL((SUM(clicks)/SUM(impressions)*100), 0), 2) AS CTR', // click through rate
                    //         'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                    //         'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                    //         'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales',
                    //         'ROUND(IFNULL(((SUM(cost)/SUM(sales7d))*100), 0), 2) AS ACoS',
                    //         'ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) AS RoAS',
                    //         'ROUND(IFNULL((SUM(sales7d)/SUM(clicks)), 0), 2) AS SPC',
                    //         'IFNULL(SUM(units_sold_clicks7d), 0) AS unit_ordered',
                    //         //'ROUND(IFNULL((SUM(purchases7d)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                    //         //'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS_percentage',
                    //     ]);
                    // $spDataQ->andWhere(['campaign_id' => $campaignIds]);
                    // $spDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    // $spDataQ->andFilterWhere(['profile_id' => $profileId]);
                    // $spDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    // $spDataQ->groupBy(['campaign_name']);
                    // $spDataQ->orderBy(['report_date' => SORT_DESC]);
                    // $spData = $spDataQ->asArray()->all();
                    SpTargetingReport::setDb($loggedUserDb, $userObject);
                    $spDataQ = SpTargetingReport::find()
                        ->select([
                            'campaign_id',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'ROUND(IFNULL((SUM(clicks)/SUM(impressions)*100), 0), 2) AS CTR', // click through rate
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                            'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales',
                            'ROUND(IFNULL(((SUM(cost)/SUM(sales7d))*100), 0), 2) AS ACoS',
                            'ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) AS RoAS',
                            'ROUND(IFNULL((SUM(sales7d)/SUM(clicks)), 0), 2) AS SPC',
                            'IFNULL(SUM(units_sold_clicks7d), 0) AS unit_ordered',
                            //'ROUND(IFNULL((SUM(purchases7d)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                            //'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS_percentage',
                        ]);
                    $spDataQ->andWhere(['campaign_id' => $campaignIds]);
                    $spDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $spDataQ->andFilterWhere(['profile_id' => $profileId]);
                    $spDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $spDataQ->groupBy(['campaign_id']);
                    $spDataQ->orderBy(['report_date' => SORT_DESC]);
                    $spData = $spDataQ->asArray()->all();
                    array_walk($spData, function(&$items) {
                        $items['new_to_brand_orders'] = 0;
                        $items['detail_page_views'] = 0;
                        $items['new_to_brand_orders_percentage'] = 0;
                        $items['new_to_brand_sales'] = 0;
                        $items['new_to_brand_sales_percentage'] = 0;
                        $items['viewable_impressions'] = 0;
                    });
                }
                if (($selectedAdvertisingTypeList && in_array("SB", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    SbCampaignsReport::setDb($loggedUserDb, $userObject);
                    $sbDataQ = SbCampaignsReport::find()
                        ->select([
                           // 'report_date',
                            'campaign_id',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'IFNULL(SUM(units_sold), 0) AS unit_ordered',
                            'ROUND(IFNULL(SUM(new_to_brand_sales), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                            'ROUND(IFNULL((SUM(clicks)/SUM(impressions)*100), 0), 2) AS CTR', // click through rate
                            //'ROUND(IFNULL((SUM(attributed_conversions_14d)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                            'ROUND(IFNULL((SUM(new_to_brand_sales)/SUM(cost)), 0), 2) AS RoAS',
                            'ROUND(IFNULL(((SUM(cost)/SUM(new_to_brand_sales)) * 100), 0), 2) AS ACoS',
                            //'ROUND(IFNULL((SUM(cost)/SUM(attributed_sales_14d))*100, 0), 2) AS ACoS_percentage',
                            'ROUND(IFNULL(SUM(new_to_brand_units_sold), 0)) AS new_to_brand_orders',
                            'ROUND(IFNULL((SUM(new_to_brand_sales)/SUM(clicks)), 0), 2) AS SPC',
                            'IFNULL(SUM(new_to_brand_purchases), 0) AS unit_ordered',
                            'IFNULL(SUM(detail_page_views), 0) AS detail_page_views',
                            'ROUND(IFNULL((SUM(new_to_brand_units_sold)/SUM(units_sold)*100), 0), 2) AS new_to_brand_orders_percentage',
                            'ROUND(IFNULL(SUM(new_to_brand_sales), 0), 2) AS new_to_brand_sales',
                            'ROUND(IFNULL((SUM(new_to_brand_sales)/SUM(sales)*100), 0), 2) AS new_to_brand_sales_percentage',
                            'IFNULL(SUM(viewable_impressions), 0) AS viewable_impressions',
                        ]);
                    $sbDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $sbDataQ->andWhere(['campaign_id' => $campaignIds]);
                    $sbDataQ->andFilterWhere(['profile_id' => $profileId]);
                    $sbDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $sbDataQ->groupBy(['campaign_name']);
                    $sbDataQ->orderBy(['report_date' => SORT_DESC]);
                    $sbData = $sbDataQ->asArray()->all();
                    /*array_walk($sbData, function(&$items) {
                        $items['SPC'] = 0;
                    });*/
                }
                if (($selectedAdvertisingTypeList && in_array("SBV", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    // TODO
                }
                if (($selectedAdvertisingTypeList && in_array("SD", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    SdCampaignsReport::setDb($loggedUserDb, $userObject);
                    $sdDataQ = SdCampaignsReport::find()
                        ->select([
                            'campaign_id',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'ROUND(IFNULL((SUM(clicks)/SUM(impressions)*100), 0), 2) AS CTR', // click through rate
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                            'ROUND(IFNULL(SUM(sales), 0), 2) AS sales',
                            'ROUND(IFNULL(((SUM(cost)/SUM(sales))*100), 0), 2) AS ACoS',
                            'ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) AS RoAS',
                            'ROUND(IFNULL((SUM(sales)/SUM(clicks)), 0), 2) AS SPC',
                            'IFNULL(SUM(units_sold), 0) AS unit_ordered',
                            'ROUND(IFNULL(SUM(new_to_brand_units_sold), 0)) AS new_to_brand_orders',
                            'ROUND(IFNULL((SUM(new_to_brand_units_sold)/SUM(units_sold)*100), 0), 2) AS new_to_brand_orders_percentage',
                            'IFNULL(SUM(detail_page_views), 0) AS detail_page_views',
                            'ROUND(IFNULL(SUM(new_to_brand_sales), 0), 2) AS new_to_brand_sales',
                            'ROUND(IFNULL((SUM(new_to_brand_sales)/SUM(sales)*100), 0), 2) AS new_to_brand_sales_percentage',
                            //'ROUND(IFNULL((SUM(attributed_units_ordered14d)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                            //'ROUND(IFNULL((SUM(cost)/SUM(attributed_sales14d))*100, 0), 2) AS ACoS_percentage',
                        ]);
                    $sdDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $sdDataQ->andWhere(['campaign_id' => $campaignIds]);
                    $sdDataQ->andFilterWhere(['profile_id' => $profileId]);
                    $sdDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $sdDataQ->groupBy(['campaign_name']);
                    $sdDataQ->orderBy(['report_date' => SORT_DESC]);
                    $sdData = $sdDataQ->asArray()->all();
                    array_walk($sdData, function(&$items) {
                        $items['viewable_impressions'] = 0;
                    });
                }
                $campaignAllDataTemp = ArrayHelper::merge($spData, $sbData, $sdData);
                if(!empty($campaignAllDataTemp)) {
                    foreach ($campaignAllDataTemp as $campaignItem) {
                        $campaignAllData[$campaignItem['campaign_id']] = $campaignItem;
                    }
                }
                if(!empty($allCampaignData)) {
                    foreach ($allCampaignData as $camItem) {
                        //$campaignRecord = $camItem->getAttributes();
                        $campaignRecord = (is_object($camItem) && method_exists($camItem, 'getAttributes')) ? $camItem->getAttributes() : $camItem;
                        $campaignAcos = isset($campaignAllData[$campaignRecord['campaign_id']]) ? $campaignAllData[$campaignRecord['campaign_id']] : [];
                        $campaignRecord['portfolio_name'] = isset($portfolioData[$campaignRecord['portfolio_id']]) ? $portfolioData[$campaignRecord['portfolio_id']] : null;
                        if($isExport && isset($campaignRecord['campaign_id'])) {
                            unset($campaignRecord['campaign_id']);
                        }
                        if($isExport && isset($campaignAcos['campaign_id'])) {
                            unset($campaignAcos['campaign_id']);
                        }
                        if(empty($campaignAcos)) {
                            $campaignAcos['impressions'] = 0;
                            $campaignAcos['clicks'] = 0;
                            $campaignAcos['CTR'] = 0;
                            $campaignAcos['spend'] = 0;
                            $campaignAcos['CPC'] = 0;
                            $campaignAcos['sales'] = 0;
                            $campaignAcos['ACoS'] = 0;
                            $campaignAcos['RoAS'] = 0;
                            $campaignAcos['unit_ordered'] = 0;
                            $campaignAcos['new_to_brand_orders'] = 0;
                            $campaignAcos['detail_page_views'] = 0;
                            $campaignAcos['new_to_brand_orders_percentage'] = 0;
                            $campaignAcos['new_to_brand_sales'] = 0;
                            $campaignAcos['new_to_brand_sales_percentage'] = 0;
                            $campaignAcos['viewable_impressions'] = 0;
                        }
                        $finalCampaignData[] = array_merge($campaignRecord, $campaignAcos);
                    }
                }
                return $finalCampaignData;
            }
            return [];
        } catch (\Exception $e) {
            if(!empty($userObject)) {
                $loggedUser = $userObject;
            } else {
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            }
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Campaign Table Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Campaign Table Data', "Error", $e->getCode(), $e);
            }
            return [];
        }
    }

    protected function getPortfolioData($userObject = null)
    {
        $portfolioData = [];
        try {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if(empty($loggedUser)) {
                $loggedUser = $userObject;
            }
            $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
            $dbConnection->open();
            $userCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $this->marketplace_id])->queryOne();
            if ($userCredential) {
                $allPortfolioData = $this->amazonAdvertisingObj->getPortfolioListV3($dbConnection, $userCredential);
                if(!empty($allPortfolioData)) {
                    $portfolioData = array_column($allPortfolioData, 'name', 'portfolioId');
                }
            }
            $dbConnection->close();
            return $portfolioData;
        } catch (\Exception $e) {
            return [];
        }
    }

    /**
     * get campaign analytics data with campaign meta data
     * @param $campaignAllData
     * @return array
     * @throws \yii\db\Exception
     */
    protected function getCampaignAnalyticsData($campaignAllData)
    {
        try {
            $campaignList = ArrayHelper::getColumn($campaignAllData, 'campaign_id');
            $campaignMetaData = AllCampaignList::find()
                ->andWhere(['campaign_id' => $campaignList])
                ->asArray()->all();
            $campaignData = array_column($campaignMetaData, null, 'campaign_id');
            $updatedCampaignAllData = [];
            foreach ($campaignAllData as $campaign) {
                $filteredCampaignMetaData = (isset($campaignData[$campaign['campaign_id']]) && !empty($campaignData[$campaign['campaign_id']])) ? $campaignData[$campaign['campaign_id']] : [];
                $campaign['campaign_name'] = (isset($filteredCampaignMetaData['campaign_name'])) ? $filteredCampaignMetaData['campaign_name'] : $campaign['campaign_name'];
                $campaign['campaign_status'] = (isset($filteredCampaignMetaData['state'])) ? $filteredCampaignMetaData['state'] : $campaign['campaign_status'];
                $campaign['campaign_budget_amount'] = (isset($filteredCampaignMetaData['budget_amount'])) ? $filteredCampaignMetaData['budget_amount'] : $campaign['campaign_budget_amount'];
                $campaign['campaign_bidding_strategy'] = (isset($filteredCampaignMetaData['bid_strategy'])) ? $filteredCampaignMetaData['bid_strategy'] : $campaign['campaign_bidding_strategy'];
                $campaign['start_date'] = (isset($filteredCampaignMetaData['start_date'])) ? $filteredCampaignMetaData['start_date'] : $campaign['start_date'];
                $campaign['end_date'] = (isset($filteredCampaignMetaData['end_date'])) ? $filteredCampaignMetaData['end_date'] : $campaign['end_date'];
                $campaign['portfolio_id'] = (isset($filteredCampaignMetaData['portfolio_id'])) ? $filteredCampaignMetaData['portfolio_id'] : $campaign['portfolio_id'];
                $campaign['campaign_type'] = (isset($filteredCampaignMetaData['targeting_settings'])) ? $filteredCampaignMetaData['targeting_settings'] : null;
                $updatedCampaignAllData[] = $campaign;
            }
            return $updatedCampaignAllData;
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Campaign Meta Table Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Campaign Meta Table Data', "Error", $e->getCode(), $e);
            }
            return $campaignAllData;
        }
    }


    /**
     * fetch all campaigns table data
     * @param array $selectedColumnList
     * @return array
     * @throws \yii\db\Exception
     */
    protected function getDayWiseCampaignsData($selectedColumnList = [])
    {
        try {
            $startDate = $this->start_date;
            $endDate = $this->end_date;
            $advertisingType = $this->advertising_type;
            $marketplaceId = $this->marketplace_id;
            $profileId = ($this->profile_id) ? $this->profile_id : null;
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            $loggedUserDb = ($loggedUser) ? $loggedUser['db_name'] : null;
            $campaignAllData = [];
            if ($loggedUserDb) {
                $selectedAdvertisingTypeList = ($advertisingType) ? explode(",", $advertisingType) : null;
                $spData = $sbData = $sbvData = $sdData = [];
                if (($selectedAdvertisingTypeList && in_array("SP", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    // $spDataQ = SpCampaignsReport::find()
                    //     ->select([
                    //         'DAYNAME(report_date) AS day_name',
                    //         'DAYOFWEEK(report_date) AS day_number',
                    //         'IFNULL(SUM(impressions), 0) AS impressions',
                    //         'IFNULL(SUM(clicks), 0) AS clicks',
                    //         'IFNULL(SUM(units_sold_clicks7d), 0) AS unit_ordered',
                    //         'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales',
                    //         'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                    //         'ROUND(IFNULL(SUM(purchases14d), 0), 2) AS orders',
                    //     ]);
                    // $spDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    // $spDataQ->andFilterWhere(['profile_id' => $profileId]);
                    // $spDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    // $spDataQ->groupBy(['DAYOFWEEK(report_date)']);
                    // $spDataQ->orderBy(['DAYOFWEEK(report_date)'=> SORT_ASC]);
                    // $spData = $spDataQ->asArray()->all();

                    $spDataQ = SpTargetingReport::find()
                        ->select([
                            'DAYNAME(report_date) AS day_name',
                            'DAYOFWEEK(report_date) AS day_number',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'IFNULL(SUM(units_sold_clicks7d), 0) AS unit_ordered',
                            'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL(SUM(purchases14d), 0), 2) AS orders',
                        ]);
                    $spDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $spDataQ->andFilterWhere(['profile_id' => $profileId]);
                    $spDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $spDataQ->groupBy(['DAYOFWEEK(report_date)']);
                    $spDataQ->orderBy(['DAYOFWEEK(report_date)'=> SORT_ASC]);
                    $spData = $spDataQ->asArray()->all();

                }
                if (($selectedAdvertisingTypeList && in_array("SB", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    $sbDataQ = SbCampaignsReport::find()
                        ->select([
                            'DAYNAME(report_date) AS day_name',
                            'DAYOFWEEK(report_date) AS day_number',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'IFNULL(SUM(units_sold_14d), 0) AS unit_ordered',
                            'ROUND(IFNULL(SUM(attributed_sales_14d), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL(SUM(attributed_conversions_14d), 0), 2) AS orders',
                        ]);
                    $sbDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $sbDataQ->andFilterWhere(['profile_id' => $profileId]);
                    $sbDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $sbDataQ->groupBy(['DAYOFWEEK(report_date)']);
                    $sbDataQ->orderBy(['DAYOFWEEK(report_date)' => SORT_ASC]);
                    $sbData = $sbDataQ->asArray()->all();

                }
                if (($selectedAdvertisingTypeList && in_array("SBV", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    $sbvDataQ = SbvCampaignsReport::find()
                        ->select([
                            'DAYNAME(report_date) AS day_name',
                            'DAYOFWEEK(report_date) AS day_number',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'ROUND(IFNULL(SUM(attributed_sales_14d), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL(SUM(attributed_conversions_14d), 0), 2) AS orders',
                        ]);
                    $sbvDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $sbvDataQ->andFilterWhere(['profile_id' => $profileId]);
                    $sbvDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $sbvDataQ->groupBy(['DAYOFWEEK(report_date)']);
                    $sbvDataQ->orderBy(['DAYOFWEEK(report_date)' => SORT_ASC]);
                    $sbvData = $sbvDataQ->asArray()->all();
                }
                if (($selectedAdvertisingTypeList && in_array("SD", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    $sdDataQ = SdCampaignsReport::find()
                        ->select([
                            'DAYNAME(report_date) AS day_name',
                            'DAYOFWEEK(report_date) AS day_number',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'IFNULL(SUM(attributed_units_ordered14d), 0) AS unit_ordered',
                            'ROUND(IFNULL(SUM(attributed_sales14d), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL(SUM(attributed_conversions14d), 0), 2) AS orders',
                        ]);
                    $sdDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $sdDataQ->andFilterWhere(['profile_id' => $profileId]);
                    $sdDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $sdDataQ->groupBy(['DAYOFWEEK(report_date)']);
                    $sdDataQ->orderBy(['DAYOFWEEK(report_date)' => SORT_ASC]);
                    $sdData = $sdDataQ->asArray()->all();

                }
                $campaignAllDataTemp = ArrayHelper::merge($spData, $sbData,$sbvData, $sdData);
                $dayWisePerformanceData =[];
                foreach ($campaignAllDataTemp as $campaign){
                    if (!isset($dayWisePerformanceData[$campaign['day_name']])) {
                        $dayWisePerformanceData[$campaign['day_name']] = $campaign;
                    }else{
                        $dayName = $campaign['day_name'];
                        $impressions = isset($campaign['impressions']) ? $campaign['impressions'] : 0;
                        $clicks = isset($campaign['clicks']) ? $campaign['clicks'] : 0;
                        $unitOrdered = isset($campaign['unit_ordered']) ? $campaign['unit_ordered'] : 0;
                        $sales = isset($campaign['sales']) ? $campaign['sales'] : 0;
                        $spend = isset($campaign['spend']) ? $campaign['spend'] : 0;
                        $orders = isset($campaign['orders']) ? $campaign['orders'] : 0;
                        $dayWisePerformanceData[$dayName]['impressions'] += $impressions;
                        $dayWisePerformanceData[$dayName]['clicks'] += $clicks;
                        $dayWisePerformanceData[$dayName]['unit_ordered'] += $unitOrdered;
                        $dayWisePerformanceData[$dayName]['sales'] += $sales;
                        $dayWisePerformanceData[$dayName]['spend'] += $spend;
                        $dayWisePerformanceData[$dayName]['orders'] += $orders;
                    }

                }
                return $this->getPerformanceDayWise($dayWisePerformanceData);
            }
            return [];
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Campaign Table Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Campaign Table Data', "Error", $e->getCode(), $e);
            }
            return [];
        }
    }

    protected function getPerformanceDayWise($dayWisePerformanceData){
        $performanceData =[];
        foreach ($dayWisePerformanceData as $dayName => $performance){
            $performanceData[$dayName] =$performance;
            $cpc =($performance['clicks']) ? round($performance['spend']/$performance['clicks'],2):0;
            $ctr =($performance['impressions']) ? round($performance['clicks']/$performance['impressions'],2):0;
            $cvr =($performance['clicks']) ? round($performance['orders']/$performance['clicks'],2):0;
            $roas =($performance['spend']) ? round($performance['sales']/$performance['spend'],2):0;
            $acos =($performance['sales']) ? round($performance['spend']/$performance['sales'],2):0;
            $aov =($performance['orders']) ? round($performance['sales']/$performance['orders'],2):0;
            $performanceData[$dayName]['CPC'] =$cpc;
            $performanceData[$dayName]['CTR'] =$ctr;
            $performanceData[$dayName]['CVR'] =$cvr*100;
            $performanceData[$dayName]['ROAS'] =$roas;
            $performanceData[$dayName]['ACoS'] =$acos;
            $performanceData[$dayName]['ACoS_percentage'] =$acos*100;
            $performanceData[$dayName]['AOV'] =$aov;
        }
       return $performanceData;
    }
    protected function getTotalPerformanceData($dayWisePerformanceData){
        $totalPerformanceData =[];
        $totalImpression =array_sum(ArrayHelper::getColumn($dayWisePerformanceData, 'impressions'));
        $totalSpend =array_sum(ArrayHelper::getColumn($dayWisePerformanceData, 'spend'));
        $totalClick =array_sum(ArrayHelper::getColumn($dayWisePerformanceData, 'clicks'));
        $totalSales =array_sum(ArrayHelper::getColumn($dayWisePerformanceData, 'sales'));
        $totalOrders =array_sum(ArrayHelper::getColumn($dayWisePerformanceData, 'orders'));

        $cpc =($totalClick) ? round($totalSpend/$totalClick,2):0;
        $ctr =($totalImpression) ? round($totalClick/$totalImpression,2):0;
        $cvr =($totalClick) ? round($totalOrders/$totalClick,2):0;
        $roas =($totalSpend) ? round($totalSales/$totalSpend,2):0;
        $acos =($totalSales) ? round($totalSpend/$totalSales,2):0;
        $aov =($totalOrders) ? round($totalSales/$totalOrders,2):0;

        $totalPerformanceData['impressions'] = $totalImpression;
        $totalPerformanceData['spend'] = $totalSpend;
        $totalPerformanceData['clicks'] = $totalClick;
        $totalPerformanceData['sales'] = $totalSales;
        $totalPerformanceData['orders'] = $totalOrders;
        $totalPerformanceData['CPC'] =$cpc;
        $totalPerformanceData['CTR'] =$ctr;
        $totalPerformanceData['CVR'] =$cvr*100;
        $totalPerformanceData['ROAS'] =$roas;
        $totalPerformanceData['ACoS'] =$acos;
        $totalPerformanceData['ACoS_percentage'] =$acos*100;
        $totalPerformanceData['AOV'] =$aov;
        return $totalPerformanceData;
    }


    /**
     * Get filtered data after search or filter
     * @param $filterModel
     * @param $dataProvider
     * @return array
     */
    protected function getFilteredData($filterModel, $dataProvider)
    {
        return array_values(array_filter($dataProvider, [$filterModel, 'searchFilter']));
    }

    /**
     * search or filter custom column data
     * @param $item
     * @return bool
     */
    protected function searchFilter($item) {
        $result = true;
        $filterQueryParams = \Yii::$app->request->getQueryParams();
        $targetingType = (isset($filterQueryParams['targeting_type'])) ? $filterQueryParams['targeting_type'] : null;
        $portfolioId = (isset($filterQueryParams['portfolio_id'])) ? $filterQueryParams['portfolio_id'] : null;
        $campaignType = (isset($filterQueryParams['campaign_type'])) ? $filterQueryParams['campaign_type'] : null;
        $campaignId = (isset($filterQueryParams['campaign_id'])) ? $filterQueryParams['campaign_id'] : null;
        $campaignStatus = (isset($filterQueryParams['campaign_status'])) ? $filterQueryParams['campaign_status'] : null;
        $filterCondition = (isset($filterQueryParams['filter_condition'])) ? $filterQueryParams['filter_condition'] : null;
        $acos = (isset($filterQueryParams['acos'])) ? $filterQueryParams['acos'] : null;
        $sales = (isset($filterQueryParams['sales'])) ? $filterQueryParams['sales'] : null;
        $spends = (isset($filterQueryParams['spends'])) ? $filterQueryParams['spends'] : null;
        $impressions = (isset($filterQueryParams['impressions'])) ? $filterQueryParams['impressions'] : null;
        $ctr = (isset($filterQueryParams['ctr'])) ? $filterQueryParams['ctr'] : null;
        $clicks = (isset($filterQueryParams['clicks'])) ? $filterQueryParams['clicks'] : null;
        $orders = (isset($filterQueryParams['unit_ordered'])) ? $filterQueryParams['unit_ordered'] : null;
        $budget = (isset($filterQueryParams['budget'])) ? $filterQueryParams['budget'] : null;
        $conversionRate = (isset($filterQueryParams['conversion_rate'])) ? $filterQueryParams['conversion_rate'] : null;
        $campaignRule = (isset($filterQueryParams['campaign_rule'])) ? $filterQueryParams['campaign_rule'] : null;

        if (strlen($campaignStatus) > 0) {
            if (strpos(strtolower($item['campaign_status']), strtolower($campaignStatus)) !== false) { // like condition
                $result = true;
            } else {
                $result = false;
            }
        } elseif (strlen($targetingType) > 0) {
            if (strpos(strtolower($item['targeting_type']), strtolower($targetingType)) !== false) { // like condition
                $result = true;
            } else {
                $result = false;
            }
        } elseif (strlen($portfolioId) > 0) {
            /*if (strpos(strtolower($item['campaign_type']), strtolower($portfolioId)) !== false) { // like condition
                $result = true;
            } else {
                $result = false;
            }*/
            $result = false;
        } elseif (strlen($campaignType) > 0) {
            if (strpos(strtolower($item['campaign_type']), strtolower($campaignType)) !== false) { // like condition
                $result = true;
            } else {
                $result = false;
            }
        } elseif (strlen($campaignId) > 0) {
            if (strpos(strtolower($item['campaign_id']), strtolower($campaignId)) !== false) { // like condition
                $result = true;
            } else {
                $result = false;
            }
        } elseif (strlen($campaignRule) > 0) {
            if (strpos(strtolower($item['campaign_rule']), strtolower($campaignRule)) !== false) { // like condition
                $result = true;
            } else {
                $result = false;
            }
        } elseif ((strlen($acos) > 0) && (strlen($filterCondition) > 0)) {
            $filterString = "{$item['ACoS_percentage']} {$filterCondition} {$acos}";
            if (eval("return $filterString;")) {
                $result = true;
            } else {
                $result = false;
            }
        } elseif ((strlen($sales) > 0) && (strlen($filterCondition) > 0)) {
            $filterString = "{$item['sales']} {$filterCondition} {$sales}";
            if (eval("return $filterString;")) {
                $result = true;
            } else {
                $result = false;
            }
        } elseif ((strlen($spends) > 0) && (strlen($filterCondition) > 0)) {
            $filterString = "{$item['spends']} {$filterCondition} {$spends}";
            if (eval("return $filterString;")) {
                $result = true;
            } else {
                $result = false;
            }
        } elseif ((strlen($impressions) > 0) && (strlen($filterCondition) > 0)) {
            $filterString = "{$item['impressions']} {$filterCondition} {$impressions}";
            if (eval("return $filterString;")) {
                $result = true;
            } else {
                $result = false;
            }
        } elseif ((strlen($ctr) > 0) && (strlen($filterCondition) > 0)) {
            $filterString = "{$item['CTR']} {$filterCondition} {$ctr}";
            if (eval("return $filterString;")) {
                $result = true;
            } else {
                $result = false;
            }
        } elseif ((strlen($clicks) > 0) && (strlen($filterCondition) > 0)) {
            $filterString = "{$item['clicks']} {$filterCondition} {$clicks}";
            if (eval("return $filterString;")) {
                $result = true;
            } else {
                $result = false;
            }
        } elseif ((strlen($orders) > 0) && (strlen($filterCondition) > 0)) {
            $filterString = "{$item['unit_ordered']} {$filterCondition} {$orders}";
            if (eval("return $filterString;")) {
                $result = true;
            } else {
                $result = false;
            }
        } elseif ((strlen($budget) > 0) && (strlen($filterCondition) > 0)) {
            $filterString = "{$item['campaign_budget_amount']} {$filterCondition} {$budget}";
            if (eval("return $filterString;")) {
                $result = true;
            } else {
                $result = false;
            }
        } elseif ((strlen($conversionRate) > 0) && (strlen($filterCondition) > 0)) {
            $filterString = "{$item['CVR']} {$filterCondition} {$conversionRate}";
            if (eval("return $filterString;")) {
                $result = true;
            } else {
                $result = false;
            }
        }
        return $result;
    }

    /**
     * get advertising type list for filter dropdown
     * @return string[]
     */
    public function getAdvertisingTypeDropDownList()
    {
        return [
            'SP' => 'Sponsored Products',
            'SB' => 'Sponsored Brands',
            'SBV' => 'Sponsored Brand Video',
            'SD' => 'Sponsored Display',
        ];
    }

    /**
     * get search filter operands list for operands dropdown
     * @return string[]
     */
    public function getFilterOperatorDropDownList()
    {
        return [
            'portfolio_id' => 'Portfolio',
            //'automation' => 'Automation',
            //'targeting_type' => 'Targeting Type',
            'campaign_type' => 'Campaign Type',
            'campaign_status' => 'Status',
            //'filter_condition',
            'acos' => 'ACoS',
            'sales' => 'Sales',
            'spends' => 'Spends',
            'impressions' => 'Impressions',
            'ctr' => 'CTR',
            'clicks' => 'Clicks',
            'unit_ordered' => 'Orders',
            'budget' => 'Budget',
            'conversion_rate' => 'Conversion Rate',
            //'campaign_rule' => 'Rule Management',
        ];
    }

    public function getFilterOperandDropDownList()
    {
        return [
            '>' => 'Greater than',
            '>=' => 'Greater than or Equal to',
            '<' => 'Less than',
            '<=' => 'Less than or Equal to',
            '==' => 'Equals',
        ];
    }

    /**
     * get metrics list for filter dropdown
     * @return string[]
     */
    public function getMetricsDropDownList()
    {
        return [
            'acos' => 'ACOS',
            'roas' => 'ROAS',
            'spend' => 'Spend',
            'sales' => 'Total Sales',
            'cpc' => 'CPC',
            'cvr' => 'Conversion Rate',
            'unit_ordered' => 'Orders',
            'clicks' => 'Clicks',
            'impressions' => 'Impressions',
            'ctr' => 'CTR',
            'ad_sales_percentage' => 'Ad Sales Percentage',
            //'total_sales' => 'Total Sales',
            //'total_orders' => 'Total Orders',
            //'total_acos' => 'Total ACOS',
        ];
    }
}
