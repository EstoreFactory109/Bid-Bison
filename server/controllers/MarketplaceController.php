<?php


namespace app\controllers;

use app\components\CurrencyHelper;
use app\components\MarketplaceHelper;
use app\components\response\ApiResponse;
use app\models\UserCredentials;
use yii\helpers\ArrayHelper;
use yii\web\Controller;
use yii\web\Response;
use Yii;

class MarketplaceController extends Controller
{

    public function actionGetMarketplaceByCredential()
    {
        try {
            $param = Yii::$app->request->queryParams;
            UserCredentials::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            if ($param && isset($param['credential_type'])) {
                $credentialsData = UserCredentials::find()->select(['marketplace_id', 'marketplace'])
                    ->andWhere(['app_type' => 'Marketplace'])
                    ->andWhere(['credential_type' => $param['credential_type']])
                    ->groupBy(['marketplace'])
                    ->all();
            } else {
                $credentialsData = UserCredentials::find()->select(['marketplace_id', 'marketplace'])
                    ->andWhere(['app_type' => 'Marketplace'])
                    ->groupBy(['marketplace'])
                    ->all();
            }
            $marketplace = [];
            foreach ($credentialsData as $app) {
                $temp = [];
                $marketplaceData = MarketplaceHelper::getMarketplaceList($app['marketplace_id']);
                $temp['marketplace_id'] = $app['marketplace_id'];
                $temp['marketplace'] = $app['marketplace'];
                $salesChannelName = MarketplaceHelper::getChannelName($app['marketplace_id']);
                $temp['sales_channel'] = $salesChannelName;
                $temp['marketplace_name'] = MarketplaceHelper::getMarketPlaceNameBySalesChannel($salesChannelName);
                $temp['region'] = isset($marketplaceData['region']) ? $marketplaceData['region'] : null;
                $temp['region_name'] = isset($marketplaceData['region_name']) ? $marketplaceData['region_name'] : null;
                $temp['sellercentral_url'] = isset($marketplaceData['sellercentral_url']) ? $marketplaceData['sellercentral_url'] : null;
                $marketplace[] = $temp;
            }
            $data['marketplace_list'] = $marketplace;
            $data['currency_symbols'] = CurrencyHelper::getCurrencyByMarketplaces();
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get marketplaces by user credentials', null, null, $e);
        }
        return $result;
    }

    public function actionGetMarketplaceByRegion()
    {
        try {
            $data = [];
            $regionData = MarketplaceHelper::getSellingRegion();
            foreach ($regionData as $key => $item) {
                $marketplaceList = MarketplaceHelper::getRegionByMarketplace($key);
                $item['marketplace_list'] = $marketplaceList;
                $data[] = $item;
            }
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get marketplace', null, null, $e);
        }
        return $result;
    }

}