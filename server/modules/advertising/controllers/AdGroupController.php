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
use app\modules\advertising\models\SbAdGroupReport;
use app\modules\advertising\models\SdAdGroupReport;
use app\modules\advertising\models\SdProductAdsReport;
use app\modules\advertising\models\SpAdvertisedProductReport;
use app\modules\advertising\models\SpCampaignAdGroupReport;
use app\modules\productAnalytics\models\ProductDetailFilter;
use app\modules\report\models\ProductReportData;
use app\modules\report\models\ProductReportDataSearch;
use app\modules\advertising\models\SpTargetingReport;
use Yii;
use yii\data\ArrayDataProvider;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;
use yii\rest\Controller;

/**
 * Report controller for the `report` module
 */
class AdGroupController extends Controller
{
    public $apiResponseObj, $amazonAdvertisingObj, $dbHelperObj;

    public function __construct($id, $module, array $config = [])
    {
        $this->apiResponseObj = (new ApiResponse());
        $this->amazonAdvertisingObj = (new AmazonAdvertisingHelper());
        $this->dbHelperObj = (new DbHelper());
        parent::__construct($id, $module, $config);
    }

    public function actionGetAdGroupList()
    {
        try {
            $user = \Yii::$app->params['loggedUserData']['user'];
            SpTargetingReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            SbAdGroupReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            SdAdGroupReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = $this->request->queryParams;
            $orderKey = isset($params['order_key']) ? $params['order_key'] : null;
            $orderValue = isset($params['order_value']) ? $params['order_value'] : null;
            $orderValue = ($orderValue == 'SORT_ASC') ? SORT_ASC : SORT_DESC;
            $adType = isset($params['ad_type']) ? $params['ad_type'] : null;
            $adGroupFilter = new AdGroupFilter();
            $adGroupFilter->load(['AdGroupFilter' => $params]);
            $allAdGroupData = $adGroupFilter->getAdGroupData();
            if(!empty($adType)) {
                $allAdGroupData = array_filter($allAdGroupData, function ($item) use ($adType) {
                    return (!empty($adType) && $item['campaign_type'] == $adType);
                });
            }
            $impressions = round(array_sum(array_column($allAdGroupData, 'impressions')), 2);
            $clicks = round(array_sum(array_column($allAdGroupData, 'clicks')), 2);
            $CTR = ($impressions > 0) ? round((($clicks / $impressions))*100, 2) : 0;
            $spend = round(array_sum(array_column($allAdGroupData, 'spend')), 2);
            $CPC = ($clicks > 0) ? round($spend / $clicks, 2) : 0;
            $sales = round(array_sum(array_column($allAdGroupData, 'sales14d')), 2);
            $purchases = round(array_sum(array_column($allAdGroupData, 'purchases14d')), 2);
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
                'allModels' => $allAdGroupData,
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
            $adGroupData = array_values($dataProvider->getModels());
            $data['records'] = $adGroupData;
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $data['sum_of_column_data'] = $sumOfColumnData;
            return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    public function actionUpdateAdGroup()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if(!empty($post)) {
                $marketplaceId = isset($post['marketplace_id']) ? $post['marketplace_id'] : null;
                $campaignType = isset($post['campaign_type']) ? $post['campaign_type'] : null;
                $adGroupId = isset($post['adGroup_id']) ? $post['adGroup_id'] : null;
                $spAdGroupId = isset($post['sp_adGroup_id']) ? $post['sp_adGroup_id'] : null;
                $sbAdGroupId = isset($post['sb_adGroup_id']) ? $post['sb_adGroup_id'] : null;
                $sdAdGroupId = isset($post['sd_adGroup_id']) ? $post['sd_adGroup_id'] : null;
                $state = isset($post['state']) ? $post['state'] : null;
                $bid = isset($post['default_bid']) ? $post['default_bid'] : 0;
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                $dbConnection->open();
                $userCredential = $dbConnection->createCommand("SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id = '{$marketplaceId}' ", [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE])->queryOne();
                if(!empty($userCredential)) {
                    if(!empty($state) || !empty($bid)) {
                        if(!empty($spAdGroupId)) {
                            $spAdGroupIds = explode(',', $spAdGroupId);
                            $adGroupRequestData["adGroupIdFilter"] = ["include" => $spAdGroupIds];
                            $adGroupData = $this->amazonAdvertisingObj->getAdGroupList($dbConnection, $userCredential, $adGroupRequestData);
                            if(!empty($adGroupData['response']['adGroups'])) {
                                $adGroups = isset($adGroupData['response']['adGroups']) ? $adGroupData['response']['adGroups'] : [];
                                foreach ($adGroups as $adGroup) {
                                    $campaignId = isset($adGroup['campaignId']) ? $adGroup['campaignId'] : null;
                                    $adGroupId = isset($adGroup['adGroupId']) ? $adGroup['adGroupId'] : null;
                                    $adGroupName = isset($adGroup['name']) ? $adGroup['name'] : null;
                                    $manualAdGroupData['adGroupId'] = $adGroup['adGroupId'];
                                    if(!empty($state)) {
                                        $manualAdGroupData['state'] = $state;
                                    }
                                    if(!empty($bid)) {
                                        $manualAdGroupData['defaultBid'] = (float)$bid;
                                    }
                                    $adGroupRequestBody["adGroups"][] = $manualAdGroupData;
                                    $updateAdGroupResponse = $this->amazonAdvertisingObj->updateAgGroup($dbConnection, $userCredential, $adGroupRequestBody);
                                    if($updateAdGroupResponse['status'] && !empty($updateAdGroupResponse['response']['adGroups']['success'][0])) {
                                        $updateAdGroup = isset($updateAdGroupResponse['response']['adGroups']['success'][0]) ? $updateAdGroupResponse['response']['adGroups']['success'][0] : [];
                                        $data['ad_group'] = isset($updateAdGroup['adGroup']) ? $updateAdGroup['adGroup'] : null;
                                    }
                                    $errorMsg = null;
                                    if(!empty($updateAdGroupResponse['response']['adGroups']['error'])) {
                                        $errorMsg = Json::encode($updateAdGroupResponse['response']['adGroups']['error']);
                                    }
                                    $adGroupUpdateLog = ['advertising_type' => 'SPONSORED_PRODUCTS', 'campaign_id' => $campaignId,
                                        'ad_group_id' => $adGroupId, 'ad_group' => $adGroupName,
                                        'bid' => $bid, 'ad_group_status' => $state,
                                        'note' => $errorMsg, 'marketplace_id' => $marketplaceId, 'created_at' => time(),
                                        'updated_at' => time()];
                                    $dbConnection->createCommand()->insert('ad_group_update_log', $adGroupUpdateLog)->execute();
                                }
                            }
                        }
                        if(!empty($sbAdGroupId)) {
                            $sbAdGroupIds = explode(',', $sbAdGroupId);
                            $brandAdGroupRequestData["adGroupIdFilter"] = ["include" => $sbAdGroupIds];
                            $brandAdGroupData = $this->amazonAdvertisingObj->getBrandAdGroupList($dbConnection, $userCredential, $brandAdGroupRequestData);
                            if(!empty($brandAdGroupData['response']['adGroups'])) {
                                $adGroups = isset($brandAdGroupData['response']['adGroups']) ? $brandAdGroupData['response']['adGroups'] : [];
                                foreach ($adGroups as $adGroup) {
                                    $campaignId = isset($adGroup['campaignId']) ? $adGroup['campaignId'] : null;
                                    $adGroupId = isset($adGroup['adGroupId']) ? $adGroup['adGroupId'] : null;
                                    $adGroupName = isset($adGroup['name']) ? $adGroup['name'] : null;
                                    $manualAdGroupData['adGroupId'] = $adGroup['adGroupId'];
                                    if(!empty($state)) {
                                        $manualAdGroupData['state'] = $state;
                                    }
                                    if(!empty($bid)) {
                                        //$manualKeywordTargetingData['bid'] = (float)$keywordBid;
                                    }
                                    $adGroupRequestBody['adGroups'][] = $manualAdGroupData;
                                    $updateBrandAdGroupResponse = $this->amazonAdvertisingObj->updateBrandAdGroup($dbConnection, $userCredential, $adGroupRequestBody);
                                    if($updateBrandAdGroupResponse['status'] && !empty($updateBrandAdGroupResponse['response']['adGroups']['success'][0]['adGroup'])) {
                                        $updateBrandAdGroup = isset($updateBrandAdGroupResponse['response']['adGroups']['success'][0]) ? $updateBrandAdGroupResponse['response']['adGroups']['success'][0] : [];
                                        $data['ad_group'] = isset($updateBrandAdGroup['adGroup']) ? $updateBrandAdGroup['adGroup'] : null;
                                    }
                                    $errorMsg = null;
                                    if(!empty($updateBrandAdGroupResponse['response']['adGroups']['error'])) {
                                        $errorMsg = Json::encode($updateBrandAdGroupResponse['response']['adGroups']['error']);
                                    }
                                    $adGroupUpdateLog = ['advertising_type' => 'SPONSORED_BRANDS', 'campaign_id' => $campaignId,
                                        'ad_group_id' => $adGroupId, 'ad_group' => $adGroupName,
                                        'bid' => 0, 'ad_group_status' => $state,
                                        'note' => $errorMsg, 'marketplace_id' => $marketplaceId, 'created_at' => time(),
                                        'updated_at' => time()];
                                    $dbConnection->createCommand()->insert('ad_group_update_log', $adGroupUpdateLog)->execute();
                                }
                            }
                        }
                        if(!empty($sdAdGroupId)) {
                            $displayAdGroupRequestData["adGroupIdFilter"] = $sdAdGroupId;
                            $displayAdGroupData = $this->amazonAdvertisingObj->getDisplayAdGroupList($dbConnection, $userCredential, $displayAdGroupRequestData);
                            if(!empty($displayAdGroupData['response'])) {
                                $displayAdGroups = isset($displayAdGroupData['response']) ? $displayAdGroupData['response'] : [];
                                foreach ($displayAdGroups as $displayAdGroup) {
                                    $campaignId = isset($displayAdGroup['campaignId']) ? $displayAdGroup['campaignId'] : null;
                                    $adGroupId = isset($displayAdGroup['adGroupId']) ? $displayAdGroup['adGroupId'] : null;
                                    $adGroupName = isset($displayAdGroup['name']) ? $displayAdGroup['name'] : null;
                                    $manualDisplayAdGroupData['adGroupId'] = $displayAdGroup['adGroupId'];
                                    if(!empty($state)) {
                                        $manualDisplayAdGroupData['state'] = strtolower($state);
                                    }
                                    if(!empty($bid)) {
                                        $manualDisplayAdGroupData['defaultBid'] = (float)$bid;
                                    }
                                    $displayAdGroupRequestBody[] = $manualDisplayAdGroupData;
                                    $updateDisplayAdGroupResponse = $this->amazonAdvertisingObj->updateDisplayAdGroup($dbConnection, $userCredential, $displayAdGroupRequestBody);
                                    if($updateDisplayAdGroupResponse['status'] && !empty($updateDisplayAdGroupResponse['response'][0])) {
                                        $updateDisplayAdGroup = isset($updateDisplayAdGroupResponse['response'][0]) ? $updateDisplayAdGroupResponse['response'][0] : [];
                                        $data['ad_group'] = isset($updateDisplayAdGroup) ? $updateDisplayAdGroup : null;
                                    }
                                    $errorMsg = null;
                                    if(!empty($updateDisplayAdGroupResponse['error'])) {
                                        $errorMsg = Json::encode($updateDisplayAdGroupResponse['error']);
                                    }
                                    $adGroupUpdateLog = ['advertising_type' => 'SPONSORED_DISPLAY', 'campaign_id' => $campaignId,
                                        'ad_group_id' => $adGroupId, 'ad_group' => $adGroupName,
                                        'bid' => $bid, 'ad_group_status' => $state,
                                        'note' => $errorMsg, 'marketplace_id' => $marketplaceId, 'created_at' => time(),
                                        'updated_at' => time()];
                                    $dbConnection->createCommand()->insert('ad_group_update_log', $adGroupUpdateLog)->execute();
                                }
                            }
                        }
                        if(empty($spAdGroupId) && empty($sbAdGroupId) && empty($sdAdGroupId)) {
                            $result = ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Ad-group data not found.');
                        } else {
                            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Ad-group data updated.', null);
                        }
                    } else {
                        $result = ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Request Data is empty');
                    }
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
                }
                $dbConnection->close();
            } else {
                $result = ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Request Data is empty');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

}
