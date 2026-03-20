<?php

namespace app\modules\advertising\controllers;

use app\components\ConsoleRunner;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\MarketplaceHelper;
use app\components\response\ApiResponse;
use app\models\User;
use app\models\UserCredentials;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingHelper;
use app\modules\advertising\models\CampaignsAnalytics;
use app\modules\advertising\models\Dashboard;
use app\modules\advertising\models\MasterRuleData;
use app\modules\advertising\models\RuleManagement;
use app\modules\advertising\models\SbCampaignsReport;
use app\modules\advertising\models\SpCampaignsReport;
use app\modules\advertising\models\AllCampaignList;
use app\components\CommonHelper;
use app\modules\advertising\models\AllCampaignListSearch;
use PhpOffice\PhpSpreadsheet\Spreadsheet;
use Yii;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;
use yii\rest\Controller;

class CampaignsAnalyticsController extends Controller
{
    public $logHelperObj, $apiResponseObj, $amazonAdvertisingObj, $dbHelperObj, $consoleRunner;

    public function __construct($id, $module, array $config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->apiResponseObj = (new ApiResponse());
        $this->dbHelperObj = (new DbHelper());
        $this->amazonAdvertisingObj = (new AmazonAdvertisingHelper());
        $this->consoleRunner = (new ConsoleRunner(['file' => '@app/yii']));
        parent::__construct($id, $module, $config);
    }

