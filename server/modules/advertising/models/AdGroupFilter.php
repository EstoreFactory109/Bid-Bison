<?php

namespace app\modules\advertising\models;

use app\components\DbHelper;
use app\components\LogHelper;
use app\components\MarketplaceHelper;
use app\modules\advertising\models\AllCampaignList;
use app\modules\advertising\models\SdProductAdsReport;
use app\modules\advertising\models\SpAdvertisedProductReport;
use app\modules\report\models\OrderReportData;
use app\modules\report\models\ProductReportData;
use app\modules\advertising\models\SpTargetingReport;
use Yii;
use yii\base\Model;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

/**
 * Class keyword targeting
 * @package app\modules\advertising\models
 * @author <GAMITG>
 */
class AdGroupFilter extends Model
{
    public $start_date, $end_date, $search, $campaign_type, $targeting_type, $campaign_state,
        $match_type, $keyword_state, $metric_filter, $portfolio_id,
        $logHelperObj, $marketplace_id, $dbHelperObj, $asin, $ad_status, $campaign_id, $campaign_name;

    public function __construct($config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        parent::__construct($config);
    }

    public function rules()
    {
        return [
            [['start_date', 'end_date', 'search', 'campaign_type', 'targeting_type', 'campaign_state', 'match_type', 'keyword_state', 'portfolio_id', 'metric_filter', 'marketplace_id', 'asin', 'ad_status', 'campaign_id', 'campaign_name'], 'safe'],
        ];
    }


