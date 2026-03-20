<?php

namespace app\modules\advertising\controllers;

use app\components\CommonHelper;
use app\components\ConsoleRunner;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\response\ApiResponse;
use app\components\SpApiHelper;
use app\models\DayPartingCampaign;
use app\models\DayPartingConfiguration;
use app\models\DayPartingData;
use app\models\DayPartingDataSearch;
use app\models\DayPartingHistoryLog;
use app\models\DayPartingHistoryLogSearch;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingHelper;
use app\modules\advertising\models\SpKeywordsReport;
use app\modules\advertising\models\SpKeywordsReportSearch;
use app\modules\advertising\models\SpTargetingReport;
use app\modules\advertising\models\SpTargetingReportSearch;
use Yii;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;
use yii\rest\Controller;

/**
 * Class CampaignsController
 * @package app\modules\advertising\controllers
 */
class DayPartingController extends Controller
{
    public $logHelperObj, $apiResponseObj, $amazonAdvertisingObj, $dbHelperObj, $consoleRunner, $spApiHelperObj;

    public function __construct($id, $module, array $config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->apiResponseObj = (new ApiResponse());
        $this->dbHelperObj = (new DbHelper());
        $this->amazonAdvertisingObj = (new AmazonAdvertisingHelper());
        $this->spApiHelperObj = (new SpApiHelper());
        $this->consoleRunner = (new ConsoleRunner(['file' => '@app/yii']));
        parent::__construct($id, $module, $config);
    }