    /**
     * get all campaign data
     * @return array
     */
    public function actionAllCampaignsData()
    {
        try {
            $dashboardModel = new CampaignsAnalytics();
            $param = Yii::$app->request->get();
            $param['advertising_type'] = 'SP,SB,SD';
            $dashboardModel->load(['CampaignsAnalytics' => $param]);
            $data['data'] = $dashboardModel->getAllCampaignsData();
            $data['request_type'] = Yii::$app->request->get('request_type');
            return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data found.', $data);
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    /**
     * Get All Campaign list
     * @return array
     */
    public function actionGetAllCampaignsList()
    {
        try {
            $user = \Yii::$app->params['loggedUserData']['user'];
            AllCampaignList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = Yii::$app->request->queryParams;
            $startDate = isset($params['start_date']) ? $params['start_date'] : null;
            $endDate = isset($params['end_date']) ? $params['end_date'] : null;
            $noPagination = isset($params['no_pagination']) ? $params['no_pagination'] : false;
            $marketplaceId = isset($params['marketplace_id']) ? $params['marketplace_id'] : null;
            $metricFilter = isset($params['metric_filter']) ? Json::decode($params['metric_filter']) : [];
            $searchModel = new AllCampaignListSearch();
            if($noPagination) {
                $records = $searchModel->getAllCampaignList(['AllCampaignListSearch' => $params]);
            } else {
                $dataProvider = $searchModel->search(['AllCampaignListSearch' => $params]);
                $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
                $records = $dataProvider->getModels();
            }
            $campaignIds = array_unique(ArrayHelper::getColumn($records, 'campaign_id'));
            $dashboardModel = new CampaignsAnalytics();
            $param['campaign_id']=$campaignIds;
            $param['start_date']=$startDate;
            $param['end_date']=$endDate;
            $param['marketplace_id']=$marketplaceId;
            $dashboardModel->load(['CampaignsAnalytics' => $param]);
            $campaignData = [];
            $data = $dashboardModel->getAllCampaignsListData($records);
            $campaignList = isset($data['table_data']) ? $data['table_data'] : [];
            if(!empty($campaignList) && !empty($metricFilter)) {
                foreach ($campaignList as $campaignItem) {
                    $isValid = 1;
                    foreach ($metricFilter as $metricFilterItem) {
                        if(!empty($metricFilterItem['attribute']) && !empty($metricFilterItem['operator'])) {
                            if($metricFilterItem['attribute'] == 'spends') {
                                $metricFilterItem['attribute'] = 'spend';
                            }
                            if($metricFilterItem['attribute'] == 'roas') {
                                $metricFilterItem['attribute'] = 'RoAS';
                            }
                            if($metricFilterItem['attribute'] == 'cpc') {
                                $metricFilterItem['attribute'] = 'CPC';
                            }
                            if($metricFilterItem['attribute'] == 'cvr') {
                                $metricFilterItem['attribute'] = 'CVR';
                            }
                            if(in_array($metricFilterItem['attribute'], ['unit_ordered', 'purchases14d', 'total_orders'])) {
                                $metricFilterItem['attribute'] = 'unit_ordered';
                            }
                            if($metricFilterItem['attribute'] == 'ctr') {
                                $metricFilterItem['attribute'] = 'CTR';
                            }
                            if(in_array($metricFilterItem['attribute'], ['ad_sales_percentage', 'total_sales'])) {
                                $metricFilterItem['attribute'] = 'sales';
                            }
                            if($metricFilterItem['attribute'] == 'total_acos') {
                                $metricFilterItem['attribute'] = 'ACoS';
                            }
                            $keyValue = (!empty($campaignItem[$metricFilterItem['attribute']])) ? $campaignItem[$metricFilterItem['attribute']] : 0;
                            $condition = $keyValue.' '.$metricFilterItem['operator'].' '.$metricFilterItem['value'];
                            if (!eval("return $condition;")) {
                                $isValid = 0;
                            }
                        }
                    }
                    if($isValid) {
                        $campaignData[] = $campaignItem;
                    }
                }
            } else {
                $campaignData = $campaignList;
            }
            $impressions = round(array_sum(array_column($campaignData, 'impressions')), 2);
            $clicks = round(array_sum(array_column($campaignData, 'clicks')), 2);
            $CTR = ($impressions > 0) ? round((($clicks / $impressions) * 100), 2) : 0;
            $spend = round(array_sum(array_column($campaignData, 'spend')), 2);
            $CPC = ($clicks > 0) ? round($spend / $clicks, 2) : 0;
            $sales = round(array_sum(array_column($campaignData, 'sales')), 2);
            $ACoS = ($sales > 0) ? round((($spend / $sales) * 100), 2) : 0;
            $RoAS = ($spend > 0) ? round((($sales / $spend)), 2) : 0;
            $SPC = ($clicks > 0) ? round((($sales / $clicks) * 100), 2) : 0;
            $CPM = ($impressions > 0) ? round((($spend / $impressions) * 1000), 2) : 0;
            $sumOnCampaignData = [
                'campaign_count' => isset($campaignData) ? count($campaignData) : 0,
                'budget' => round(array_sum(array_column($campaignData, 'budget_amount')), 2),
                'impressions' => $impressions,
                'clicks' => $clicks,
                'CTR' => $CTR,
                'spend' => $spend,
                'CPC' => $CPC,
                'sales' => $sales,
                'ACoS' => $ACoS,
                'RoAS' => $RoAS,
                'SPC' => $SPC,
                'new_to_brand_orders' => round(array_sum(array_column($campaignData, 'new_to_brand_orders')), 2),
                'unit_ordered' => round(array_sum(array_column($campaignData, 'unit_ordered')), 2),
                'CPM'=>$CPM,
            ];
            $data['table_data'] = $campaignData;
            $data['campaign_filter'] = null;
            if(!empty($user->campaign_filter)) {
                $data['campaign_filter'] = Json::decode($user->campaign_filter);
            } else {
                $data['campaign_filter'] = ["ad_type","targeting_settings","state","budget_type","start_date","end_date","budget_amount","impressions","clicks","CTR","spend","CPC","sales","ACoS","RoAS","new_to_brand_orders","unit_ordered","CPM"];
            }
            $data['request_type'] = Yii::$app->request->get('request_type');
            if($noPagination) {
                $data['pagination'] = null;
            } else {
                $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            }
            $data['sum_on_campaign'] = $sumOnCampaignData;
            return $this->apiResponseObj->getJson(SUCCESS_CODE, STATUS_TRUE, 'Data found.', ($data));
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ERROR_CODE, STATUS_FALSE, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    /**
     *  Export all campaign data
     */
    public function actionCampaignReportExport()
    {
        try {
            $user = \Yii::$app->params['loggedUserData']['user'];
            AllCampaignList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = Yii::$app->request->queryParams;
            $params['is_export'] = 1;
            $startDate = isset($params['start_date']) ? $params['start_date'] : null;
            $endDate = isset($params['end_date']) ? $params['end_date'] : null;
            $noPagination = isset($params['no_pagination']) ? $params['no_pagination'] : false;
            $marketplaceId = isset($params['marketplace_id']) ? $params['marketplace_id'] : null;
            $metricFilter = isset($params['metric_filter']) ? Json::decode($params['metric_filter']) : [];
            $searchModel = new AllCampaignListSearch();
            if($noPagination) {
                $records = $searchModel->getAllCampaignList(['AllCampaignListSearch' => $params]);
            } else {
                $dataProvider = $searchModel->search(['AllCampaignListSearch' => $params]);
                $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
                $records = $dataProvider->getModels();
            }
            $campaignIds = array_unique(ArrayHelper::getColumn($records, 'campaign_id'));
            $dashboardModel = new CampaignsAnalytics();
            $param['campaign_id']=$campaignIds;
            $param['start_date']=$startDate;
            $param['end_date']=$endDate;
            $param['marketplace_id']=$marketplaceId;
            $dashboardModel->load(['CampaignsAnalytics' => $param]);
            $campaignData = [];
            $data = $dashboardModel->getAllCampaignsListData($records);
            $campaignList = isset($data['table_data']) ? $data['table_data'] : [];
            if(!empty($campaignList) && !empty($metricFilter)) {
                foreach ($campaignList as $campaignItem) {
                    $isValid = 1;
                    foreach ($metricFilter as $metricFilterItem) {
                        if(!empty($metricFilterItem['attribute']) && !empty($metricFilterItem['operator'])) {
                            if($metricFilterItem['attribute'] == 'spends') {
                                $metricFilterItem['attribute'] = 'spend';
                            }
                            if($metricFilterItem['attribute'] == 'roas') {
                                $metricFilterItem['attribute'] = 'RoAS';
                            }
                            if($metricFilterItem['attribute'] == 'cpc') {
                                $metricFilterItem['attribute'] = 'CPC';
                            }
                            if($metricFilterItem['attribute'] == 'cvr') {
                                $metricFilterItem['attribute'] = 'CVR';
                            }
                            if(in_array($metricFilterItem['attribute'], ['unit_ordered', 'purchases14d', 'total_orders'])) {
                                $metricFilterItem['attribute'] = 'unit_ordered';
                            }
                            if($metricFilterItem['attribute'] == 'ctr') {
                                $metricFilterItem['attribute'] = 'CTR';
                            }
                            if(in_array($metricFilterItem['attribute'], ['ad_sales_percentage', 'total_sales'])) {
                                $metricFilterItem['attribute'] = 'sales';
                            }
                            if($metricFilterItem['attribute'] == 'total_acos') {
                                $metricFilterItem['attribute'] = 'ACoS';
                            }
                            $keyValue = (!empty($campaignItem[$metricFilterItem['attribute']])) ? $campaignItem[$metricFilterItem['attribute']] : 0;
                            $condition = $keyValue.' '.$metricFilterItem['operator'].' '.$metricFilterItem['value'];
                            if (!eval("return $condition;")) {
                                $isValid = 0;
                            }
                        }
                    }
                    if($isValid) {
                        $campaignData[] = $campaignItem;
                    }
                }
            } else {
                $campaignData = $campaignList;
            }
            $campaignFilter = !empty($user->campaign_filter)
                ? Json::decode($user->campaign_filter)
                : ["ad_type", "targeting_settings", "state", "budget_type", "start_date", "end_date", "budget_amount", "impressions", "clicks", "CTR", "spend", "CPC", "sales", "ACoS", "RoAS", "new_to_brand_orders", "unit_ordered"];

            $exportFileName = 'campaign_data'.'.xlsx';
            if(!empty($campaignData)) {
                $exportCampaignData = [];
                foreach ($campaignData as $item) {
                    $exportItem['campaign_name'] = $item['campaign_name'];
                    foreach ($campaignFilter as $campaignFilterKey) {
                        if($campaignFilterKey == 'state') {
                            $campaignFilterKey = 'status';
                        }
                        if($campaignFilterKey == 'budget_amount') {
                            $campaignFilterKey = 'total_budget';
                        }
                        $exportItem[$campaignFilterKey] = isset($item[$campaignFilterKey]) ? $item[$campaignFilterKey] : "";
                    }
                    $exportCampaignData[] = $exportItem;
                }
                $spreadsheet = new Spreadsheet();
                $sheet = $spreadsheet->getActiveSheet();
                $sheet->getColumnDimension('A')->setWidth(4);
                $headerArray = [];
                if(!empty($exportCampaignData[0])) {
                    $headerArray = array_keys($exportCampaignData[0]);
                    $headerArray = array_map(function($item){
                        if($item == 'unit_ordered') {
                            return 'Units Sold';
                        } else {
                            return ucwords(str_replace('_', ' ', $item));
                        }
                    }, $headerArray);
                }
                $sheet->fromArray($headerArray,NULL,'A1');
                $sheet->fromArray($exportCampaignData,NULL,'A2');
                $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                $writer->save('uploads/export_files/'.$exportFileName);
                Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                unlink('uploads/export_files/'.$exportFileName);
            } else {
                return $this->apiResponseObj->getJson(VALIDATION_ERROR, false, 'Campaign data not found.', null);
            }
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ERROR_CODE, STATUS_FALSE, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }

    }

}