    public function getAdGroupData()
    {
        try {
            $spAdGroupData = SpTargetingReport::find()
                ->select([
                    'campaign_name',
                    'campaign_status',
                    'ad_group_name',
                    // 'ad_status',
                    'ad_group_id',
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
                // ->andFilterWhere(['ad_status' => $this->ad_status])
                ->andFilterWhere([
                    'AND',
                    ['like', 'campaign_name', $this->campaign_name],
                    ['like', 'ad_group_name', $this->search]
                ])
                ->andFilterWhere(['campaign_id' => $this->campaign_id])
                ->groupBy(['ad_group_id']);
            if (!empty($this->metric_filter)) {
                $metricFilter = Json::decode($this->metric_filter);
                $havingConditions = ['AND'];
                foreach ($metricFilter as $index => $filterColumn) {
                    if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
                        if ($filterColumn['operator'] == "==") {
                            $filterColumn['operator'] = "=";
                        }
                        $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
                        if (in_array($filterColumn['attribute'], ['clicks', 'impressions', 'spends', 'sales14d', 'sales7d', 'spend'])) {
                            if (in_array($filterColumn['attribute'], ['spends', 'spend'])) {
                                $filterColumn['attribute'] = 'cost';
                            }
                            $having = " ROUND(SUM({$filterColumn['attribute']}), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'RoAS') {
                            $having = " ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'RoAS_per') {
                            $having = " ROUND(IFNULL((SUM(sales7d)/SUM(cost))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'ACoS') {
                            $having = " ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'SPC') {
                            $having = " ROUND(IFNULL((SUM(sales7d)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'CPC') {
                            $having = " ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'CPM') {
                            $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'SPM') {
                            $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'CTR') {
                            $having = " ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'CVR') {
                            $having = " ROUND(IFNULL((SUM(purchases7d)/SUM(clicks))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                    }
                }
                $spAdGroupData->having($havingConditions);
            }
            $spAdGroupData = $spAdGroupData->asArray()->all();
            array_walk($spAdGroupData, function (&$items) {
                $items['campaign_type'] = "SPONSORED_PRODUCTS";
            });

            $sbAdGroupData = SbAdGroupReport::find()
                ->select([
                    'campaign_name',
                    'campaign_status',
                    'ad_group_name',
                    'ad_status',
                    'ad_group_id',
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
                ->andFilterWhere(['ad_status' => $this->ad_status])
                ->andFilterWhere(['campaign_id' => $this->campaign_id])
                ->andFilterWhere([
                    'AND',
                    ['like', 'campaign_name', $this->campaign_name],
                    ['like', 'ad_group_name', $this->search]
                ])
                ->groupBy(['ad_group_id']);
            if (!empty($this->metric_filter)) {
                $metricFilter = Json::decode($this->metric_filter);
                $havingConditions = ['AND'];
                foreach ($metricFilter as $index => $filterColumn) {
                    if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
                        if ($filterColumn['operator'] == "==") {
                            $filterColumn['operator'] = "=";
                        }
                        $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
                        if (in_array($filterColumn['attribute'], ['clicks', 'impressions', 'spends', 'sales14d', 'spend'])) {
                            if (in_array($filterColumn['attribute'], ['spends', 'spend'])) {
                                $filterColumn['attribute'] = 'cost';
                            }
                            $having = " ROUND(SUM({$filterColumn['attribute']}), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'RoAS') {
                            $having = " ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'RoAS_per') {
                            $having = " ROUND(IFNULL((SUM(sales14d)/SUM(cost))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'ACoS') {
                            $having = " ROUND(IFNULL((SUM(cost)/SUM(sales14d))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'SPC') {
                            $having = " ROUND(IFNULL((SUM(sales14d)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'CPC') {
                            $having = " ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'CPM') {
                            $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'SPM') {
                            $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'CTR') {
                            $having = " ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'CVR') {
                            $having = " ROUND(IFNULL((SUM(purchases)/SUM(clicks))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                    }
                }
                $sbAdGroupData->having($havingConditions);
            }
            $sbAdGroupData = $sbAdGroupData->asArray()->all();
            if (!empty($sbAdGroupData)) {
                array_walk($sbAdGroupData, function (&$items) {
                    $items['campaign_type'] = "SPONSORED_BRANDS";
                });
            }

            $sdAdGroupData = SdAdGroupReport::find()
                ->select([
                    'campaign_name',
                    'ad_group_name',
                    'ad_group_id',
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
                    'ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0)*1000, 2) AS CPM',
                    'ROUND(IFNULL((SUM(sales)/SUM(impressions)), 0)*1000, 2) AS SPM',
                    'ROUND(IFNULL((SUM(purchases)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                ])
                ->andFilterWhere(['BETWEEN', 'report_date', $this->start_date, $this->end_date])
                ->andFilterWhere(['marketplace_id' => $this->marketplace_id])
                ->andFilterWhere(['campaign_id' => $this->campaign_id])
                ->andFilterWhere([
                    'AND',
                    ['like', 'campaign_name', $this->campaign_name],
                    ['like', 'ad_group_name', $this->search]
                ])
                ->groupBy(['ad_group_id']);
            if (!empty($this->metric_filter)) {
                $metricFilter = Json::decode($this->metric_filter);
                $havingConditions = ['AND'];
                foreach ($metricFilter as $index => $filterColumn) {
                    if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
                        if ($filterColumn['operator'] == "==") {
                            $filterColumn['operator'] = "=";
                        }
                        $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
                        if (in_array($filterColumn['attribute'], ['clicks', 'impressions', 'spends', 'sales14d', 'spend'])) {
                            if (in_array($filterColumn['attribute'], ['spends', 'spend'])) {
                                $filterColumn['attribute'] = 'cost';
                            }
                            $having = " ROUND(SUM({$filterColumn['attribute']}), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'RoAS') {
                            $having = " ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'RoAS_per') {
                            $having = " ROUND(IFNULL((SUM(sales14d)/SUM(cost))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'ACoS') {
                            $having = " ROUND(IFNULL((SUM(cost)/SUM(sales14d))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'SPC') {
                            $having = " ROUND(IFNULL((SUM(sales14d)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'CPC') {
                            $having = " ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'CPM') {
                            $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'SPM') {
                            $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'CTR') {
                            $having = " ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if ($filterColumn['attribute'] == 'CVR') {
                            $having = " ROUND(IFNULL((SUM(purchases)/SUM(clicks))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                    }
                }
                $sdAdGroupData->having($havingConditions);
            }
            $sdAdGroupData = $sdAdGroupData->asArray()->all();
            if (!empty($sdAdGroupData)) {
                array_walk($sdAdGroupData, function (&$items) {
                    $items['campaign_status'] = "ENABLED";
                    $items['ad_status'] = "ENABLED";
                    $items['campaign_type'] = "SPONSORED_DISPLAY";
                });
            }

            $allDataTemp = ArrayHelper::merge($spAdGroupData, $sbAdGroupData, $sdAdGroupData);

            return $allDataTemp;
        } catch (\Exception $e) {
            //print_r($e->getMessage());die;
            return [];
        }
    }
}
