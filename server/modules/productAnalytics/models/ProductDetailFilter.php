<?php

namespace app\modules\productAnalytics\models;

use app\components\DbHelper;
use app\components\LogHelper;
use app\components\MarketplaceHelper;
use app\modules\advertising\models\AllCampaignList;
use app\modules\advertising\models\SdProductAdsReport;
use app\modules\advertising\models\SpAdvertisedProductReport;
use app\modules\report\models\OrderReportData;
use app\modules\report\models\ProductReportData;
use Yii;
use yii\base\Model;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

/**
 * Class keyword targeting
 * @package app\modules\advertising\models
 * @author <GAMITG>
 */
class ProductDetailFilter extends Model
{
    public $start_date, $end_date, $search, $campaign_type, $targeting_type, $campaign_state,
        $match_type, $keyword_state, $metric_filter, $portfolio_id,
        $logHelperObj, $marketplace_id, $dbHelperObj, $asin, $product_ad_state, $product_title,
        $campaign_id, $ad_group_name, $campaign_name, $campaign_status, $is_advertised;

    public function __construct($config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        parent::__construct($config);
    }

    public function rules()
    {
        return [
            [['start_date', 'end_date', 'search', 'campaign_type', 'targeting_type', 'campaign_state', 'match_type', 'keyword_state', 'portfolio_id', 'metric_filter', 'marketplace_id', 'asin', 'product_ad_state', 'product_title', 'metric_filter', 'campaign_id', 'ad_group_name', 'campaign_name', 'campaign_status', 'is_advertised'], 'safe'],
        ];
    }

    public function getAdvProductData($skus = null, $asins = null)
    {
        try {
            $spAdvProductData = SpAdvertisedProductReport::find()
                ->select([
                    'advertised_sku as sku',
                    'advertised_asin as asin',
                    'campaign_id',
                    'campaign_name',
                    'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                    'ROUND(IFNULL(SUM(impressions), 0), 2) AS impressions',
                    'ROUND(IFNULL(SUM(clicks), 0), 2) AS clicks',
                    'ROUND(IFNULL(SUM(purchases7d), 0), 2) AS ads_unit_sold',
                    'ROUND(IFNULL(SUM(sales7d), 0), 2) AS ads_sales',
                    'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                    'ROUND(IFNULL((SUM(clicks)/SUM(impressions))*100, 0), 2) AS CTR', // click through rate
                    'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS',
                ])
                ->andFilterWhere(['BETWEEN', 'report_date', $this->start_date, $this->end_date])
                ->andFilterWhere(['marketplace_id' => $this->marketplace_id])
                ->andFilterWhere(['in', 'advertised_sku', $skus])
                ->andFilterWhere(['in', 'advertised_asin', $asins])
                ->groupBy(['advertised_sku','advertised_asin','campaign_id'])->asArray()->all();

            $sdProductAdData = SdProductAdsReport::find()
                ->select([
                    'sku',
                    'asin',
                    'campaign_id',
                    'campaign_name',
                    'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                    'ROUND(IFNULL(SUM(impressions), 0), 2) AS impressions',
                    'ROUND(IFNULL(SUM(clicks), 0), 2) AS clicks',
                    'ROUND(IFNULL(SUM(attributed_units_ordered14d), 0), 2) AS ads_unit_sold',
                    'ROUND(IFNULL(SUM(attributed_sales7d), 0), 2) AS ads_sales',
                    'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                    'ROUND(IFNULL((SUM(clicks)/SUM(impressions))*100, 0), 2) AS CTR', // click through rate
                    'ROUND(IFNULL((SUM(cost)/SUM(attributed_sales7d))*100, 0), 2) AS ACoS',
                ])
                ->andFilterWhere(['BETWEEN', 'report_date', $this->start_date, $this->end_date])
                ->andFilterWhere(['marketplace_id' => $this->marketplace_id])
                ->andFilterWhere(['in', 'sku', $skus])
                ->andFilterWhere(['in', 'asin', $asins])
                ->groupBy(['sku','asin','campaign_id'])->asArray()->all();

            $allOrderData = [];
            $allDataTemp = ArrayHelper::merge($spAdvProductData, $sdProductAdData);

            $campaignIds = ArrayHelper::getColumn($allDataTemp, 'campaign_id');
            $campaignList = AllCampaignList::find()->select(['ad_type','campaign_id','campaign_name'])
                ->andWhere(['IN', 'campaign_id', $campaignIds])->asArray()->all();
            $campaignDataArray = array_column($campaignList, null, 'campaign_id');

            $allAdvProductData = $campaignName = [];
            if(!empty($allDataTemp)) {
                foreach ($allDataTemp as $item) {
                    $sku = $item['sku'];
                    $asin = $item['asin'];
                    $allAdvProductData[$sku][$asin] = $allAdvProductData[$sku][$asin] ?? [
                            'spend' => 0,
                            'impressions' => 0,
                            'clicks' => 0,
                            'unit_sold' => 0,
                            'organic_sales' => 0,
                            'ads_unit_sold' => 0,
                            'ads_sales' => 0,
                            'CPC' => 0,
                            'CTR' => 0,
                            'ACoS' => 0,
                            'TACoS' => 0,
                            'campaign_name' => []
                        ];

                    $orderQty = isset($allOrderData[$sku][$asin]['quantity']) ? $allOrderData[$sku][$asin]['quantity'] : 0;
                    $orderSale = isset($allOrderData[$sku][$asin]['item_price']) ? $allOrderData[$sku][$asin]['item_price'] : 0;

                    $allAdvProductData[$sku][$asin]['spend'] = round($allAdvProductData[$sku][$asin]['spend'] + $item['spend'], 2);
                    $allAdvProductData[$sku][$asin]['impressions'] += $item['impressions'];
                    $allAdvProductData[$sku][$asin]['clicks'] += $item['clicks'];
                    $allAdvProductData[$sku][$asin]['unit_sold'] += $orderQty;
                    $allAdvProductData[$sku][$asin]['organic_sales'] += $orderSale;
                    $allAdvProductData[$sku][$asin]['ads_unit_sold'] += $item['ads_unit_sold'];
                    $allAdvProductData[$sku][$asin]['ads_sales'] += $item['ads_sales'];

                    $allAdvProductData[$sku][$asin]['CPC'] = round($allAdvProductData[$sku][$asin]['CPC'] + $item['CPC'], 2);
                    $allAdvProductData[$sku][$asin]['CTR'] = round($allAdvProductData[$sku][$asin]['CTR'] + $item['CTR'], 2);
                    $allAdvProductData[$sku][$asin]['ACoS'] = round($allAdvProductData[$sku][$asin]['ACoS'] + $item['ACoS'], 2);

                    $totalSales = (float)($allAdvProductData[$sku][$asin]['organic_sales'] + $allAdvProductData[$sku][$asin]['ads_sales']);
                    if($totalSales > 0) {
                        $cost = (float)$allAdvProductData[$sku][$asin]['spend'];
                        $TACoS = round((($cost / $totalSales)*100), 2);
                        $allAdvProductData[$sku][$asin]['TACoS'] = $TACoS;
                    }

                    $campaignData = isset($campaignDataArray[$item['campaign_id']]) ? $campaignDataArray[$item['campaign_id']] : [];
                    if(!empty($campaignData)) {
                        $allAdvProductData[$sku][$asin]['campaign_name'][] = $campaignData;
                    }
                }
            }
            return $allAdvProductData;

        } catch (\Exception $e) {
            //print_r($e->getMessage());die;
            return [];
        }
    }

