<?php

namespace app\controllers;

use app\components\CommonHelper;
use app\components\DbHelper;
use app\components\response\ApiResponse;
use app\models\AcosIncreasingByHigherMargin;
use app\models\AcosIncreasingByHigherMarginSearch;
use app\models\AdvPerformanceReduced;
use app\models\AdvPerformanceReducedSearch;
use app\models\NegativeSellerFeedback;
use app\models\NegativeSellerFeedbackSearch;
use app\models\PaymentBillingNotification;
use app\models\PaymentBillingNotificationSearch;
use app\models\ProductOfferData;
use app\models\ProductOfferDataSearch;
use app\models\RecommendationAlertsHistory;
use app\models\UserCredentials;
use app\modules\report\models\ProductReportData;
use app\modules\report\models\ProductReportDataSearch;
use Yii;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;
use yii\rest\Controller;

class RecommendationAlertsController extends Controller
{
    public $dbHelperObj;

    public function __construct($id, $module, $config = [])
    {
        $this->dbHelperObj = (new DbHelper());
        parent::__construct($id, $module, $config);
    }

    /**
     * Get recommendation alert data
     * @return array
     */
    public function actionIndex()
    {
        try {
            ProductReportData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $user = \Yii::$app->params['loggedUserData']['user'];
            $params = $this->request->queryParams;
            $marketplaceId = isset($params['marketplace_id']) ? $params['marketplace_id'] : null;
            $productReport = (new ProductReportData());
            $alertData = $productReport->getRecommendationAlertsData($user, $marketplaceId);
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $alertData);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get alert', null, null, $e);
        }
        return $result;
    }

    /**
     * Get alert product list
     * @return array
     */
    public function actionProductList()
    {
        try {
            ProductReportData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $user = \Yii::$app->params['loggedUserData']['user'];
            $params = $this->request->queryParams;
            $marketplaceId = isset($params['marketplace_id']) ? $params['marketplace_id'] : null;
            $type = isset($params['type']) ? $params['type'] : null;
            if($type == "negative_seller_feedbacks") {
                NegativeSellerFeedback::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
                $searchModel = new NegativeSellerFeedbackSearch();
                $dataProvider = $searchModel->search(['NegativeSellerFeedbackSearch' => $params]);
                $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
                $feedbacks = $dataProvider->getModels();
                $data['records'] = $feedbacks;
            } elseif ($type == "payment_billing_notifications") {
                PaymentBillingNotification::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
                $searchModel = new PaymentBillingNotificationSearch();
                $dataProvider = $searchModel->search(['PaymentBillingNotificationSearch' => $params]);
                $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
                $notifications = $dataProvider->getModels();
                $data['records'] = $notifications;
            } elseif ($type == "buyBox_affected_products") {
                ProductOfferData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
                $searchModel = new ProductOfferDataSearch();
                $dataProvider = $searchModel->search(['ProductOfferDataSearch' => $params]);
                $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
                $productOfferData = $dataProvider->getModels();
                $data['records'] = $productOfferData;
            } elseif ($type == "acos_increasing_by_higher_margin") {
                AcosIncreasingByHigherMargin::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
                $searchModel = new AcosIncreasingByHigherMarginSearch();
                $dataProvider = $searchModel->search(['AcosIncreasingByHigherMarginSearch' => $params]);
                $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
                $acosMarginData = $dataProvider->getModels();
                $data['records'] = $acosMarginData;
            } elseif ($type == "adv_performance_reduced") {
                AdvPerformanceReduced::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
                $searchModel = new AdvPerformanceReducedSearch();
                $dataProvider = $searchModel->search(['AdvPerformanceReducedSearch' => $params]);
                $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
                $acosMarginData = $dataProvider->getModels();
                $data['records'] = $acosMarginData;
            } else {
                $searchModel = new ProductReportDataSearch();
                $params['asins'] = [];
                if(!empty($params['type']) && $params['type'] == 'diff_sku_of_same_asin') {
                    $params['asins'] = $searchModel->getDiffSkuOfSameAsinProduct($user, $marketplaceId);
                }
                $dataProvider = $searchModel->search(['ProductReportDataSearch' => $params]);
                $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
                $productData = $dataProvider->getModels();
                $data['records'] = $productData;
            }
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get alert product list', null, null, $e);
        }
        return $result;
    }

    public function actionUnreadNotification()
    {
        try {
            RecommendationAlertsHistory::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $user = \Yii::$app->params['loggedUserData']['user'];
            $params = $this->request->queryParams;
            $marketplaceId = isset($params['marketplace_id']) ? $params['marketplace_id'] : null;
            $historyDate = isset($params['history_date']) ? $params['history_date'] : null;
            $type = isset($params['type']) ? $params['type'] : null;
            $notification = RecommendationAlertsHistory::find()
                ->select(['history_date', 'alert_type', 'is_read', 'count(id) as total'])
                ->andFilterWhere(['marketplace_id' => $marketplaceId])
                ->andFilterWhere(['history_date' => $historyDate])
                ->andWhere(['is_read' => 0])
                ->groupBy('alert_type')
                ->asArray()->all();
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $notification);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get unread notification', null, null, $e);
        }
        return $result;
    }

    public function actionUpdateUnreadNotification()
    {
        try {
            RecommendationAlertsHistory::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if(!empty($post)) {
                $marketplaceId = isset($post['marketplace_id']) ? $post['marketplace_id'] : null;
                $type = isset($post['alert_type']) ? $post['alert_type'] : null;
                $historyDate = isset($post['history_date']) ? $post['history_date'] : null;
                RecommendationAlertsHistory::updateAll(['is_read' => 1], ['history_date' => $historyDate, 'alert_type' => $type, 'marketplace_id' => $marketplaceId]);
                $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Notification read status updated.', null);
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on update unread notification', null, null, $e);
        }
        return $result;
    }

}
