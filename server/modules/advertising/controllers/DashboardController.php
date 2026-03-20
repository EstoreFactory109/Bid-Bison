<?php

namespace app\modules\advertising\controllers;

use app\components\LogHelper;
use app\components\response\ApiResponse;
use app\modules\advertising\models\Dashboard;
use Yii;
use yii\rest\Controller;

class DashboardController extends Controller
{
    public $logHelperObj;

    public function __construct($id, $module, array $config = [])
    {
        $this->logHelperObj = (new LogHelper());
        parent::__construct($id, $module, $config);
    }

    /**
     * get filter data for filter drop down api
     * @return array
     */
    public function actionFilterData()
    {
        try {
            $model = new Dashboard();
            $data = [
                'match_type_data' => $model->getMatchTypeFilterDropDownList(),
                'advertising_type_data' => $model->getAdvertisingTypeDropDownList(),
                'metrics_data' => $model->getMetricsDropDownList(),
                'profile_data' => $model->getProfileIdList(),
            ];
            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get filter data', null, null, $e);

        }
    }

    /**
     * get dashboard card data api
     * @return array
     */
    public function actionDashboardCardData()
    {
        try {
            $dashboardModel = new Dashboard();
            $dashboardModel->load(['Dashboard' => Yii::$app->request->get()]);
            $data = $dashboardModel->getDashboardAnalyticsData();
            $data['request_type'] = Yii::$app->request->get('request_type');
            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get dashboard card data', null, null, $e);
        }
    }

    /**
     * get product targeting data api
     * @return array
     */
    public function actionTargetingData()
    {
        try {
            $dashboardModel = new Dashboard();
            $dashboardModel->load(['Dashboard' => Yii::$app->request->get()]);
            $data = $dashboardModel->getAdvertisingAllTargetingData();
            $data['request_type'] = Yii::$app->request->get('request_type');
            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get targeting data', null, null, $e);
        }
    }

    /**
     * get active campaigns data api
     * @return array
     */
    public function actionActiveCampaigns()
    {
        try {
            $dashboardModel = new Dashboard();
            $dashboardModel->load(['Dashboard' => Yii::$app->request->get()]);
            $data = $dashboardModel->getDashboardActiveCampaignsData();
            $data['request_type'] = Yii::$app->request->get('request_type');
            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get active campaigns data', null, null, $e);
        }
    }

    /**
     * get performance metrics api
     * @return array
     */
    public function actionPerformanceMetrics()
    {
        try {
            $dashboardModel = new Dashboard();
            $dashboardModel->load(['Dashboard' => Yii::$app->request->get()]);
            $data = $dashboardModel->getDashboardPerformanceMetricsData();
            $data['request_type'] = Yii::$app->request->get('request_type');
            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get performance metrics data', null, null, $e);
        }
    }

    /**
     * get daily performance trend graph api
     * @return array
     */
    public function actionDailyPerformanceTrend()
    {
        try {
            $dashboardModel = new Dashboard();
            $dashboardModel->load(['Dashboard' => Yii::$app->request->get()]);
            $data['data'] = $dashboardModel->getDailyPerformanceTrend();
            $data['request_type'] = Yii::$app->request->get('request_type');
            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get daily Performance Trend data', null, null, $e);
        }
    }

    /**
     * get top search term api
     * @return array
     */
    public function actionTopSearchTerm()
    {
        try {
            $dashboardModel = new Dashboard();
            $dashboardModel->load(['Dashboard' => Yii::$app->request->get()]);
            $data['data'] = $dashboardModel->getTopSearchTerm();
            $data['request_type'] = Yii::$app->request->get('request_type');
            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get top search term data', null, null, $e);
        }
    }

    /**
     * get active keywords api
     * @return array
     */
    public function actionActiveKeywords()
    {
        try {
            $dashboardModel = new Dashboard();
            $dashboardModel->load(['Dashboard' => Yii::$app->request->get()]);
            $data['data'] = $dashboardModel->getActiveKeywords();
            $data['request_type'] = Yii::$app->request->get('request_type');
            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get active keyword data', null, null, $e);
        }
    }


}