    public function getProductAdsData()
    {
        try {
            $spAdvProductData = SpAdvertisedProductReport::find()
                ->select([
                    'advertised_sku as sku',
                    'advertised_asin as asin',
                    'campaign_name',
                    'ad_group_name',
                    'campaign_status',
                    'ROUND(IFNULL(SUM(impressions), 0), 2) AS impressions',
                    'ROUND(IFNULL(SUM(clicks), 0), 2) AS clicks',
                    'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                    'ROUND(IFNULL(SUM(sales14d), 0), 2) AS sales14d',
                    'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales7d',
                    'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS',
                    'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                    'ROUND(IFNULL((SUM(clicks)/SUM(impressions))*100, 0), 2) AS CTR', // click through rate
                    'ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) AS RoAS',
                    'ROUND(IFNULL((SUM(sales7d)/SUM(clicks)), 0), 2) AS SPC',
                    'ROUND(IFNULL((SUM(cost)/SUM(impressions))*1000, 0), 2) AS CPM',
                    'ROUND(IFNULL((SUM(sales7d)/SUM(impressions))*1000, 0), 2) AS SPM',
                    'item_name',
                    'price',
                    'image_url'
                ])
                ->andFilterWhere(['BETWEEN', 'sp_advertised_product_report.report_date', $this->start_date, $this->end_date])
                ->andFilterWhere(['sp_advertised_product_report.marketplace_id' => $this->marketplace_id])
                ->andFilterWhere(['advertised_asin' => $this->asin])
                ->andFilterWhere(['campaign_status' => $this->campaign_status])
                ->andFilterWhere([
                    'OR',
                    ['like', 'advertised_sku', $this->search],
                    ['like', 'advertised_asin', $this->search],
                    ['like', 'item_name', $this->search],
                ])
                ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
                ->andFilterWhere(['like', 'ad_group_name', $this->ad_group_name])
                ->andFilterWhere(['campaign_id' => $this->campaign_id]);
            $spAdvProductData->join('join', ProductReportData::tableName(), 'product_report_data.seller_sku = sp_advertised_product_report.advertised_sku AND product_report_data.asin1 = sp_advertised_product_report.advertised_asin');
            if(!empty($this->is_advertised) && $this->is_advertised != 'Advertised') {
                $spAdvProductData->andWhere('campaign_name IS NULL');
            }
            $spAdvProductData->groupBy(['advertised_sku', 'advertised_asin', 'campaign_id', 'ad_group_id']);
            if(!empty($this->metric_filter)) {
                $metricFilter = Json::decode($this->metric_filter);
                $havingConditions = ['AND'];
                foreach ($metricFilter as $index => $filterColumn) {
                    if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
                        $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
                        if(in_array($filterColumn['attribute'], ['clicks', 'impressions', 'spends', 'sales14d', 'sales7d'])) {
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
                    }
                }
                $spAdvProductData->having($havingConditions);
            }
            $spAdvProductData = $spAdvProductData->asArray()->all();
            array_walk($spAdvProductData, function(&$items) {
                $items['campaign_type'] = "SPONSORED_PRODUCTS";
            });

            $sdProductAdData = SdProductAdsReport::find()
                ->select([
                    'sku',
                    'asin',
                    'campaign_name',
                    'group_name as ad_group_name',
                    'ROUND(IFNULL(SUM(impressions), 0), 2) AS impressions',
                    'ROUND(IFNULL(SUM(clicks), 0), 2) AS clicks',
                    'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                    'ROUND(IFNULL(SUM(attributed_sales14d), 0), 2) AS sales14d',
                    'ROUND(IFNULL((SUM(cost)/SUM(attributed_sales7d))*100, 0), 2) AS ACoS',
                    'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                    'ROUND(IFNULL((SUM(clicks)/SUM(impressions))*100, 0), 2) AS CTR', // click through rate
                    'ROUND(IFNULL((SUM(attributed_sales14d)/SUM(cost)), 0), 2) AS RoAS',
                    'ROUND(IFNULL((SUM(attributed_sales14d)/SUM(clicks)), 0), 2) AS SPC',
                    'ROUND(IFNULL((SUM(cost)/SUM(impressions))*1000, 0), 2) AS CPM',
                    'ROUND(IFNULL((SUM(attributed_sales14d)/SUM(impressions))*1000, 0), 2) AS SPM',
                    'item_name',
                    'price',
                    'image_url'
                ])
                ->andFilterWhere(['BETWEEN', 'sd_product_ads_report.report_date', $this->start_date, $this->end_date])
                ->andFilterWhere(['sd_product_ads_report.marketplace_id' => $this->marketplace_id])
                ->andFilterWhere(['asin' => $this->asin])
                ->andFilterWhere([
                    'OR',
                    ['like', 'sku', $this->search],
                    ['like', 'asin', $this->search],
                    ['like', 'item_name', $this->search],
                ])
                ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
                ->andFilterWhere(['like', 'group_name', $this->ad_group_name])
                ->andFilterWhere(['campaign_id' => $this->campaign_id]);
            $sdProductAdData->join('join', ProductReportData::tableName(), 'product_report_data.seller_sku = sd_product_ads_report.sku AND product_report_data.asin1 = sd_product_ads_report.asin');
            if(!empty($this->is_advertised) && $this->is_advertised != 'Advertised') {
                $sdProductAdData->andWhere('campaign_name IS NULL');
            }
            $sdProductAdData->groupBy(['sku', 'asin', 'campaign_id', 'group_id']);
            if(!empty($this->metric_filter)) {
                $metricFilter = Json::decode($this->metric_filter);
                $havingConditions = ['AND'];
                foreach ($metricFilter as $index => $filterColumn) {
                    if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
                        $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
                        if(in_array($filterColumn['attribute'], ['clicks', 'impressions', 'spends', 'sales14d'])) {
                            $having = " ROUND(SUM({$filterColumn['attribute']}), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if($filterColumn['attribute'] == 'RoAS') {
                            $having = " ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if($filterColumn['attribute'] == 'RoAS_per') {
                            $having = " ROUND(IFNULL((SUM(sales14d)/SUM(cost))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if($filterColumn['attribute'] == 'ACoS') {
                            $having = " ROUND(IFNULL((SUM(cost)/SUM(sales14d))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                            $havingConditions[] = $having;
                        }
                        if($filterColumn['attribute'] == 'SPC') {
                            $having = " ROUND(IFNULL((SUM(sales14d)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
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
                    }
                }
                $sdProductAdData->having($havingConditions);
            }
            $sdProductAdData = $sdProductAdData->asArray()->all();
            if(!empty($sdProductAdData)) {
                array_walk($sdProductAdData, function(&$items) {
                    $items['campaign_status'] = "ENABLED";
                    $items['campaign_type'] = "SPONSORED_DISPLAY";
                });
            }

            $allDataTemp = ArrayHelper::merge($spAdvProductData, $sdProductAdData);
            return $allDataTemp;

        } catch (\Exception $e) {
            //print_r($e->getMessage());die;
            return [];
        }
    }
}
