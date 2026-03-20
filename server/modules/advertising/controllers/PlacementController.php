<?php

namespace app\modules\advertising\controllers;

use app\components\CommonHelper;
use app\components\DbHelper;
use app\components\response\ApiResponse;
use app\models\User;
use app\models\UserCredentials;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingHelper;
use app\modules\advertising\models\AdGroupFilter;
use app\modules\advertising\models\AllCampaignList;
use app\modules\advertising\models\PlacementFilter;
use app\modules\advertising\models\SbAdGroupReport;
use app\modules\advertising\models\SdAdGroupReport;
use app\modules\advertising\models\SdProductAdsReport;
use app\modules\advertising\models\SpAdvertisedProductReport;
use app\modules\advertising\models\SpCampaignAdGroupReport;
use app\modules\advertising\models\SpCampaignPlacementReport;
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
class PlacementController extends Controller
{
    public $apiResponseObj, $amazonAdvertisingObj, $dbHelperObj;

    public function __construct($id, $module, array $config = [])
    {
        $this->apiResponseObj = (new ApiResponse());
        $this->amazonAdvertisingObj = (new AmazonAdvertisingHelper());
        $this->dbHelperObj = (new DbHelper());
        parent::__construct($id, $module, $config);
    }

    public function actionGetPlacementList()
    {
        try {
            $user = \Yii::$app->params['loggedUserData']['user'];
            $params = $this->request->queryParams;
            $orderKey = isset($params['order_key']) ? $params['order_key'] : null;
            $orderValue = isset($params['order_value']) ? $params['order_value'] : null;
            $orderValue = ($orderValue == 'SORT_ASC') ? SORT_ASC : SORT_DESC;
            $adType = isset($params['ad_type']) ? $params['ad_type'] : null;
            $placementFilter = new PlacementFilter();
            $placementFilter->load(['PlacementFilter' => $params]);
            $allPlacementData = $placementFilter->getPlacementData();
            if(!empty($adType)) {
                $allPlacementData = array_filter($allPlacementData, function ($item) use ($adType) {
                    return (!empty($adType) && $item['campaign_type'] == $adType);
                });
            }
            $impressions = round(array_sum(array_column($allPlacementData, 'impressions')), 2);
            $clicks = round(array_sum(array_column($allPlacementData, 'clicks')), 2);
            $CTR = ($impressions > 0) ? round((($clicks / $impressions))*100, 2) : 0;
            $spend = round(array_sum(array_column($allPlacementData, 'spend')), 2);
            $CPC = ($clicks > 0) ? round($spend / $clicks, 2) : 0;
            $sales = round(array_sum(array_column($allPlacementData, 'sales14d')), 2);
            $purchases = round(array_sum(array_column($allPlacementData, 'purchases14d')), 2);
            $ACoS = ($sales > 0) ? round((($spend / $sales)*100), 2) : 0;
            $RoAS = ($spend > 0) ? round((($sales / $spend)), 2) : 0;
            $RoASPer = ($spend > 0) ? round((($sales / $spend))*100, 2) : 0;
            $SPC = ($clicks > 0) ? round((($sales / $clicks)), 2) : 0;
            $CPM = ($impressions > 0) ? round((($spend / $impressions))*1000, 2) : 0;
            $SPM = ($impressions > 0) ? round((($sales / $impressions))*1000, 2) : 0;
            $CVR = ($clicks > 0) ? round((($purchases / $clicks)), 2) : 0;
            $sumOfColumnData = [
                'impressions' => $impressions,
                'clicks' => $clicks,
                'CTR' => $CTR,
                'spend' => $spend,
                'CPC' => $CPC,
                'sales' => $sales,
                'purchases' => $purchases,
                'ACoS' => $ACoS,
                'RoAS' => $RoAS,
                'RoAS_per' => $RoASPer,
                'SPC' => $SPC,
                'CPM' => $CPM,
                'SPM' => $SPM,
                'CVR' => $CVR,
            ];
            $dataProvider = new ArrayDataProvider([
                'allModels' => $allPlacementData,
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
            $placementData = array_values($dataProvider->getModels());
            $data['records'] = $placementData;
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $data['sum_of_column_data'] = $sumOfColumnData;
            return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }


}
