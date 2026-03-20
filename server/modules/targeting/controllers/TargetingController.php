<?php

namespace app\modules\targeting\controllers;

use app\components\CommonHelper;
use app\components\ConsoleRunner;
use app\components\CurrencyHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\MarketplaceHelper;
use app\components\response\ApiResponse;
use app\components\SpApiHelper;
use app\models\UserCredentials;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingHelper;
use app\modules\advertising\models\AdvertisingCampaigns;
use app\modules\advertising\models\AdvertisingCampaignsSearch;
use app\modules\advertising\models\AllCampaignList;
use app\modules\advertising\models\AllCampaignListSearch;
use app\modules\advertising\models\SpKeywordsReport;
use app\modules\advertising\models\SpKeywordsReportSearch;
use app\modules\advertising\models\SpSearchTermReport;
use app\modules\targeting\models\AllSearchTermList;
use app\modules\targeting\models\AllSearchTermListSearch;
use app\modules\targeting\models\AllTargetingList;
use app\modules\targeting\models\AllTargetingListSearch;
use Yii;
use yii\data\ActiveDataProvider;
use yii\data\ArrayDataProvider;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;
use yii\rest\Controller;

/**
 * Class CampaignsController
 * @package app\modules\advertising\controllers
 */
class TargetingController extends Controller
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
     * Get keyword list
     * @return array
     */
    public function actionGetKeywordList()
    {
        try {
            AllTargetingList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = Yii::$app->request->queryParams;
            $searchModel = new AllTargetingListSearch();
            $dataProvider = $searchModel->search(['AllTargetingListSearch' => $params]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $keywordData = $dataProvider->getModels();
            $keywordList = [];
            if(!empty($keywordData)) {
                foreach ($keywordData as $item) {
                    $keyword = $item->getattributes(['id', 'keyword', 'campaign_name', 'campaign_type', 'campaign_status',
                        'keyword_id', 'ad_keyword_status',
                        'impressions', 'clicks', 'cost', 'sales14d', 'match_type', 'keyword_bid', 'targeting_type',
                        'ad_group_name']);
                    $keyword['RoAS'] = $keyword['RoAS_per'] = $keyword['ACoS'] = $keyword['SPC'] = $keyword['CPC'] =
                        $keyword['CPM'] = $keyword['SPM'] = $keyword['CTR'] = 0;
                    if(!empty($keyword['cost'])) {
                        $RoAS = ROUND(($keyword['sales14d'] / $keyword['cost']), 2);
                        $keyword['RoAS'] = $RoAS;
                    }
                    if(!empty($keyword['cost'])) {
                        $RoASPer = ROUND(($keyword['sales14d'] / $keyword['cost']) * 100, 2);
                        $keyword['RoAS_per'] = $RoASPer;
                    }
                    if(!empty($keyword['sales14d'])) {
                        $ACos = ROUND(($keyword['cost'] / $keyword['sales14d'])*100, 2);
                        $keyword['ACoS'] = $ACos;
                    }
                    if(!empty($keyword['clicks'])) {
                        $SPC = ROUND(($keyword['sales14d'] / $keyword['clicks']), 2);
                        $keyword['SPC'] = $SPC;
                    }
                    if(!empty($keyword['clicks'])) {
                        $CPC = ROUND(($keyword['cost'] / $keyword['clicks']), 2);
                        $keyword['CPC'] = $CPC;
                    }
                    if(!empty($keyword['impressions'])) {
                        $CPM = ROUND(($keyword['cost'] / $keyword['impressions'])*1000, 2);
                        $keyword['CPM'] = $CPM;
                    }
                    if(!empty($keyword['impressions'])) {
                        $SPM = ROUND(($keyword['sales14d'] / $keyword['impressions'])*1000, 2);
                        $keyword['SPM'] = $SPM;
                    }
                    if(!empty($keyword['impressions'])) {
                        $CTR = ROUND(($keyword['clicks'] / $keyword['impressions'])*100, 2);
                        $keyword['CTR'] = $CTR;
                    }
                    $keywordList[] = $keyword;
                }
            }
            $data['records'] = $keywordList;
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $allKeywordSumData = $searchModel->getAllKeywordSumData(['AllTargetingListSearch' => $params]);
            $data['keyword_sum_data'] = $allKeywordSumData;
            $result =  $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Get keyword search-term list
     * @return array
     */
    public function actionGetSearchTerm()
    {
        try {
            AllSearchTermList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = Yii::$app->request->queryParams;
            $searchModel = new AllSearchTermListSearch();
            $dataProvider = $searchModel->search(['AllSearchTermListSearch' => $params]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $keywordData = $dataProvider->getModels();
            $keywordList = [];
            if(!empty($keywordData)) {
                foreach ($keywordData as $item) {
                    $keyword = $item->getattributes(['id', 'search_term', 'keyword', 'keyword_type', 'portfolio_id',
                        'keyword_id', 'ad_keyword_status',
                        'campaign_name', 'ad_group_name', 'impressions', 'clicks', 'cost', 'sales14d', 'portfolio_name', 'campaign_type',
                        'ad_group_name', 'targeting_type', 'campaign_id', 'ad_group_id','campaign_status']);
                    $keyword['RoAS'] = $keyword['RoAS_per'] = $keyword['ACoS'] = $keyword['SPC'] = $keyword['CPC'] =
                    $keyword['CPM'] = $keyword['SPM'] = $keyword['CTR'] = 0;
                    if(!empty($keyword['cost'])) {
                        $RoAS = ROUND(($keyword['sales14d'] / $keyword['cost']), 2);
                        $keyword['RoAS'] = $RoAS;
                    }
                    if(!empty($keyword['cost'])) {
                        $RoASPer = ROUND(($keyword['sales14d'] / $keyword['cost']) * 100, 2);
                        $keyword['RoAS_per'] = $RoASPer;
                    }
                    if(!empty($keyword['sales14d'])) {
                        $ACos = ROUND(($keyword['cost'] / $keyword['sales14d'])*100, 2);
                        $keyword['ACoS'] = $ACos;
                    }
                    if(!empty($keyword['clicks'])) {
                        $SPC = ROUND(($keyword['sales14d'] / $keyword['clicks']), 2);
                        $keyword['SPC'] = $SPC;
                    }
                    if(!empty($keyword['clicks'])) {
                        $CPC = ROUND(($keyword['cost'] / $keyword['clicks']), 2);
                        $keyword['CPC'] = $CPC;
                    }
                    if(!empty($keyword['impressions'])) {
                        $CPM = ROUND(($keyword['cost'] / $keyword['impressions'])*1000, 2);
                        $keyword['CPM'] = $CPM;
                    }
                    if(!empty($keyword['impressions'])) {
                        $SPM = ROUND(($keyword['sales14d'] / $keyword['impressions'])*1000, 2);
                        $keyword['SPM'] = $SPM;
                    }
                    if(!empty($keyword['impressions'])) {
                        $CTR = ROUND(($keyword['clicks'] / $keyword['impressions'])*100, 2);
                        $keyword['CTR'] = $CTR;
                    }
                    $keywordList[] = $keyword;
                }
            }
            $data['records'] = $keywordList;
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $allSearchTermSumData = $searchModel->getAllSearchTermSumData(['AllSearchTermListSearch' => $params]);
            $data['search_term_sum_data'] = $allSearchTermSumData;
            $result =  $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    public function actionProductSearchTerm()
    {
        try {
            AllSearchTermList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = Yii::$app->request->queryParams;
            $searchModel = new AllSearchTermListSearch();
            $dataProvider = $searchModel->productSearchTerm(['AllSearchTermListSearch' => $params]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $keywordData = $dataProvider->getModels();
            $keywordList = [];
            if(!empty($keywordData)) {
                foreach ($keywordData as $item) {
                    $keyword = $item->getattributes(['id', 'search_term', 'keyword', 'keyword_type', 'portfolio_id',
                        'keyword_id', 'ad_keyword_status',
                        'campaign_name', 'ad_group_name', 'impressions', 'clicks', 'cost', 'sales14d', 'portfolio_name', 'campaign_type',
                        'ad_group_name','campaign_status']);
                    $keyword['RoAS'] = $keyword['RoAS_per'] = $keyword['ACoS'] = $keyword['SPC'] = $keyword['CPC'] =
                    $keyword['CPM'] = $keyword['SPM'] = $keyword['CTR'] = 0;
                    if(!empty($keyword['cost'])) {
                        $RoAS = ROUND(($keyword['sales14d'] / $keyword['cost']), 2);
                        $keyword['RoAS'] = $RoAS;
                    }
                    if(!empty($keyword['cost'])) {
                        $RoASPer = ROUND(($keyword['sales14d'] / $keyword['cost']) * 100, 2);
                        $keyword['RoAS_per'] = $RoASPer;
                    }
                    if(!empty($keyword['sales14d'])) {
                        $ACos = ROUND(($keyword['cost'] / $keyword['sales14d'])*100, 2);
                        $keyword['ACoS'] = $ACos;
                    }
                    if(!empty($keyword['clicks'])) {
                        $SPC = ROUND(($keyword['sales14d'] / $keyword['clicks']), 2);
                        $keyword['SPC'] = $SPC;
                    }
                    if(!empty($keyword['clicks'])) {
                        $CPC = ROUND(($keyword['cost'] / $keyword['clicks']), 2);
                        $keyword['CPC'] = $CPC;
                    }
                    if(!empty($keyword['impressions'])) {
                        $CPM = ROUND(($keyword['cost'] / $keyword['impressions'])*1000, 2);
                        $keyword['CPM'] = $CPM;
                    }
                    if(!empty($keyword['impressions'])) {
                        $SPM = ROUND(($keyword['sales14d'] / $keyword['impressions'])*1000, 2);
                        $keyword['SPM'] = $SPM;
                    }
                    if(!empty($keyword['impressions'])) {
                        $CTR = ROUND(($keyword['clicks'] / $keyword['impressions'])*100, 2);
                        $keyword['CTR'] = $CTR;
                    }
                    $keywordList[] = $keyword;
                }
            }
            $data['records'] = $keywordList;
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $allSearchTermSumData = $searchModel->getAllProductSearchTermSumData(['AllSearchTermListSearch' => $params]);
            $data['search_term_sum_data'] = $allSearchTermSumData;
            $result =  $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    public function actionUpdateKeywordBid()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if(!empty($post)) {
                $marketplaceId = isset($post['marketplace_id']) ? $post['marketplace_id'] : null;
                $campaignType = isset($post['campaign_type']) ? $post['campaign_type'] : null;
                $keywordId = isset($post['keyword_id']) ? $post['keyword_id'] : null;
                $spKeywordId = isset($post['sp_keyword_id']) ? $post['sp_keyword_id'] : null;
                $sbKeywordId = isset($post['sb_keyword_id']) ? $post['sb_keyword_id'] : null;
                $keywordState = isset($post['keyword_state']) ? $post['keyword_state'] : null;
                $keywordBid = isset($post['keyword_bid']) ? $post['keyword_bid'] : null;
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                $dbConnection->open();
                $userCredential = $dbConnection->createCommand("SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id = '{$marketplaceId}' ", [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE])->queryOne();
                if(!empty($userCredential)) {
                    if(!empty($keywordState) || !empty($keywordBid)) {
                        if(!empty($spKeywordId)) {
                            $keywordIds = explode(',', $spKeywordId);
                            $keywordRequestData["keywordIdFilter"] = ["include" => $keywordIds];
                            $keywordData = $this->amazonAdvertisingObj->getKeywordList($dbConnection, $userCredential, $keywordRequestData);
                            if(!empty($keywordData['response']['keywords'])) {
                                $keywords = isset($keywordData['response']['keywords']) ? $keywordData['response']['keywords'] : [];
                                foreach ($keywords as $keyword) {
                                    $campaignId = isset($keyword['campaignId']) ? $keyword['campaignId'] : null;
                                    $adGroupId = isset($keyword['adGroupId']) ? $keyword['adGroupId'] : null;
                                    $keywordText = isset($keyword['keywordText']) ? $keyword['keywordText'] : null;
                                    $keywordId = isset($keyword['keywordId']) ? $keyword['keywordId'] : null;
                                    $manualKeywordTargetingData['keywordId'] = $keyword['keywordId'];
                                    if(!empty($keywordState)) {
                                        $manualKeywordTargetingData['state'] = $keywordState;
                                    }
                                    if(!empty($keywordBid)) {
                                        $manualKeywordTargetingData['bid'] = (float)$keywordBid;
                                    }
                                    $keywordRequestBody["keywords"][] = $manualKeywordTargetingData;
                                    $updateKeywordResponse = $this->amazonAdvertisingObj->updateKeyword($dbConnection, $userCredential, $keywordRequestBody);
                                    if($updateKeywordResponse['status'] && !empty($updateKeywordResponse['response']['keywords']['success'][0])) {
                                        $updateKeyword = isset($updateKeywordResponse['response']['keywords']['success'][0]) ? $updateKeywordResponse['response']['keywords']['success'][0] : [];
                                        $data['keyword_id'] = isset($updateKeyword['keywordId']) ? $updateKeyword['keywordId'] : null;
                                        $data['keyword'] = isset($updateKeyword['keyword']) ? $updateKeyword['keyword'] : null;
                                    }
                                    $errorMsg = null;
                                    $keywordResponseErrorData = (isset($updateKeywordResponse['response']['keywords']['error'][0]) && !empty($updateKeywordResponse['response']['keywords']['error'][0])) ? $updateKeywordResponse['response']['keywords']['error'][0] : [];
                                    if(!empty($keywordResponseErrorData['errors'])) {
                                        foreach ($keywordResponseErrorData['errors'] as $keywordResponseErrorDataItem) {
                                            $errorType = isset($keywordResponseErrorDataItem['errorType']) ? $keywordResponseErrorDataItem['errorType'] : null;
                                            $errorMsg = isset($keywordResponseErrorDataItem['errorValue'][$errorType]['message']) ? $keywordResponseErrorDataItem['errorValue'][$errorType]['message'] : null;
                                        }
                                    }
                                    $keywordUpdateLog = ['advertising_type' => 'SPONSORED_PRODUCTS', 'campaign_id' => $campaignId,
                                        'ad_group_id' => $adGroupId, 'keyword' => $keywordText, 'keyword_id' => $keywordId,
                                        'keyword_bid' => $keywordBid, 'keyword_status' => $keywordState,
                                        'note' => $errorMsg, 'marketplace_id' => $marketplaceId, 'created_at' => time(),
                                        'updated_at' => time()];
                                    $dbConnection->createCommand()->insert('keyword_update_log', $keywordUpdateLog)->execute();
                                }
                            }
                        }
                        if(!empty($sbKeywordId)) {
                            $keywordRequestData["keywordIdFilter"] = $sbKeywordId;
                            $keywordData = $this->amazonAdvertisingObj->getBrandKeywordList($dbConnection, $userCredential, $keywordRequestData);
                            if(!empty($keywordData['response'])) {
                                $keywords = isset($keywordData['response']) ? $keywordData['response'] : [];
                                foreach ($keywords as $keyword) {
                                    $campaignId = isset($keyword['campaignId']) ? $keyword['campaignId'] : null;
                                    $adGroupId = isset($keyword['adGroupId']) ? $keyword['adGroupId'] : null;
                                    $keywordText = isset($keyword['keywordText']) ? $keyword['keywordText'] : null;
                                    $keywordId = isset($keyword['keywordId']) ? $keyword['keywordId'] : null;
                                    $manualKeywordTargetingData['keywordId'] = $keyword['keywordId'];
                                    $manualKeywordTargetingData['adGroupId'] = $keyword['adGroupId'];
                                    $manualKeywordTargetingData['campaignId'] = $keyword['campaignId'];
                                    if(!empty($keywordState)) {
                                        $manualKeywordTargetingData['state'] = strtolower($keywordState);
                                    }
                                    if(!empty($keywordBid)) {
                                        $manualKeywordTargetingData['bid'] = (float)$keywordBid;
                                    }
                                    $keywordRequestBody[] = $manualKeywordTargetingData;
                                    $updateKeywordResponse = $this->amazonAdvertisingObj->updateBrandKeyword($dbConnection, $userCredential, $keywordRequestBody);
                                    if($updateKeywordResponse['status'] && !empty($updateKeywordResponse['response'][0])) {
                                        $updateKeyword = isset($updateKeywordResponse['response'][0]) ? $updateKeywordResponse['response'][0] : [];
                                        $data['keyword_id'] = isset($updateKeyword['keywordId']) ? $updateKeyword['keywordId'] : null;
                                        $data['keyword'] = null;
                                    }
                                    $errorMsg = null;
                                    $keywordResponseErrorData = (isset($updateKeywordResponse['response']['keywords']['error'][0]) && !empty($updateKeywordResponse['response']['keywords']['error'][0])) ? $updateKeywordResponse['response']['keywords']['error'][0] : [];
                                    if(!empty($keywordResponseErrorData['errors'])) {
                                        foreach ($keywordResponseErrorData['errors'] as $keywordResponseErrorDataItem) {
                                            $errorType = isset($keywordResponseErrorDataItem['errorType']) ? $keywordResponseErrorDataItem['errorType'] : null;
                                            $errorMsg = isset($keywordResponseErrorDataItem['errorValue'][$errorType]['message']) ? $keywordResponseErrorDataItem['errorValue'][$errorType]['message'] : null;
                                        }
                                    }
                                    $keywordUpdateLog = ['advertising_type' => 'SPONSORED_BRANDS', 'campaign_id' => $campaignId,
                                        'ad_group_id' => $adGroupId, 'keyword' => $keywordText, 'keyword_id' => $keywordId,
                                        'keyword_bid' => $keywordBid, 'keyword_status' => $keywordState,
                                        'note' => $errorMsg, 'marketplace_id' => $marketplaceId, 'created_at' => time(),
                                        'updated_at' => time()];
                                    $dbConnection->createCommand()->insert('keyword_update_log', $keywordUpdateLog)->execute();
                                }
                            }
                        }
                        if(empty($spKeywordId) && empty($sbKeywordId)) {
                            $result = ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Keyword data not found.');
                        } else {
                            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Keyword data updated.', null);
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
