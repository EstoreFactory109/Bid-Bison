<?php

namespace app\modules\advertising\controllers;

use app\components\CommonHelper;
use app\components\ConsoleRunner;
use app\components\DbHelper;
use app\components\MarketplaceHelper;
use app\models\UserCredentials;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingHelper;
use app\modules\advertising\models\AdvAppliedRuleLogs;
use app\modules\advertising\models\AdvAppliedRuleLogsSearch;
use app\modules\advertising\models\AdvRuleExecutionLogs;
use app\modules\advertising\models\AdvRuleExecutionLogsSearch;
use app\modules\advertising\models\MasterRuleData;
use app\modules\advertising\models\MasterRuleDataSearch;
use app\modules\advertising\models\RuleManagement;
use app\modules\advertising\models\RuleManagementSearch;
use app\modules\advertising\models\SpAdvertisedProductReport;
use app\modules\advertising\models\SpTargetingReportSearch;
use app\modules\applicationLogs\models\SystemEventProcesses;
use Yii;
use app\components\LogHelper;
use app\components\response\ApiResponse;
use yii\data\ArrayDataProvider;
use yii\helpers\Json;
use yii\rbac\Rule;
use yii\rest\Controller;

/**
 * RuleManagementController implements the API for RuleManagement model.
 */
class RuleManagementController extends Controller
{
    public $logHelperObj, $apiResponseObj, $amazonAdvertisingObj, $dbHelperObj, $consoleRunner;

    public function __construct($id, $module, array $config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        $this->apiResponseObj = (new ApiResponse());
        $this->amazonAdvertisingObj = (new AmazonAdvertisingHelper());
        $this->consoleRunner = (new ConsoleRunner(['file' => '@app/yii']));
        parent::__construct($id, $module, $config);
    }

