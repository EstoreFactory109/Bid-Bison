<?php

namespace app\modules\productAnalytics\controllers;

use app\components\CommonHelper;
use app\components\response\ApiResponse;
use app\models\User;
use app\modules\advertising\models\AllCampaignList;
use app\modules\advertising\models\SdProductAdsReport;
use app\modules\advertising\models\SpAdvertisedProductReport;
use app\modules\productAnalytics\models\ProductDetailFilter;
use app\modules\report\models\ProductReportData;
use app\modules\report\models\ProductReportDataSearch;
use Yii;
use yii\data\ArrayDataProvider;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;
use yii\rest\Controller;

/**
 * Report controller for the `report` module
 */
class ProductDetailController extends Controller
{
    public $apiResponseObj;

    public function __construct($id, $module, array $config = [])
    {
        $this->apiResponseObj = (new ApiResponse());
        parent::__construct($id, $module, $config);
    }

    /**
     * get product list
     * @return array
     */
    public function actionGetProduct()
    {
        try {
            $user = \Yii::$app->params['loggedUserData']['user'];
            ProductReportData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            SpAdvertisedProductReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            SdProductAdsReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = $this->request->queryParams;
            $searchModel = new ProductReportDataSearch();
            $dataProvider = $searchModel->search(['ProductReportDataSearch' => $params]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $productsList = $dataProvider->getModels();
            $skus = ArrayHelper::getColumn($productsList, 'seller_sku');
            $asins = ArrayHelper::getColumn($productsList, 'asin1');
            $productDetailFilter = new ProductDetailFilter();
            $productDetailFilter->load(['ProductDetailFilter' => $params]);
            $allAdvproductData = $productDetailFilter->getAdvProductData($skus, $asins);
           
            $productData = [];
            if(!empty($productsList)) {
                foreach ($productsList as $productItem) {
                    $product = $productItem->getAttributes();
                    if(!empty($allAdvproductData[$product['seller_sku']][$product['asin1']])) {
                        $advProductData = $allAdvproductData[$product['seller_sku']][$product['asin1']];
                        unset($advProductData['sku']);
                        unset($advProductData['asin']);
                    } else {
                        $advProductData = [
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
                            'campaign_name' => [],
                        ];
                    }
                    $productData[] = array_merge($product, $advProductData);
                }
            }
            $impressions = round(array_sum(array_column($productsList, 'impressions')), 2);
            $clicks = round(array_sum(array_column($productsList, 'clicks')), 2);
            $CTR = ($impressions > 0) ? round((($clicks / $impressions) * 100), 2) : 0;
            $spend = round(array_sum(array_column($productsList, 'spend')), 2);
            $CPC = ($clicks > 0) ? round($spend / $clicks, 2) : 0;
            $sales = round(array_sum(array_column($productsList, 'sales14d')), 2);
            $total_price= round(array_sum(array_column($productsList, 'price')), 2);
            $ACoS = ($sales > 0) ? round((($spend / $sales) * 100), 2) : 0;
            $RoAS = ($spend > 0) ? round((($sales / $spend)), 2) : 0;
            $SPC = ($clicks > 0) ? round((($sales / $clicks)), 2) : 0;
            $CPM = ($impressions > 0) ? round((($spend / $impressions) * 1000), 2) : 0;
            $SPM = ($impressions > 0) ? round((($sales / $impressions) * 1000), 2) : 0;
            $total_stock_quantity = round(array_sum(array_column($productsList, 'stock_quantity')), 2);
            $total_ads_unit_sold= round(array_sum(array_column($productsList, 'ads_unit_sold')), 2);
            $total_ads_sales=round(array_sum(array_column($productsList, 'ads_sales')), 2);
            $TACoS=round(array_sum(array_column($productsList, 'TACoS')), 2);
            $unit_sold=round(array_sum(array_column($productsList,'unit_sold')));
            $total_organic_sales=round(array_sum(array_column($productsList,'organic_sales')));
            $total_sales_rank=round(array_sum(array_column($productsList,'sales_rank')));
            $sumOnProductAdsData = [
                'impressions' => $impressions,
                'clicks' => $clicks,
                'CTR' => $CTR,
                'spend' => $spend,
                'CPC' => $CPC,
                'sales' => $sales,
                'ACoS' => $ACoS,
                'RoAS' => $RoAS,
                'SPC' => $SPC,
                'CPM' => $CPM,
                'SPM' => $SPM,
                'total_price' => $total_price,
                'total_stock_quantity' => $total_stock_quantity,
                'total_ads_unit_sold' => $total_ads_unit_sold,
                'total_ads_sales' => $total_ads_sales,
                'TACoS'=>$TACoS,
                'unit_sold'=>$unit_sold,
                'total_organic_sales'=>$total_organic_sales,
                'total_sales_rank'=>$total_sales_rank
            ];
          
            $data['records'] = $productData;
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $data['product_ads_sum_data'] = $sumOnProductAdsData;
            return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    /**
     * Get product ads campaign data api
     * @return array
     */
    public function actionProductAds()
    {
        try {
            $user = \Yii::$app->params['loggedUserData']['user'];
            ProductReportData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            SpAdvertisedProductReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            SdProductAdsReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            AllCampaignList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = $this->request->queryParams;
            $orderKey = isset($params['order_key']) ? $params['order_key'] : null;
            $orderValue = isset($params['order_value']) ? $params['order_value'] : null;
            $orderValue = ($orderValue == 'SORT_ASC') ? SORT_ASC : SORT_DESC;
            $adType = isset($params['ad_type']) ? $params['ad_type'] : null;
            $campaignStatus = isset($params['campaign_status']) ? $params['campaign_status'] : null;
            $productDetailFilter = new ProductDetailFilter();
            $productDetailFilter->load(['ProductDetailFilter' => $params]);
            $allProductAdsData = $productDetailFilter->getProductAdsData();
            if(!empty($adType)) {
                $allProductAdsData = array_filter($allProductAdsData, function ($item) use ($adType) {
                    return (!empty($adType) && $item['campaign_type'] == $adType);
                });
            }
            if(!empty($campaignStatus)) {
                $allProductAdsData = array_filter($allProductAdsData, function ($item) use ($campaignStatus) {
                    return (!empty($campaignStatus) && $item['campaign_status'] == $campaignStatus);
                });
            }
            $impressions = round(array_sum(array_column($allProductAdsData, 'impressions')), 2);
            $clicks = round(array_sum(array_column($allProductAdsData, 'clicks')), 2);
            $CTR = ($impressions > 0) ? round((($clicks / $impressions) * 100), 2) : 0;
            $spend = round(array_sum(array_column($allProductAdsData, 'spend')), 2);
            $CPC = ($clicks > 0) ? round($spend / $clicks, 2) : 0;
            $sales = round(array_sum(array_column($allProductAdsData, 'sales14d')), 2);
            $ACoS = ($sales > 0) ? round((($spend / $sales) * 100), 2) : 0;
            $RoAS = ($spend > 0) ? round((($sales / $spend)), 2) : 0;
            $SPC = ($clicks > 0) ? round((($sales / $clicks) * 100), 2) : 0;
            $CPM = ($impressions > 0) ? round((($spend / $impressions) * 1000), 2) : 0;
            $SPM = ($impressions > 0) ? round((($sales / $impressions) * 1000), 2) : 0;
            $RoASPer = ($spend > 0) ? round((($sales / $spend))*100, 2) : 0;
            $sumOnProductAdsData = [
                'impressions' => $impressions,
                'clicks' => $clicks,
                'CTR' => $CTR,
                'spend' => $spend,
                'CPC' => $CPC,
                'sales' => $sales,
                'ACoS' => $ACoS,
                'RoAS' => $RoAS,
                'SPC' => $SPC,
                'CPM' => $CPM,
                'SPM' => $SPM,
                'RoAS_per' => $RoASPer,
            ];

            $dataProvider = new ArrayDataProvider([
                'allModels' => $allProductAdsData,
            ]);
            $dataProvider->sort->attributes = [
                $orderKey => [
                    'asc' => [$orderKey => SORT_ASC],
                    'desc' => [$orderKey => SORT_DESC],
                    'default' => $orderValue,
                    'label' => ucfirst($orderKey), // Optional: Set a user-friendly label
                ],
            ];
            $dataProvider->sort->defaultOrder = [$orderKey => $orderValue];
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $productData = array_values($dataProvider->getModels());
            $data['records'] = $productData;
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $data['product_ads_sum_data'] = $sumOnProductAdsData;
            return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

}
