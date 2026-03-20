<?php

namespace app\controllers;

use app\components\CommonHelper;
use app\components\response\ApiResponse;
use app\models\SystemEventProcesses;
use app\models\SystemEventProcessesSearch;
use app\models\UserCredentials;
use app\models\UserDataScheduler;
use app\models\UserDataSchedulerSearch;
use app\models\UserSystemEventLog;
use app\models\UserSystemEventLogSearch;
use Yii;
use yii\helpers\ArrayHelper;
use yii\rest\Controller;

class SystemLogController extends Controller
{

    public function actionCentralLogSystem()
    {
        try {
            SystemEventProcesses::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $searchModel = new SystemEventProcessesSearch();
            $param = Yii::$app->request->queryParams;
            $endDate = isset($param['end_date']) ? $param['end_date'] : date('Y-m-d', strtotime('1 day', time()));
            $startDate = isset($param['start_date']) ? $param['start_date'] : date('Y-m-d', strtotime('-30 days', strtotime($endDate)));
            $searchModel->filter_date = $startDate . " - " . $endDate;
            $dataProvider = $searchModel->search(['SystemEventProcessesSearch' => $this->request->queryParams]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $data['records'] = $dataProvider->getModels();
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get Central Logs System', null, null, $e);
        }
        return $result;
    }

    public function actionUserSystemLog()
    {
        try {
            UserSystemEventLog::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $searchModel = new UserSystemEventLogSearch();
            $dataProvider = $searchModel->search(['UserSystemEventLogSearch' => $this->request->queryParams]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $data['records'] = $dataProvider->getModels();
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User System Event Log Data Found.', $data);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get apps', null, null, $e);
        }
        return $result;
    }

    public function actionDataScheduler()
    {
        try {
            UserDataScheduler::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = $this->request->queryParams;
            $searchModel = new UserDataSchedulerSearch();
            $search = isset($params['search']) ? $params['search'] : null;
            $searchModel->setParam($search);
            $dataProvider = $searchModel->search(['UserDataSchedulerSearch' => $params]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $data['records'] = $dataProvider->getModels();
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User Data Scheduler Found.', $data);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get apps', null, null, $e);
        }
        return $result;
    }

    public function actionEventNameList()
    {
        try{
            SystemEventProcesses::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $systemEvent = new SystemEventProcesses();
            $data = $systemEvent->getEventNameList();
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get apps', null, null, $e);
        }
        return $result;
    }


}