    /**
     * get Rule list API
     * @return array
     */
    public function actionRuleList()
    {
        try {
            $user = \Yii::$app->params['loggedUserData']['user'];
            RuleManagement::setDb($user['db_name']);
            MasterRuleData::setDb($user['db_name']);
            $params = $this->request->queryParams;
            $searchModel = new MasterRuleDataSearch();
            $dataProvider = $searchModel->search(['MasterRuleDataSearch' => $params]);
            if (isset($params['no_pagination'])) {
                $dataProvider->pagination = false;
            } else {
                $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            }
            $allData = $dataProvider->getModels();
            $allModels = [];
            foreach ($allData as $model) {
                $subRuleList = $model->getSubRuleList()->asArray()->all();
                $allModels[] = (array)$model->getAttributes() + ['sub_rule_list' => $subRuleList];
            }
            $data['records'] = $allModels;
            if (!isset($params['no_pagination'])) {
                $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            }
            return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson($e->getCode(), false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    /**
     * get drop down data for create rule drop down api
     * @return array
     */
    public function actionGetRuleDropDownData()
    {
        try {
            $model = new RuleManagement();
            $data = [
                'attributes_dd_data' => $model->getRuleAttributeDropDownList(),
                'operators_dd_data' => $model->getRuleOperatorDropDownList(),
                'budget_rule_type_dd_data' => $model->getBudgetRuleTypeList(),
                'budget_rule_operators_dd_data' => $model->getBudgetRuleOperatorDropDownList(),
                'budget_rule_attributes_dd_data' => $model->getBudgetRuleAttributeDropDownList()
            ];
            return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data found.', $data);
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    /**
     * create Rule API
     * @return array
     */
    public function actionCreateRule()
    {
        try {
            MasterRuleData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            RuleManagement::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            SpAdvertisedProductReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (!empty($post)) {
                $user = \Yii::$app->params['loggedUserData']['user'];
                $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
                if ($marketplaceId) {
                    $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplaceId);
                    $marketplace = isset($marketplaceData['name']) ? $marketplaceData['name'] : null;
                    $subRules = (isset($post['sub_rules']) && !empty($post['sub_rules'])) ? $post['sub_rules'] : [];
                    $validationResponse = $subRuleAttributes = [];

                    if (!empty($subRules)) {
                        $masterRuleModel = new MasterRuleData();
                        $masterRuleModel->load(['MasterRuleData' => $post]);
                        $masterRuleModel->validate();
                        $errorList = $masterRuleModel->getErrors();
                        if ($errorList) {
                            return $this->apiResponseObj->getJson(ApiResponse::VALIDATION_ERROR, false, \Yii::$app->params['VALIDATION_FAILED'], [], $errorList);
                        }
                        //$includedAsinList = $masterRuleModel->getCampaignIncludedAsinList($masterRuleModel->campaign_list, $user['db_name']);
                        $masterRuleModel->campaign_list = Json::encode($masterRuleModel->campaign_list);
                        $masterRuleModel->asin_included = null; //Json::encode($includedAsinList);
                        $masterRuleModel->marketplace_name = $marketplace;
                        $masterRuleModel->next_execution_time = time();

                        if ($masterRuleModel->schedule_week_days) {
                            $masterRuleModel->schedule_week_days = Json::encode($masterRuleModel->schedule_week_days);
                        } else {
                            $masterRuleModel->schedule_week_days = null;
                        }

                        $modelData = [];
                        foreach ($subRules as $subRule) {
                            $model = new RuleManagement();
                            $model->scenario = 'create';
                            $model->load(['RuleManagement' => $subRule]);
                            $model->rule_status = $masterRuleModel->rule_status;
                            $model->campaign_list = $masterRuleModel->campaign_list;
                            $model->criteria = Json::encode($model->criteria);

                            if (!empty($model->filtered_by)) {
                                $model->filtered_by = Json::encode($model->filtered_by);
                            } else {
                                $model->filtered_by = null;
                            }

                            if (!empty($model->time_periods)) {
                                $model->time_periods = Json::encode($model->time_periods);
                            } else {
                                $model->time_periods = null;
                            }

                            if (!empty($model->exclude_campaigns)) {
                                $model->exclude_campaigns = Json::encode($model->exclude_campaigns);
                            } else {
                                $model->exclude_campaigns = null;
                            }

                            $model->asin_included = $masterRuleModel->asin_included;
                            $model->marketplace_name = $masterRuleModel->marketplace_name;
                            $model->marketplace_id = $masterRuleModel->marketplace_id;
                            $modelData[] = $model;
                            $model->validate();
                            $errorList = $model->getErrors();
                            if ($errorList) {
                                $validationResponse[$model->rule_name] = $errorList;
                            }
                        }
                        if ($validationResponse) {
                            return $this->apiResponseObj->getJson(ApiResponse::VALIDATION_ERROR, false, \Yii::$app->params['VALIDATION_FAILED'], [], $validationResponse);
                        }

                        if ($masterRuleModel->save(false)) {
                            foreach ($modelData as $model) {
                                $model->master_rule_id = $masterRuleModel->id;
                                if ($model->save(false)) {
                                    $subRuleAttributes[] = $model->getAttributes(null, ['status']);
                                }
                            }
                            $masterRuleAttributes = $masterRuleModel->getAttributes();
                            $data = [
                                'master_rule' => $masterRuleAttributes,
                                'sub_rules' => $subRuleAttributes
                            ];
                            $this->consoleRunner->run("advertising/campaign-rules/create-rule-logs {$user['id']} {$masterRuleModel->id}");
                            return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Rule has been created successfully.', $data);
                        } else {
                            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Something went wrong while storing master rule data.');
                        }
                    } else {
                        return $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide at least one sub rule data.');
                    }
                } else {
                    return $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
                }
            }
            return $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide valid data.');
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    /**
     * update master rule API
     * @param $id
     * @return array
     */
    public function actionUpdateRule($id)
    {
        try {
            MasterRuleData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            RuleManagement::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            SpAdvertisedProductReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (!empty($post)) {
                $user = \Yii::$app->params['loggedUserData']['user'];
                $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
                if ($marketplaceId) {
                    $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplaceId);
                    $subRules = (isset($post['sub_rules']) && !empty($post['sub_rules'])) ? $post['sub_rules'] : [];
                    $marketplace = isset($marketplaceData['name']) ? $marketplaceData['name'] : null;
                    $ruleType = (isset($post['rule_type']) && !empty($post['rule_type'])) ? $post['rule_type'] : null;
                    $deleteSubRules = (isset($post['delete_sub_rules']) && !empty($post['delete_sub_rules'])) ? $post['delete_sub_rules'] : [];
                    $validationResponse = $subRuleAttributes = [];
                    if(!empty($deleteSubRules)) {
                        RuleManagement::updateAll(['deleted_at' => time()], ['IN', 'id', $deleteSubRules]);
                        unset($post['delete_sub_rules']);
                    }
                    if (!empty($subRules)) {
                        $masterRuleModel = MasterRuleData::findOne($id);
                        $masterRuleModel->load(['MasterRuleData' => $post]);
                        $masterRuleModel->validate();
                        $errorList = $masterRuleModel->getErrors();
                        if ($errorList) {
                            return $this->apiResponseObj->getJson(ApiResponse::VALIDATION_ERROR, false, \Yii::$app->params['VALIDATION_FAILED'], [], $errorList);
                        }
                        //$includedAsinList = $masterRuleModel->getCampaignIncludedAsinList($masterRuleModel->campaign_list, $user['db_name']);
                        $masterRuleModel->campaign_list = Json::encode($masterRuleModel->campaign_list);
                        $masterRuleModel->asin_included = null; //Json::encode($includedAsinList);
                        $masterRuleModel->marketplace_name = $marketplace;
                        //$masterRuleModel->next_execution_time = time();

                        if (!empty($masterRuleModel->schedule_week_days)) {
                            $masterRuleModel->schedule_week_days = Json::encode($masterRuleModel->schedule_week_days);
                        } else {
                            $masterRuleModel->schedule_week_days = null;
                        }

                        $modelData = [];
                        foreach ($subRules as $subRule) {
                            if (!isset($subRule['id'])) {
                                return $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide at sub rule id.');
                            }
                            if(!empty($subRule['id'])) {
                                $model = RuleManagement::findOne($subRule['id']);
                            } else {
                                $model = new RuleManagement();
                            }
                            $model->load(['RuleManagement' => $subRule]);
                            if(empty($subRule['id'])) {
                                $model->master_rule_id = $masterRuleModel->id;
                            }
                            $model->rule_status = $masterRuleModel->rule_status;
                            $model->campaign_list = $masterRuleModel->campaign_list;
                            $model->criteria = Json::encode($model->criteria);

                            if (!empty($model->filtered_by)) {
                                $model->filtered_by = Json::encode($model->filtered_by);
                            } else {
                                $model->filtered_by = null;
                            }

                            if (!empty($model->time_periods)) {
                                $model->time_periods = Json::encode($model->time_periods);
                            } else {
                                $model->time_periods = null;
                            }

                            if (!empty($model->exclude_campaigns)) {
                                $model->exclude_campaigns = Json::encode($model->exclude_campaigns);
                            } else {
                                $model->exclude_campaigns = null;
                            }

                            $model->asin_included = $masterRuleModel->asin_included;
                            $model->marketplace_name = $masterRuleModel->marketplace_name;
                            $model->marketplace_id = $masterRuleModel->marketplace_id;
                            $modelData[] = $model;
                            $model->validate();
                            $errorList = $model->getErrors();
                            if ($errorList) {
                                $validationResponse[$model->rule_name] = $errorList;
                            }
                        }
                        if ($validationResponse) {
                            return $this->apiResponseObj->getJson(ApiResponse::VALIDATION_ERROR, false, \Yii::$app->params['VALIDATION_FAILED'], [], $validationResponse);
                        }

                        if ($masterRuleModel->save(false)) {
                            foreach ($modelData as $model) {
                                if ($model->save(false)) {
                                    $subRuleAttributes[] = $model->getAttributes(null, ['status']);
                                }
                            }
                            $masterRuleAttributes = $masterRuleModel->getAttributes();
                            $data = [
                                'master_rule' => $masterRuleAttributes,
                                'sub_rules' => $subRuleAttributes
                            ];
                            $this->consoleRunner->run("advertising/campaign-rules/create-rule-logs {$user['id']} {$masterRuleModel->id}");
                            return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Rule has been updated successfully.', $data);
                        } else {
                            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Something went wrong while updating master rule data.');
                        }
                    } else {
                        return $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide at least one sub rule data.');
                    }
                } else {
                    return $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
                }
            }
            return $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide valid data.');
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    /**
     * delete master rule API
     * @param $id
     * @return array
     * @throws \Throwable
     */
    public function actionDeleteMasterRule($id)
    {
        try {
            MasterRuleData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            RuleManagement::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $model = MasterRuleData::findOne($id);
            if ($model) {
                if ($model->delete()) {
                    RuleManagement::deleteAll(['master_rule_id' => $id]);
                    $data = [
                        'id' => $id
                    ];
                    return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Master Rule Deleted.', $data);
                }
                return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Master Rule did not Delete.');
            }
            return $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, 'Master Rule not found.');
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson($e->getCode(), false, 'Something went wrong while deleting master rule', null, null, $e);
        }
    }

    /**
     * get applied rule log list
     * @return array
     */
    public function actionAppliedRuleLogs()
    {
        try {
            AdvRuleExecutionLogs::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            RuleManagement::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = $this->request->queryParams;
            $logDate = isset($params['date']) ? $params['date'] : null;
            $masterRuleId = isset($params['master_rule_id']) ? $params['master_rule_id'] : null;
            $type = isset($params['type']) ? $params['type'] : null;
            $searchModel = new AdvRuleExecutionLogsSearch();
            $dataProvider = $searchModel->search(['AdvRuleExecutionLogsSearch' => $params]);
            $dataProvider->query->andFilterWhere(['date' => $logDate]);
            $dataProvider->query->andFilterWhere(['master_rule_id' => $masterRuleId]);
            if($type == 'success') {
                $dataProvider->query->andWhere(['display_change_text' => 'SUCCESS']);
            } else if($type == 'failed') {
                $dataProvider->query->andWhere(['<>', 'display_change_text', 'SUCCESS']);
            }
            $dataProvider->query->orderBy(['id' => SORT_DESC]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            if (isset($params['no_pagination'])) {
                $dataProvider->pagination = false;
            } else {
                $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            }
            $allData = $dataProvider->getModels();
            $allModels = [];
            $ruleData = RuleManagement::getRuleList();
            foreach ($allData as $model) {
                $allModels[] = [
                    'id' => $model['id'],
                    'date' => $model['date'],
                    'rule_name' => (isset($ruleData[$model['rule_id']]['rule_name'])) ? $ruleData[$model['rule_id']]['rule_name'] : null,
                    'rule_type' => $model['rule_type'],
                    'rule_applied_time' => $model['created_at'],
                    'campaign_name' => $model['campaign_name'],
                    'campaign_id' => $model['campaign_id'],
                    'ad_group_id' => $model['ad_group_id'],
                    'ad_group_name' => $model['ad_group_name'],
                    'targeting_text' => $model['keyword_text'],
                    'match_type' => $model['match_type'],
                    'targeting_expression_type' => $model['targeting_expression_type'],
                    'targeting_expression_value' => $model['targeting_expression_value'],
                    'old_value' => ($model['old_bid']) ? $model['old_bid'] : $model['old_budget'],
                    'new_value' => ($model['new_bid']) ? $model['new_bid'] : $model['new_budget'],
                    'change_type' => (isset($ruleData[$model['rule_id']]['bid_change_type'])) ? $ruleData[$model['rule_id']]['bid_change_type'] : null,
                    'change_value_type' => (isset($ruleData[$model['rule_id']]['bid_value_type'])) ? $ruleData[$model['rule_id']]['bid_value_type'] : null,
                    'change_value' => (isset($ruleData[$model['rule_id']]['bid_value'])) ? $ruleData[$model['rule_id']]['bid_value'] : null,
                    'display_change_text' => $model['display_change_text'],
                    'remark' => $model['remark'],
                    'marketplace_id' => $model['marketplace_id'],
                    'marketplace_name' => $model['marketplace_name'],
                    'profile_id' => $model['profile_id'],
                ];
            }
            $data['records'] = $allModels;
            //$data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            if (!isset($params['no_pagination'])) {
                $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            }
            return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson($e->getCode(), false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    /**
     * get budget's recommended events API
     * @return array
     */
    public function actionGetRecommendedEvents()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
            if ($marketplaceId) {
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                $dbConnection->open();
                $userCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryOne();
                if ($userCredential) {
                    $campaignId = (isset($post['campaign_id'])) ? $post['campaign_id'] : null;
                    if ($campaignId) {
                        $responses = $this->amazonAdvertisingObj->getBudgetRecommendedEvents($dbConnection, $userCredential, $campaignId);
                        if ($responses['status']) {
                            return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Recommended events fetched.', $responses['data']);
                        }
                        return $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'There is issue to fetch recommended events.', [], $responses['error']);
                    }
                    return $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide campaign id.');
                }
                $dbConnection->close();
                return $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
            }
            return $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    /**
     * Update rule status
     */
    public function actionUpdateStatusRule($id)
    {
        try {
            MasterRuleData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            RuleManagement::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (!empty($post['rule_status'])) {
                $user = \Yii::$app->params['loggedUserData']['user'];
                $ruleStatus = $post['rule_status'];
                $masterRuleModel = MasterRuleData::findOne($id);
                if(!empty($masterRuleModel)) {
                    MasterRuleData::updateAll(['rule_status' => $ruleStatus, 'schedule_week_day_index' => 0, 'next_execution_time' => time()], ['id' => $id]);
                    RuleManagement::updateAll(['rule_status' => $ruleStatus], ['master_rule_id' => $id]);
                    $this->consoleRunner->run("advertising/campaign-rules/create-rule-logs {$user['id']} {$id}");
                    return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Rule status updated.');
                } else {
                    return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Master Rule not found.');
                }
            }
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Please provide valid data.');
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    public function actionGetRule($id = null)
    {
        try {
            $user = \Yii::$app->params['loggedUserData']['user'];
            RuleManagement::setDb($user['db_name']);
            MasterRuleData::setDb($user['db_name']);
            if (($model = MasterRuleData::findOne($id)) !== null) {
                $masterRuleData = $model->getAttributes();
                $masterRuleData['schedule_week_days'] = isset($masterRuleData['schedule_week_days']) ? Json::decode($masterRuleData['schedule_week_days']) : null;
                $subRuleList = RuleManagement::find()->andWhere(['master_rule_id' => $masterRuleData['id']])
                    ->andWhere(['deleted_at' => null])->asArray()->all();
                $masterRuleData['sub_rule_list'] = $subRuleList;
                $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $masterRuleData);
            } else {
                $result = ApiResponse::getJson(ApiResponse::NOT_FOUND_CODE, false, 'Rule not found.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson($e->getCode(), false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * get action logs
     * @return array
     */
    public function actionGetActionLogs()
    {
        try {
            AdvRuleExecutionLogs::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            RuleManagement::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = $this->request->queryParams;
            $masterRuleId = isset($params['master_rule_id']) ? $params['master_rule_id'] : 0;
            $actionLogs = AdvRuleExecutionLogs::find()->select("date, COUNT(CASE WHEN display_change_text = 'SUCCESS' THEN id END) as success_log, 
            COUNT(CASE WHEN display_change_text <> 'SUCCESS' THEN id END) as failed_log")
                ->andWhere(['master_rule_id' => $masterRuleId])->groupBy(['date'])->orderBy(['date' => SORT_DESC])->asArray()->all();
            $dataProvider = new ArrayDataProvider([
                'allModels' => $actionLogs,
            ]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $data['records'] = array_values($dataProvider->getModels());
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson($e->getCode(), false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    /**
     * Get targeting data
     * @return array
     */
    public function actionGetTargetList()
    {
        try {
            SpTargetingReportSearch::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = Yii::$app->request->queryParams;
            if (!empty($params)) {
                $keywordList = [];
                $campaignType = isset($params['campaign_type']) ? $params['campaign_type'] : [];
                $campaignIds = isset($params['campaign_ids']) ? Json::decode($params['campaign_ids']) : [];
                $adGroupIds = isset($params['ad_group_ids']) ? Json::decode($params['ad_group_ids']) : [];
                $keywordTypes = isset($params['keyword_type']) ? Json::decode($params['keyword_type']) : [];
                $keywords = isset($params['keyword']) ? Json::decode($params['keyword']) : [];
                $type = isset($params['type']) ? $params['type'] : [];
                $search = isset($params['search']) ? $params['search'] : [];
                $searchModel = new SpTargetingReportSearch();
                $keywordList = $searchModel->getTargetList($campaignIds, $adGroupIds, $keywordTypes, $keywords, $type, $search);
                return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Targeting list.', $keywordList);
            }
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Please provide valid data.');
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }


}
