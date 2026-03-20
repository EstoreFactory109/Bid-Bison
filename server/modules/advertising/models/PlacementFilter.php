<?php

namespace app\modules\advertising\models;

use app\components\DbHelper;
use app\components\LogHelper;
use Yii;
use yii\base\Model;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

/**
 * Class keyword targeting
 * @package app\modules\advertising\models
 * @author <GAMITG>
 */
class PlacementFilter extends Model
{
    public $start_date, $end_date, $search, $campaign_type, $targeting_type, $campaign_state,
        $match_type, $keyword_state, $metric_filter, $portfolio_id,
        $logHelperObj, $marketplace_id, $dbHelperObj, $asin, $ad_status, $campaign_id, $advertising_type;

    public function __construct($config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        parent::__construct($config);
    }

    public function rules()
    {
        return [
            [['start_date', 'end_date', 'search', 'campaign_type', 'targeting_type', 'campaign_state', 'match_type', 'keyword_state', 'portfolio_id', 'metric_filter', 'marketplace_id', 'asin', 'ad_status', 'campaign_id', 'advertising_type'], 'safe'],
        ];
    }


    public function getPlacementData()
    {
        try {
            $advertisingType = $this->advertising_type;
            $selectedAdvertisingTypeList = ($advertisingType) ? explode(",", $advertisingType) : null;
            $spData = $sbData = [];
            if (($selectedAdvertisingTypeList && in_array("SP", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                SpCampaignPlacementReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
                $spData = SpCampaignPlacementReport::find()
                    ->select([
                        'placement_classification',
                        'campaign_name',
                        'campaign_status',
                        'campaign_id',
                        'ROUND(IFNULL(SUM(impressions), 0), 2) AS impressions',
                        'ROUND(IFNULL(SUM(clicks), 0), 2) AS clicks',
                        'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                        'ROUND(IFNULL(SUM(sales14d), 0), 2) AS sales14d',
                        'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales7d',
                        'ROUND(IFNULL(SUM(purchases14d), 0), 2) AS purchases14d',
                        'ROUND(IFNULL(SUM(purchases7d), 0), 2) AS purchases7d',
                        'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS',
                        'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                        'ROUND(IFNULL((SUM(clicks)/SUM(impressions))*100, 0), 2) AS CTR', // click through rate
                        'ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) AS RoAS',
                        'ROUND(IFNULL((SUM(sales7d)/SUM(cost))*100, 0), 2) AS RoAS_per',
                        'ROUND(IFNULL((SUM(sales7d)/SUM(clicks)), 0), 2) AS SPC',
                        'ROUND(IFNULL((SUM(cost)/SUM(impressions))*1000, 0), 2) AS CPM',
                        'ROUND(IFNULL((SUM(sales7d)/SUM(impressions))*1000, 0), 2) AS SPM',
                        'ROUND(IFNULL((SUM(purchases7d)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                    ])
                    ->andFilterWhere(['BETWEEN', 'report_date', $this->start_date, $this->end_date])
                    ->andFilterWhere(['marketplace_id' => $this->marketplace_id])
                    ->andFilterWhere([
                        'OR',
                        ['like', 'placement_classification', $this->search],
                        ['like', 'campaign_name', $this->search],
                    ])
                    ->andFilterWhere(['campaign_id' => $this->campaign_id])
                    ->andFilterWhere(['campaign_status' => $this->campaign_state])
                    ->groupBy(['campaign_id','placement_classification']);
                if(!empty($this->metric_filter)) {
                    $metricFilter = Json::decode($this->metric_filter);
                    $havingConditions = ['AND'];
                    foreach ($metricFilter as $index => $filterColumn) {
                        if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
                            $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
                            if(in_array($filterColumn['attribute'], ['clicks', 'impressions', 'spends', 'sales14d', 'sales7d', 'spend'])) {
                                if(in_array($filterColumn['attribute'], ['spends', 'spend'])){
                                    $filterColumn['attribute'] = 'cost';
                                }
                                $having = " ROUND(SUM({$filterColumn['attribute']}), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'RoAS') {
                                $having = " ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'RoAS_per') {
                                $having = " ROUND(IFNULL((SUM(sales7d)/SUM(cost))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'ACoS') {
                                $having = " ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'SPC') {
                                $having = " ROUND(IFNULL((SUM(sales7d)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'CPC') {
                                $having = " ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'CPM') {
                                $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'SPM') {
                                $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'CTR') {
                                $having = " ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'CVR') {
                                $having = " ROUND(IFNULL((SUM(purchases7d)/SUM(clicks))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                        }
                    }
                    $spData->having($havingConditions);
                }
                $spData = $spData->asArray()->all();
                /*array_walk($spData, function(&$items) {
                    $items['campaign_type'] = "SPONSORED_PRODUCTS";
                });*/
            }
            if (($selectedAdvertisingTypeList && in_array("SB", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                SbCampaignPlacementReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
                $sbData = SbCampaignPlacementReport::find()
                    ->select([
                        'placement_classification',
                        'campaign_name',
                        'campaign_status',
                        'campaign_id',
                        'ROUND(IFNULL(SUM(impressions), 0), 2) AS impressions',
                        'ROUND(IFNULL(SUM(clicks), 0), 2) AS clicks',
                        'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                        'ROUND(IFNULL(SUM(sales), 0), 2) AS sales14d',
                        'ROUND(IFNULL(SUM(purchases), 0), 2) AS purchases14d',
                        'ROUND(IFNULL((SUM(cost)/SUM(sales))*100, 0), 2) AS ACoS',
                        'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                        'ROUND(IFNULL((SUM(clicks)/SUM(impressions))*100, 0), 2) AS CTR', // click through rate
                        'ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) AS RoAS',
                        'ROUND(IFNULL((SUM(sales)/SUM(cost))*100, 0), 2) AS RoAS_per',
                        'ROUND(IFNULL((SUM(sales)/SUM(clicks)), 0), 2) AS SPC',
                        'ROUND(IFNULL((SUM(cost)/SUM(impressions))*1000, 0), 2) AS CPM',
                        'ROUND(IFNULL((SUM(sales)/SUM(impressions))*1000, 0), 2) AS SPM',
                        'ROUND(IFNULL((SUM(purchases)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                    ])
                    ->andFilterWhere(['BETWEEN', 'report_date', $this->start_date, $this->end_date])
                    ->andFilterWhere(['marketplace_id' => $this->marketplace_id])
                    ->andWhere('placement_classification IS NOT NULL')
                    ->andFilterWhere([
                        'OR',
                        ['like', 'placement_classification', $this->search],
                        ['like', 'campaign_name', $this->search],
                    ])
                    ->andFilterWhere(['campaign_id' => $this->campaign_id])
                    ->andFilterWhere(['campaign_status' => $this->campaign_state])
                    ->groupBy(['campaign_id','placement_classification']);
                if(!empty($this->metric_filter)) {
                    $metricFilter = Json::decode($this->metric_filter);
                    $havingConditions = ['AND'];
                    foreach ($metricFilter as $index => $filterColumn) {
                        if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
                            $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
                            if(in_array($filterColumn['attribute'], ['clicks', 'impressions', 'spends', 'sales14d', 'spend'])) {
                                if(in_array($filterColumn['attribute'], ['spends', 'spend'])){
                                    $filterColumn['attribute'] = 'cost';
                                }
                                $having = " ROUND(SUM({$filterColumn['attribute']}), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'RoAS') {
                                $having = " ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'RoAS_per') {
                                $having = " ROUND(IFNULL((SUM(sales)/SUM(cost))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'ACoS') {
                                $having = " ROUND(IFNULL((SUM(cost)/SUM(sales))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'SPC') {
                                $having = " ROUND(IFNULL((SUM(sales)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'CPC') {
                                $having = " ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'CPM') {
                                $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'SPM') {
                                $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'CTR') {
                                $having = " ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                            if($filterColumn['attribute'] == 'CVR') {
                                $having = " ROUND(IFNULL((SUM(purchases)/SUM(clicks))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                                $havingConditions[] = $having;
                            }
                        }
                    }
                    $sbData->having($havingConditions);
                }
                $sbData = $sbData->asArray()->all();
                /*array_walk($sbData, function(&$items) {
                    $items['campaign_type'] = "SPONSORED_BRANDS";
                });*/
            }
            $allDataTemp = ArrayHelper::merge($spData, $sbData);
            $allCampaigns = $allPlacementData = [];
            if(!empty($allDataTemp)) {
                $campaignIds = ArrayHelper::getColumn($allDataTemp, 'campaign_id');
                $campaignIds = array_values(array_unique($campaignIds));
                AllCampaignList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
                $allCampaignList = AllCampaignList::find()
                    ->select(['campaign_id','ad_type','targeting_settings'])
                    ->andWhere(['campaign_id' => $campaignIds])->asArray()->all();
                $allCampaigns = array_column($allCampaignList, null, 'campaign_id');
                foreach ($allDataTemp as $allDataTempItem) {
                    $campaignId = isset($allDataTempItem['campaign_id']) ? $allDataTempItem['campaign_id'] : null;
                    $allDataTempItem['campaign_type'] = isset($allCampaigns[$campaignId]['ad_type']) ? $allCampaigns[$campaignId]['ad_type'] : null;
                    $allDataTempItem['campaign_targeting_type'] = isset($allCampaigns[$campaignId]['targeting_settings']) ? $allCampaigns[$campaignId]['targeting_settings'] : null;
                    $allPlacementData[] = $allDataTempItem;
                }
            }

            return $allPlacementData;

        } catch (\Exception $e) {
            print_r($e->getMessage());die;
            return [];
        }
    }
}