    /**
     * Get day parting list
     * @return array
     */
    public function actionIndex()
    {
        try {
            DayPartingData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = Yii::$app->request->queryParams;
            $searchModel = new DayPartingDataSearch();
            $dataProvider = $searchModel->search(['DayPartingDataSearch' => $params]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $dayPartingList = $dataProvider->getModels();
            $dayPartingIds = ArrayHelper::getColumn($dayPartingList, 'id');
            $campaignList = $this->getDayPartingCampaignList($dayPartingIds);
            $dayPartingData = [];
            if(!empty($dayPartingList)) {
                foreach ($dayPartingList as $item) {
                    $itemData = $item->getAttributes();
                    $itemData['campaign_list'] = isset($campaignList[$itemData['id']]) ? $campaignList[$itemData['id']] : null;
                    $dayPartingData[] = $itemData;
                }
            }
            $data['records'] = $dayPartingData;
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $result =  $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    protected function getDayPartingCampaignList($dayPartingIds = [])
    {
        $campaignData = $data = [];
        DayPartingCampaign::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
        $campaignList = DayPartingCampaign::find()->select(['day_parting_id', 'campaign_name'])
            ->andWhere(['IN', 'day_parting_id', $dayPartingIds])
            ->groupBy(['day_parting_id','campaign_name'])->asArray()->all();
        if(!empty($campaignList)) {
            foreach ($campaignList as $item) {
                $dayPartingId = $item['day_parting_id'];
                $campaignName = $item['campaign_name'];
                $campaignData[$dayPartingId][] = $campaignName;
            }
        }
        return $campaignData;
    }

    public function actionGetConfiguration($id)
    {
        try {
            DayPartingData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            DayPartingConfiguration::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            DayPartingCampaign::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $dayPartingData = DayPartingData::find()->andWhere(['id' => $id])->asArray()->one();
            $campaignList = $configuration = [];
            $data['profile_name'] = null;
            $data['campaign_type'] = null;
            $data['marketplace_id'] = null;
            $data['days_data'] = null;
            $data['timing_data'] = null;
            $data['campaign_list'] = [];
            $data['configuration_data'] = [];
            if(!empty($dayPartingData)) {
                $data['profile_name'] = $dayPartingData['name'];
                $data['campaign_type'] = $dayPartingData['campaign_type'];
                $data['marketplace_id'] = $dayPartingData['marketplace_id'];
                if(!empty($dayPartingData['days_data'])) {
                    $data['days_data'] = json::decode($dayPartingData['days_data']);
                }
                if(!empty($dayPartingData['timing_data'])) {
                    $data['timing_data'] = json::decode($dayPartingData['timing_data']);
                }
                $campaignList = DayPartingCampaign::find()->andWhere(['day_parting_id' => $id])->asArray()->all();
                $data['ad_group_list'] = $data['keyword_type_list'] = $data['keyword_list'] = [];
                if(!empty($campaignList)) {
                    foreach ($campaignList as $campaignItem) {
                        if(!empty($campaignItem['ad_group_id'])) {
                            $adGroupId = Json::decode($campaignItem['ad_group_id']);
                            $data['ad_group_list'] = array_merge($data['ad_group_list'], $adGroupId);
                        }
                        if(!empty($campaignItem['keyword_type'])) {
                            $adGroupId = Json::decode($campaignItem['keyword_type']);
                            $data['keyword_type_list'] = array_merge($data['keyword_type_list'], $adGroupId);
                        }
                        if(!empty($campaignItem['keyword'])) {
                            $adGroupId = Json::decode($campaignItem['keyword']);
                            $data['keyword_list'] = array_merge($data['keyword_list'], $adGroupId);
                        }
                    }
                }
                $data['campaign_list'] = $campaignList;
                $configurationData = DayPartingConfiguration::find()->andWhere(['day_parting_id' => $id])->asArray()->all();
                if(!empty($configurationData)) {
                    foreach ($configurationData as $configurationDataItem) {
                        $configuration[$configurationDataItem['time_value']][] = [
                            'day_name' => $configurationDataItem['day_name'],
                            'cell_value' => $configurationDataItem['cell_value']
                        ];
                    }
                    $i = 0;
                    foreach ($configuration as $key => $configurationItem) {
                        $configData = [];
                        $configData['key'] = $i;
                        $configData['time'] = $this->getTimeLabel($key);
                        foreach ($configurationItem as $item) {
                            $dayKey = $this->getDayLabel($item['day_name']);
                            $configData[$dayKey] = $item['cell_value'];
                        }
                        $data['configuration_data'][] = $configData;
                        $i++;
                    }
                }
                $result =  $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Day Parting Data not found.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    protected function getTimeLabel($timeValue)
    {
        $timingData = [
            '00:00' => '12am',
            '01:00' => '1am',
            '02:00' => '2am',
            '03:00' => '3am',
            '04:00' => '4am',
            '05:00' => '5am',
            '06:00' => '6am',
            '07:00' => '7am',
            '08:00' => '8am',
            '09:00' => '9am',
            '10:00' => '10am',
            '11:00' => '11am',
            '12:00' => '12pm',
            '13:00' => '1pm',
            '14:00' => '2pm',
            '15:00' => '3pm',
            '16:00' => '4pm',
            '17:00' => '5pm',
            '18:00' => '6pm',
            '19:00' => '7pm',
            '20:00' => '8pm',
            '21:00' => '9pm',
            '22:00' => '10pm',
            '23:00' => '11pm'
        ];
        return isset($timingData[$timeValue]) ? $timingData[$timeValue] : null;
    }

    protected function getDayLabel($dayname)
    {
        $dayNameData = [
            'monday' => 'Mon',
            'tuesday' => 'Tue',
            'wednesday' => 'Wed',
            'thursday' => 'Thu',
            'friday' => 'Fri',
            'saturday' => 'Sat',
            'sunday' => 'Sun',
        ];
        return isset($dayNameData[$dayname]) ? $dayNameData[$dayname] : null;
    }

    /**
     * Create Day parting configuration
     * @return array
     */
    public function actionCreateConfiguration()
    {
        try {
            DayPartingData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            DayPartingConfiguration::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if(!empty($post)) {
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $profileName = isset($post['profile_name']) ? $post['profile_name'] : null;
                $campaignType = isset($post['campaign_type']) ? $post['campaign_type'] : null;
                $marketplaceId = isset($post['marketplace_id']) ? $post['marketplace_id'] : null;
                $daysData = isset($post['days_data']) ? $post['days_data'] : null;
                $timingData = isset($post['timing_data']) ? $post['timing_data'] : null;
                $campaignList = isset($post['campaign_list']) ? $post['campaign_list'] : [];
                $daypartingConfiguration = isset($post['dayparting_configuration']) ? $post['dayparting_configuration'] : [];
                $dayPartingRequest['name'] = $profileName;
                $dayPartingRequest['campaign_type'] = $campaignType;
                $dayPartingRequest['marketplace_id'] = $marketplaceId;
                $dayPartingRequest['days_data'] = $daysData;
                $dayPartingRequest['timing_data'] = $timingData;
                $dayParting = new DayPartingData();
                $dayParting->load(['DayPartingData' => $dayPartingRequest]);
                if(!empty($dayParting->days_data)) {
                    $dayParting->days_data = Json::encode($dayParting->days_data);
                } else {
                    $dayParting->days_data = null;
                }
                if(!empty($dayParting->timing_data)) {
                    $dayParting->timing_data = Json::encode($dayParting->timing_data);
                } else {
                    $dayParting->timing_data = null;
                }
                $dayParting->created_at = time();
                $dayParting->updated_at = time();
                $dayParting->validate();
                $errorList = $dayParting->getErrors();
                if ($errorList) {
                    return $this->apiResponseObj->getJson(ApiResponse::VALIDATION_ERROR, false, \Yii::$app->params['VALIDATION_FAILED'], [], $errorList);
                }
                if ($dayParting->save(false)) {
                    $dayPartingId = $dayParting->id;
                    $dayPartingConfiguration = $dayPartingCampaignData = [];
                    foreach ($campaignList as $campaignItem) {
                        $dayPartingCampaignData[] = [
                            'day_parting_id' => $dayPartingId,
                            'campaign_type' => $campaignItem['campaign_type'],
                            'campaign_name' => $campaignItem['campaign_name'],
                            'campaign_id' => $campaignItem['campaign_id'],
                            'ad_group_id' => isset($campaignItem['ad_group']) ? Json::encode($campaignItem['ad_group']) : "",
                            'keyword_type' => isset($campaignItem['keyword_type']) ? Json::encode($campaignItem['keyword_type']) : "",
                            'keyword' => isset($campaignItem['keyword']) ? Json::encode($campaignItem['keyword']) : "",
                            'marketplace_id' => $campaignItem['marketplace_id'],
                            'created_at' => time(),
                            'updated_at' => time()
                        ];
                    }
                    foreach ($daypartingConfiguration as $configurationItem) {
                        $dayPartingConfiguration[] = [
                            'day_parting_id' => $dayPartingId,
                            'day_name' => $configurationItem['day_name'],
                            'time_value' => $configurationItem['time_value'],
                            'cell_value' => $configurationItem['cell_value'],
                            'marketplace_id' => $marketplaceId,
                            'created_at' => time(),
                            'updated_at' => time()
                        ];
                    }
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                    $dbConnection->open();
                    if(!empty($dayPartingCampaignData)) {
                        $campaignDataColumns = array_keys($dayPartingCampaignData[0]);
                        $campaignDataValues = [];
                        foreach ($dayPartingCampaignData as $reValue) {
                            $campaignDataValues [] = array_values($reValue);
                        }
                        $dbConnection->createCommand()->batchInsert('day_parting_campaign', $campaignDataColumns, $campaignDataValues)->execute();
                    }
                    if(!empty($dayPartingConfiguration)) {
                        $dataColumns = array_keys($dayPartingConfiguration[0]);
                        $dataValues = [];
                        foreach ($dayPartingConfiguration as $reValue) {
                            $dataValues [] = array_values($reValue);
                        }
                        $dbConnection->createCommand()->batchInsert('day_parting_configuration', $dataColumns, $dataValues)->execute();
                    }
                    $dbConnection->close();
                }
                $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Day parting configuration created successfully.', $dayParting);
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Update Day parting configuration
     * @return array
     */
    public function actionUpdateConfiguration($id)
    {
        try {
            DayPartingData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            DayPartingConfiguration::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            DayPartingCampaign::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if(!empty($post)) {
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $profileName = isset($post['profile_name']) ? $post['profile_name'] : null;
                $campaignType = isset($post['campaign_type']) ? $post['campaign_type'] : null;
                $marketplaceId = isset($post['marketplace_id']) ? $post['marketplace_id'] : null;
                $daysData = isset($post['days_data']) ? $post['days_data'] : null;
                $timingData = isset($post['timing_data']) ? $post['timing_data'] : null;
                $campaignList = isset($post['campaign_list']) ? $post['campaign_list'] : [];
                $daypartingConfiguration = isset($post['dayparting_configuration']) ? $post['dayparting_configuration'] : [];
                $dayPartingRequest['name'] = $profileName;
                $dayPartingRequest['campaign_type'] = $campaignType;
                $dayPartingRequest['marketplace_id'] = $marketplaceId;
                $dayPartingRequest['days_data'] = $daysData;
                $dayPartingRequest['timing_data'] = $timingData;
                $dayParting = DayPartingData::findOne($id);
                $dayParting->load(['DayPartingData' => $dayPartingRequest]);
                if(!empty($dayParting->days_data)) {
                    $dayParting->days_data = Json::encode($dayParting->days_data);
                } else {
                    $dayParting->days_data = null;
                }
                if(!empty($dayParting->timing_data)) {
                    $dayParting->timing_data = Json::encode($dayParting->timing_data);
                } else {
                    $dayParting->timing_data = null;
                }
                $dayParting->updated_at = time();
                $dayParting->validate();
                $errorList = $dayParting->getErrors();
                if ($errorList) {
                    return $this->apiResponseObj->getJson(ApiResponse::VALIDATION_ERROR, false, \Yii::$app->params['VALIDATION_FAILED'], [], $errorList);
                }
                if ($dayParting->save(false)) {
                    $dayPartingId = $id;
                    DayPartingConfiguration::deleteAll(['day_parting_id' => $id]);
                    DayPartingCampaign::deleteAll(['day_parting_id' => $id]);
                    $dayPartingConfiguration = $dayPartingCampaignData = [];
                    foreach ($campaignList as $campaignItem) {
                        $dayPartingCampaignData[] = [
                            'day_parting_id' => $dayPartingId,
                            'campaign_type' => $campaignItem['campaign_type'],
                            'campaign_name' => $campaignItem['campaign_name'],
                            'campaign_id' => $campaignItem['campaign_id'],
                            'ad_group_id' => isset($campaignItem['ad_group']) ? Json::encode($campaignItem['ad_group']) : "",
                            'keyword_type' => isset($campaignItem['keyword_type']) ? Json::encode($campaignItem['keyword_type']) : "",
                            'keyword' => isset($campaignItem['keyword']) ? Json::encode($campaignItem['keyword']) : "",
                            'marketplace_id' => $campaignItem['marketplace_id'],
                            'created_at' => time(),
                            'updated_at' => time()
                        ];
                    }
                    foreach ($daypartingConfiguration as $configurationItem) {
                        $dayPartingConfiguration[] = [
                            'day_parting_id' => $dayPartingId,
                            'day_name' => $configurationItem['day_name'],
                            'time_value' => $configurationItem['time_value'],
                            'cell_value' => $configurationItem['cell_value'],
                            'marketplace_id' => $marketplaceId,
                            'created_at' => time(),
                            'updated_at' => time()
                        ];
                    }
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                    $dbConnection->open();
                    if(!empty($dayPartingCampaignData)) {
                        $campaignDataColumns = array_keys($dayPartingCampaignData[0]);
                        $campaignDataValues = [];
                        foreach ($dayPartingCampaignData as $reValue) {
                            $campaignDataValues [] = array_values($reValue);
                        }
                        $dbConnection->createCommand()->batchInsert('day_parting_campaign', $campaignDataColumns, $campaignDataValues)->execute();
                    }
                    if(!empty($dayPartingConfiguration)) {
                        $dataColumns = array_keys($dayPartingConfiguration[0]);
                        $dataValues = [];
                        foreach ($dayPartingConfiguration as $reValue) {
                            $dataValues [] = array_values($reValue);
                        }
                        $dbConnection->createCommand()->batchInsert('day_parting_configuration', $dataColumns, $dataValues)->execute();
                    }
                    $dbConnection->close();
                }
                $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Day parting configuration updated successfully.', $dayParting);
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Update status
     * @param $id
     * @return array
     */
    public function actionUpdateStatus($id)
    {
        try {
            DayPartingData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            DayPartingConfiguration::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (isset($post['status'])) {
                $status = $post['status'];
                $model = DayPartingData::findOne($id);
                if(!empty($model)) {
                    $model->status = $status;
                    $model->save();
                    DayPartingConfiguration::updateAll(['status' => $status], ['day_parting_id' => $model->id]);
                    return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Status updated.', $model->getAttributes());
                } else {
                    return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Day parting not found.');
                }
            }
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Please provide valid data.');
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    /**
     * Get keyword list
     * @return array
     */
    public function actionGetKeywordList()
    {
        try {
            SpTargetingReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = Yii::$app->request->queryParams;
            if (!empty($params)) {
                $keywordList = [];
                $campaignType = isset($params['campaign_type']) ? $params['campaign_type'] : null;
                $campaignIds = isset($params['campaign_ids']) ? Json::decode($params['campaign_ids']) : [];
                $adGroupIds = isset($params['ad_group_ids']) ? Json::decode($params['ad_group_ids']) : [];
                $keywordTypes = isset($params['keyword_type']) ? Json::decode($params['keyword_type']) : [];
                $keywords = isset($params['keyword']) ? Json::decode($params['keyword']) : [];
                $type = isset($params['type']) ? $params['type'] : [];
                $search = isset($params['search']) ? $params['search'] : null;
                if($campaignType == "SPONSORED_PRODUCTS") {
                    $searchModel = new SpTargetingReportSearch();
                    $keywordList = $searchModel->getTargetList($campaignIds, $adGroupIds, $keywordTypes, $keywords, $type, $search);
                }
                return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Keyword list.', $keywordList);
            }
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Please provide valid data.');
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    public function actionActionLogs()
    {
        try {
            DayPartingHistoryLog::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = Yii::$app->request->queryParams;
            $searchModel = new DayPartingHistoryLogSearch();
            $dataProvider = $searchModel->search(['DayPartingHistoryLogSearch' => $params]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $dayPartingHistoryList = $dataProvider->getModels();
            $historyData = [];
            if(!empty($dayPartingHistoryList)) {
                foreach ($dayPartingHistoryList as $item) {
                    $historyItem['id'] = isset($item->id) ? $item->id : 0;
                    $historyItem['date'] = isset($item->date) ? $item->date : null;
                    $historyItem['campaign_name'] = isset($item->campaign_name) ? $item->campaign_name : null;
                    $historyItem['ad_group_name'] = isset($item->ad_group_name) ? $item->ad_group_name : null;
                    $historyItem['keyword_text'] = isset($item->keyword_text) ? $item->keyword_text : null;
                    $historyItem['target_text'] = isset($item->target_text) ? $item->target_text : null;
                    $historyItem['match_type'] = isset($item->match_type) ? $item->match_type : null;
                    $historyItem['old_bid'] = isset($item->old_bid) ? $item->old_bid : 0;
                    $historyItem['new_bid'] = isset($item->new_bid) ? $item->new_bid : 0;
                    $historyItem['time'] = isset($item->time) ? $item->time : null;
                    $historyItem['remark'] = isset($item->remark) ? $item->remark : null;
                    $historyData[] = $historyItem;
                }
            }
            $data['records'] = $historyData;
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $result =  $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

}
