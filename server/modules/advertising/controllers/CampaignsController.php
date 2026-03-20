<?php

namespace app\modules\advertising\controllers;

use app\components\CommonHelper;
use app\components\ConsoleRunner;
use app\components\CurrencyHelper;
use app\components\CustomArrayHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\MarketplaceHelper;
use app\components\response\ApiResponse;
use app\components\SpApiHelper;
use app\models\User;
use app\models\UserCredentials;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingHelper;
use app\modules\advertising\models\AdvertisingCampaigns;
use app\modules\advertising\models\AdvertisingCampaignsSearch;
use app\modules\advertising\models\AllCampaignList;
use app\modules\advertising\models\AllCampaignListSearch;
use app\modules\report\models\ProductReportData;
use PhpOffice\PhpSpreadsheet\IOFactory;
use Yii;
use yii\data\ActiveDataProvider;
use yii\data\ArrayDataProvider;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;
use yii\rest\Controller;
use yii\web\UploadedFile;

/**
 * Class CampaignsController
 * @package app\modules\advertising\controllers
 */
class CampaignsController extends Controller
{
    public $logHelperObj, $apiResponseObj, $amazonAdvertisingObj, $dbHelperObj, $consoleRunner, $spApiHelperObj, $arrayHelperObj, $currencyHelperObj;

    public function __construct($id, $module, array $config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->apiResponseObj = (new ApiResponse());
        $this->dbHelperObj = (new DbHelper());
        $this->amazonAdvertisingObj = (new AmazonAdvertisingHelper());
        $this->spApiHelperObj = (new SpApiHelper());
        $this->arrayHelperObj = (new CustomArrayHelper());
        $this->consoleRunner = (new ConsoleRunner(['file' => '@app/yii']));
        $this->currencyHelperObj = (new CurrencyHelper());
        parent::__construct($id, $module, $config);
    }

    /**
     * get created advertising campaigns API
     * @return array
     */
    public function actionGetCreatedCampaigns()
    {
        try {
            AllCampaignList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = Yii::$app->request->queryParams;
            $searchModel = new AllCampaignListSearch();
            $params['ad_type'] = isset($params['ad_type']) ? $params['ad_type'] : "SPONSORED_PRODUCTS";
            $dataProvider = $searchModel->search(['AllCampaignListSearch' => $params]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $data['records'] = $dataProvider->getModels();
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $result =  $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Campaigns Data Found.', $data);
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * create advertising campaign API
     * @return array
     */
    public function actionCreateCampaign()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
            if ($marketplaceId) {
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                $dbConnection->open();
                $postCampaignData = (isset($post['campaign_data']) && !empty($post['campaign_data'])) ? $post['campaign_data'] : [];
                $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplaceId);
                if ($postCampaignData) {
                    $model = new AdvertisingCampaigns();
                    $model->setDb($loggedUser['db_name']);
                    $model->bidding_strategy_type = (isset($postCampaignData['bidding_strategy'])) ? $postCampaignData['bidding_strategy'] : null;
                    $model->start_date = (isset($postCampaignData['start_date'])) ? $postCampaignData['start_date'] : null;
                    $model->campaign_name = (isset($postCampaignData['name'])) ? $postCampaignData['name'] : null;
                    $model->targeting_type = (isset($postCampaignData['targeting_type'])) ? $postCampaignData['targeting_type'] : null;
                    $model->portfolio_id = (isset($postCampaignData['portfolio_id'])) ? $postCampaignData['portfolio_id'] : null;
                    $model->load(['AdvertisingCampaigns' => $postCampaignData]);
                    $model->validate();
                    $errorList = $model->getErrors();
                    if ($errorList) {
                        return $this->apiResponseObj->getJson(ApiResponse::VALIDATION_ERROR, false, \Yii::$app->params['VALIDATION_FAILED'], [], $errorList);
                    }
                    $campaignTargetingType = $postCampaignData['targeting_type'];
                    $campaignInsertData = [
                        'advertising_type' => $postCampaignData['campaign_ad_type'],
                        'campaign_name' => $postCampaignData['name'],
                        'start_date' => $postCampaignData['start_date'],
                        'end_date' => isset($postCampaignData['end_date']) ? $postCampaignData['end_date'] : null,
                        'targeting_type' => $postCampaignData['targeting_type'],
                        'budget_type' => isset($postCampaignData['budget_type']) ? $postCampaignData['budget_type'] : 'AMOUNT', // Default Value e.g AMOUNT, PERCENTAGE
                        'budget_amount' => isset($postCampaignData['daily_budget']) ? $postCampaignData['daily_budget'] : 0,
                        'daily_limit' => isset($postCampaignData['daily_limit']) ? $postCampaignData['daily_limit'] : 0,
                        'budget_currency' => $this->currencyHelperObj->getCurrencyCode($marketplaceId), // Default Value
                        'top_of_search_placement' => isset($postCampaignData['top_of_search_placement']) ? $postCampaignData['top_of_search_placement'] : 0,
                        'product_pages_placement' => isset($postCampaignData['product_pages_placement']) ? $postCampaignData['product_pages_placement'] : 0,
                        'rest_of_search_placement' => isset($postCampaignData['rest_of_search_placement']) ? $postCampaignData['rest_of_search_placement'] : 0,
                        'bidding_strategy_type' => isset($postCampaignData['bidding_strategy']) ? $postCampaignData['bidding_strategy'] : null,
                        'campaign_state' => $postCampaignData['state'],
                        'portfolio_id' => isset($postCampaignData['portfolio_id']) ? $postCampaignData['portfolio_id'] : null,
                        'brand_entity_id' => isset($postCampaignData['brand_entity_id']) ? $postCampaignData['brand_entity_id'] : null,
                        'goal' => isset($postCampaignData['goal']) ? $postCampaignData['goal'] : null,
                        'cost_type' => isset($postCampaignData['cost_type']) ? $postCampaignData['cost_type'] : null,
                        'smart_default' => isset($postCampaignData['smart_default']) ? Json::encode($postCampaignData['smart_default']) : null,
                        'bidding' => isset($postCampaignData['bidding']) ? Json::encode($postCampaignData['bidding']) : null,
                        'marketplace_name' => $marketplaceData['name'],
                        'marketplace_id' => $marketplaceId,
                        'created_at' => time(),
                        'updated_at' => time(),
                    ];
                    $dbConnection->createCommand()->insert("advertising_campaigns", $campaignInsertData)->execute();
                    $createdCampaignLastId = $dbConnection->getLastInsertID();
                    if ($createdCampaignLastId) {
                        $adGroupPostData = (isset($post['ad_groups_data']) && !empty($post['ad_groups_data'])) ? $post['ad_groups_data'] : [];
                        if ($adGroupPostData) {
                            foreach ($adGroupPostData as $adGroups) {
                                $adGroupInsertData = [
                                    'advertising_type' => $postCampaignData['campaign_ad_type'],
                                    //'campaign_id' => null,
                                    'ad_group_name' => $adGroups['name'],
                                    //'ad_group_id',
                                    'ad_group_state' => $adGroups['state'],
                                    'default_bid' => $adGroups['default_bid'],
                                    'targeting_type' => $postCampaignData['targeting_type'],
                                    'marketplace_name' => $marketplaceData['name'],
                                    'marketplace_id' => $marketplaceId,
                                    'campaigns_table_id' => $createdCampaignLastId,
                                    'created_at' => time(),
                                    'updated_at' => time(),
                                ];
                                if (empty($adGroupInsertData['default_bid'])) {
                                    $adGroupInsertData['default_bid'] = 1;
                                }
                                $dbConnection->createCommand()->insert("advertising_campaign_ad_groups", $adGroupInsertData)->execute();
                                $createdAdGroupLastId = $dbConnection->getLastInsertID();
                                if ($createdAdGroupLastId) {
                                    $productAdsPostData = (isset($adGroups['product_ads']) && !empty($adGroups['product_ads'])) ? $adGroups['product_ads'] : [];
                                    foreach ($productAdsPostData as $productAds) {
                                        $productAdsInsertData = [
                                            'advertising_type' => $postCampaignData['campaign_ad_type'],
                                            // 'campaign_id',
                                            // 'ad_group_id',
                                            'product_ads_state' => $productAds['state'],
                                            'sku' => $productAds['sku'],
                                            'asin' => $productAds['asin'],
                                            'marketplace_name' => $marketplaceData['name'],
                                            'marketplace_id' => $marketplaceId,
                                            'campaigns_table_id' => $createdCampaignLastId,
                                            'ad_group_table_id' => $createdAdGroupLastId,
                                            'created_at' => time(),
                                            'updated_at' => time(),
                                        ];
                                        $dbConnection->createCommand()->insert("advertising_product_ads", $productAdsInsertData)->execute();
                                        $createdProductAdsLastId = $dbConnection->getLastInsertID();
                                    }
                                    $productTargetingPostData = (isset($adGroups['product_targeting']) && !empty($adGroups['product_targeting'])) ? $adGroups['product_targeting'] : [];
                                    if ($campaignTargetingType == 'AUTO') {
                                        //foreach ($productTargetingPostData as $productTargetingType => $productTargetingValue) {
                                        foreach ($productTargetingPostData as $productTargeting) {
                                            $targetingExpressionType = (isset($productTargeting['match_type'])) ? $productTargeting['match_type'] : null;
                                            $targetingExpressionBid = (isset($productTargeting['bid'])) ? $productTargeting['bid'] : null;
                                            $targetingExpressionStatus = (isset($productTargeting['state'])) ? $productTargeting['state'] : null;
                                            $productTargetingInsertData = [
                                                'advertising_type' => $postCampaignData['campaign_ad_type'],
                                                // 'campaign_id',
                                                // 'ad_group_id',
                                                'product_targeting_state' => $targetingExpressionStatus,
                                                'targeting_expression_type' => $targetingExpressionType,
                                                'bid' => $targetingExpressionBid,
                                                'targeting_type' => $campaignTargetingType,
                                                'marketplace_name' => $marketplaceData['name'],
                                                'marketplace_id' => $marketplaceId,
                                                'campaigns_table_id' => $createdCampaignLastId,
                                                'ad_group_table_id' => $createdAdGroupLastId,
                                                'created_at' => time(),
                                                'updated_at' => time(),
                                            ];
                                            $dbConnection->createCommand()->insert("advertising_product_targeting", $productTargetingInsertData)->execute();
                                            $createdProductTargetingLastId = $dbConnection->getLastInsertID();
                                        }
                                    } else { // MANUAL targeting
                                        foreach ($productTargetingPostData as $productTargetingData) {
                                            $productTargetingInsertData = [
                                                'advertising_type' => $postCampaignData['campaign_ad_type'],
                                                // 'campaign_id',
                                                // 'ad_group_id',
                                                'targeting_expression_type' => $productTargetingData['expression_type'],
                                                'targeting_expression_value' => $productTargetingData['expression_value'],
                                                'targeting_type' => $campaignTargetingType,
                                                'bid' => $productTargetingData['bid'],
                                                'product_targeting_state' => $productTargetingData['state'],
                                                'marketplace_name' => $marketplaceData['name'],
                                                'marketplace_id' => $marketplaceId,
                                                'campaigns_table_id' => $createdCampaignLastId,
                                                'ad_group_table_id' => $createdAdGroupLastId,
                                                'created_at' => time(),
                                                'updated_at' => time(),
                                            ];
                                            $dbConnection->createCommand()->insert("advertising_product_targeting", $productTargetingInsertData)->execute();
                                            $createdProductTargetingLastId = $dbConnection->getLastInsertID();
                                        }
                                    }

                                    $keywordTargetingPostData = (isset($adGroups['keyword_targeting']) && !empty($adGroups['keyword_targeting'])) ? $adGroups['keyword_targeting'] : [];
                                    foreach ($keywordTargetingPostData as $keywordTargetingData) {
                                        $keywordTargetingInsertData = [
                                            'advertising_type' => $postCampaignData['campaign_ad_type'],
                                            // 'campaign_id',
                                            // 'ad_group_id',
                                            'keyword_text' => $keywordTargetingData['keyword'],
                                            'match_type' => $keywordTargetingData['match_type'],
                                            'state' => $keywordTargetingData['state'],
                                            'bid' => $keywordTargetingData['bid'],
                                            'marketplace_name' => $marketplaceData['name'],
                                            'marketplace_id' => $marketplaceId,
                                            'campaigns_table_id' => $createdCampaignLastId,
                                            'ad_group_table_id' => $createdAdGroupLastId,
                                            'created_at' => time(),
                                            'updated_at' => time(),
                                        ];
                                        $dbConnection->createCommand()->insert("advertising_keyword_targeting", $keywordTargetingInsertData)->execute();
                                        $createdKeywordTargetingLastId = $dbConnection->getLastInsertID();
                                    }

                                    $negativeKeywordTargetingPostData = (isset($adGroups['negative_keyword_targeting']) && !empty($adGroups['negative_keyword_targeting'])) ? $adGroups['negative_keyword_targeting'] : [];
                                    foreach ($negativeKeywordTargetingPostData as $negativeKeywordTargetingData) {
                                        $negativeKeywordTargetingInsertData = [
                                            'advertising_type' => $postCampaignData['campaign_ad_type'],
                                            // 'campaign_id',
                                            // 'ad_group_id',
                                            'keyword_text' => $negativeKeywordTargetingData['keyword'],
                                            'match_type' => $negativeKeywordTargetingData['match_type'],
                                            'state' => $negativeKeywordTargetingData['state'],
                                            'marketplace_name' => $marketplaceData['name'],
                                            'marketplace_id' => $marketplaceId,
                                            'campaigns_table_id' => $createdCampaignLastId,
                                            'ad_group_table_id' => $createdAdGroupLastId,
                                            'created_at' => time(),
                                            'updated_at' => time(),
                                        ];
                                        $dbConnection->createCommand()->insert("advertising_negative_keywords", $negativeKeywordTargetingInsertData)->execute();
                                        $createdNegativeKeywordTargetingLastId = $dbConnection->getLastInsertID();
                                    }

                                    $negativeProductTargetingPostData = (isset($adGroups['negative_product_targeting']) && !empty($adGroups['negative_product_targeting'])) ? $adGroups['negative_product_targeting'] : [];
                                    foreach ($negativeProductTargetingPostData as $negativeProductTargetingData) {
                                        $negativeProductTargetingInsertData = [
                                            'advertising_type' => $postCampaignData['campaign_ad_type'],
                                            // 'campaign_id',
                                            // 'ad_group_id',
                                            'expression_value' => $negativeProductTargetingData['expression_value'],
                                            'expression_type' => $negativeProductTargetingData['expression_type'],
                                            'state' => $negativeProductTargetingData['state'],
                                            'marketplace_name' => $marketplaceData['name'],
                                            'marketplace_id' => $marketplaceId,
                                            'campaigns_table_id' => $createdCampaignLastId,
                                            'ad_group_table_id' => $createdAdGroupLastId,
                                            'created_at' => time(),
                                            'updated_at' => time(),
                                        ];
                                        $dbConnection->createCommand()->insert("advertising_negative_product_targeting", $negativeProductTargetingInsertData)->execute();
                                        $createdNegativeProductTargetingLastId = $dbConnection->getLastInsertID();
                                    }
                                }
                            }
                        }
                        $userId = $loggedUser['id'];
                        $this->consoleRunner->run("advertising/campaign/create-campaign {$userId} {$createdCampaignLastId}");
                        return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Campaign created successfully!', $campaignInsertData);
                    } else {
                        return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Campaign is not created.');
                    }
                }
                $dbConnection->close();
                return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Please provide valid Campaign data.');
            } else {
                return $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }
    /**
     * update campaign api
     * @param $id
     * @return array
     */
    public function actionUpdateCampaign($id)
    {
        try {
            AdvertisingCampaigns::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            AllCampaignList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
            if ($marketplaceId) {
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                $dbConnection->open();
                $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplaceId);
                $advertisingType = (isset($post['advertising_type'])) ? $post['advertising_type'] : null;
                $campaignId = (isset($post['campaign_id'])) ? $post['campaign_id'] : null;
                $newBudget = (isset($post['new_budget'])) ? $post['new_budget'] : null;
                $oldBudget = (isset($post['old_budget'])) ? $post['old_budget'] : null;
                if ($advertisingType && $campaignId) {
                    $userCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryOne();
                    if ($userCredential) {
                        $updateCampaignRequest = $placementBidding = [];

                        $checkCampaignStatusData = AllCampaignList::findOne($id);
                        if ($checkCampaignStatusData) {
                            if (($checkCampaignStatusData->state == 'INCOMPLETE') || empty($checkCampaignStatusData->campaign_id)) {
                                return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Oops! You are not allowed to update incomplete campaign. Please create full campaign first.');
                            }
                        } else {
                            return $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, 'Campaign data is not found.');
                        }

                        $updateCampaignRequest['campaignId'] = $campaignId;
                        if ($newBudget && $oldBudget) {
                            $post['budget_amount'] = $newBudget;
                            $updateCampaignRequest['budget'] = [
                                'budgetType' => 'DAILY',
                                'budget' => (float)$newBudget
                            ];
                        }
                        if (isset($post['portfolio_id']) && !empty($post['portfolio_id'])) {
                            $updateCampaignRequest['portfolioId'] = $post['portfolio_id'];
                        }
                        if (isset($post['end_date']) && !empty($post['end_date'])) {
                            $updateCampaignRequest['endDate'] = $post['end_date'];
                        }
                        if (isset($post['name']) && !empty($post['name'])) {
                            $post['campaign_name'] = $post['name'];
                            $updateCampaignRequest['name'] = $post['name'];
                        }
                        if (isset($post['state']) && !empty($post['state'])) {
                            $post['campaign_state'] = $post['state'];
                            $updateCampaignRequest['state'] = $post['state'];
                        }
                        if (isset($post['start_date']) && !empty($post['start_date'])) {
                            $updateCampaignRequest['startDate'] = $post['start_date'];
                        }
                        if (isset($post['bidding_strategy']) && !empty($post['bidding_strategy'])) {
                            $post['bidding_strategy_type'] = $post['bidding_strategy'];
                            $updateCampaignRequest['dynamicBidding']['strategy'] = $post['bidding_strategy'];
                        }
                        if (isset($post['top_of_search_placement']) && !empty($post['top_of_search_placement'])) {
                            $placementBidding[] = [
                                "placement" => "PLACEMENT_TOP",
                                "percentage" => (int)$post['top_of_search_placement']
                            ];
                        }
                        if (isset($post['product_pages_placement']) && !empty($post['product_pages_placement'])) {
                            $placementBidding[] = [
                                "placement" => "PLACEMENT_PRODUCT_PAGE",
                                "percentage" => (int)$post['product_pages_placement']
                            ];
                        }
                        if ($placementBidding) {
                            $updateCampaignRequest['dynamicBidding']['placementBidding'] = $placementBidding;
                        }

                        $updateCampaignData[] = $updateCampaignRequest;
                        $updateCampaignBody = ['campaigns' => $updateCampaignData];
                        if ($advertisingType == SP_ADVERTISING_TYPE) {
                            $response = $this->amazonAdvertisingObj->updateCampaign($dbConnection, $userCredential, $updateCampaignBody);
                            //print_r($response);
                            if (isset($response['status']) && $response['status']) {
                                $biddingStrategyType = isset($response['response']['campaigns']['success'][0]['campaign']['dynamicBidding']['strategy']) ? $response['response']['campaigns']['success'][0]['campaign']['dynamicBidding']['strategy'] : null;
                                $insertData = [
                                    'campaign_id' => $campaignId,
                                    'update_type' => 'UPDATE_CAMPAIGN',
                                    'advertising_type' => SP_ADVERTISING_TYPE,
                                    'old_budget' => $oldBudget,
                                    'new_budget' => $newBudget,
                                    'marketplace' => $marketplaceData['name'],
                                    'marketplace_id' => $marketplaceId,
                                    'remark' => "Update Campaign Request Data: " . Json::encode($updateCampaignRequest),
                                    'created_at' => time(),
                                    'updated_at' => time()
                                ];
                                $dbConnection->createCommand()->insert('campaign_update_log', $insertData)->execute();

                                $model = AllCampaignList::findOne($id);
                                if ($model) {
                                    if (!empty($post['name'])) {
                                        $model->campaign_name = $post['name'];
                                    }
                                    if (!empty($newBudget)) {
                                        $model->budget_amount = $newBudget;
                                    }
                                    if (!empty($post['state'])) {
                                        $model->state = $post['state'];
                                    }
                                    if (!empty($post['end_date'])) {
                                        $model->end_date = $post['end_date'];
                                    }
                                    $model->bidding_strategy_type = $biddingStrategyType;
                                    if (!empty($post['portfolio_id'])) {
                                        $model->portfolio_id = $post['portfolio_id'];
                                    }
                                    if (isset($post['top_of_search_placement'])) {
                                        $model->top_of_search_placement = $post['top_of_search_placement'];
                                    }
                                    if (isset($post['product_pages_placement'])) {
                                        $model->product_pages_placement = $post['product_pages_placement'];
                                    }
                                    $model->updated_at = time();
                                    $model->validate();
                                    $errorList = $model->getErrors();
                                    if ($errorList) {
                                        return $this->apiResponseObj->getJson(ApiResponse::VALIDATION_ERROR, false, \Yii::$app->params['VALIDATION_FAILED'], [], $errorList);
                                    }
                                    if ($model->save(false)) {
                                        $updatedCampaignData = $model->getAttributes();
                                        $dbConnection->close();
                                        return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Campaign updated successfully', $updatedCampaignData);
                                    }
                                }
                                return $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, 'Selected campaign data is not found.');
                            }
                            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Something went wrong while updating campaign.', [], $response);
                        } else {
                            return $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "Invalid advertising type. Please select valid type.");
                        }
                    }
                    return $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                }
                $dbConnection->close();
                return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Please provide valid data. Campaign Id or advertising type should not empty.');
            } else {
                return $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    /**
     * get bid suggestions for campaign creation API
     * @return array
     */
    public function actionGetBidSuggestions()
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
                    $responses = $this->amazonAdvertisingObj->getBidSuggestions($dbConnection, $userCredential, 'NEW', $post);
                    if ($responses['status']) {
                        $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Suggested Bids fetched.', $responses['data']);
                    } else {
                        $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'There is issue to fetch suggested bids.', [], $responses['error']);
                    }
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                }
                $dbConnection->close();
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * get keyword targeting bid suggestions
     * @return array
     */
    public function actionGetKeywordTargetingSuggestions()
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
                    $recommendationType = "KEYWORDS_FOR_ASINS"; // for new ad group creating
                    $responses = $this->amazonAdvertisingObj->getKeywordTargetingSuggestions($dbConnection, $userCredential, $recommendationType, $post);
                    if ($responses['status']) {
                        $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Suggested Keyword Bids fetched.', $responses['data']);
                    } else {
                        $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'There is issue to fetch suggested bids.', [], $responses['error']);
                    }
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                }
                $dbConnection->close();
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * get product targeting suggestion list API
     * @return array
     */
    public function actionGetProductTargetingSuggestions()
    {
        try {
            $productList = $productPriceList = $data['records'] = $data['pagination'] = [];
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
            $page = (isset($post['page'])) ? $post['page'] : 0;
            $perPage = (isset($post['per-page'])) ? $post['per-page'] : 10;
            $limit = (isset($post['limit'])) ? $post['limit'] : 200;
            if ($marketplaceId) {
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                $dbConnection->open();
                $userCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryOne();
                if ($userCredential) {
                    $responses = $this->amazonAdvertisingObj->getProductTargetingSuggestions($dbConnection, $userCredential, $post);
                    if ($responses['status']) {
                        $dataProvider = new ArrayDataProvider([
                            'allModels' => $responses['data'],
                        ]);
                        $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, $perPage];
                        $dataProvider->pagination->setPage($page);
                        $productTargetingData = $dataProvider->getModels();
                        if (!empty($productTargetingData)) {
                            $userSpCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::SP_API_TPYE, ':marketplace_id' => $marketplaceId])->queryOne();
                            if (!empty($userSpCredential)) {
                                $credentialDetails = Json::decode($userSpCredential['credential_details'], true);
                                $config = $this->spApiHelperObj->setSpCredential($credentialDetails);
                                $asinList = ArrayHelper::getColumn($productTargetingData, 'recommendedAsin');
                                $arrayAsins = array_chunk($asinList, 19);
                                foreach ($arrayAsins as $aAsins) {
                                    $spProductData = $this->spApiHelperObj->getProductSearchItems($config, $aAsins, [$marketplaceId]);
                                    if (empty($spProductData['errors']) && !empty($spProductData)) {
                                        foreach ($spProductData as $productItem) {
                                            $row = isset($productItem) ? $productItem : null;
                                            $asin = !empty($row->getAsin()) ? $row->getAsin() : null;
                                            if (!empty($row->getAttributes()) && !empty($row->getAttributes()['item_name'][0]->value)) {
                                                $title = $row->getAttributes()['item_name'][0]->value;
                                            } else {
                                                $title = null;
                                            }
                                            //                                            $itemPrice = 0;
                                            //                                            if(!empty($row->getAttributes()) && !empty($row->getAttributes()['list_price'][0]->value_with_tax)) {
                                            //                                                $itemPrice = $row->getAttributes()['list_price'][0]->value_with_tax;
                                            //                                            }
                                            $image = null;
                                            if (!empty($row->getImages()) && !empty($row->getImages()[0]['images'])) {
                                                $images = $row->getImages()[0]['images'];
                                                foreach ($images as $img) {
                                                    if (empty($image)) {
                                                        $image = ($img['link']) ? $img['link'] : null;
                                                        break;
                                                    }
                                                }
                                            }
                                            $productList[$asin] = [
                                                'product_name' => $title,
                                                'image_url' => $image
                                            ];
                                        }
                                    }
                                    $spApiProductPriceData = $this->spApiHelperObj->getProductPrice($config, $aAsins, 'Asin', $marketplaceId);
                                    if (empty($spApiProductPriceData['errors']) && !empty($spApiProductPriceData)) {
                                        foreach ($spApiProductPriceData as $row) {
                                            $itemPrice = 0;
                                            $priceAsin = ($row->getAsin()) ? $row->getAsin() : null;
                                            if (!empty($row->getProduct()->getOffers()[0]) && !empty($row->getProduct()->getOffers()[0]->getBuyingPrice()->getListingPrice()->getAmount())) {
                                                $itemPrice = $row->getProduct()->getOffers()[0]->getBuyingPrice()->getListingPrice()->getAmount();
                                            }
                                            $productPriceList[$priceAsin] = [
                                                'item_price' => $itemPrice,
                                            ];
                                        }
                                    }
                                }
                            }
                            foreach ($productTargetingData as $resItem) {
                                $productDetail = isset($productList[$resItem['recommendedAsin']]) ? $productList[$resItem['recommendedAsin']] : [];
                                $productPrice = isset($productPriceList[$resItem['recommendedAsin']]) ? $productPriceList[$resItem['recommendedAsin']] : [];
                                $data['records'][] = ArrayHelper::merge($resItem, $productDetail, $productPrice);
                            }
                        }
                        $data['pagination']['totalCount'] = $limit;
                        $data['pagination']['page'] = $page;
                        $data['pagination']['page_size'] = $perPage;
                        $data['pagination']['page_count'] = $page;
                        //$data = $responses['data'];
                        $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Suggested products fetched.', $data);
                    } else {
                        $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'There is issue to fetch suggested products.', [], $responses['error']);
                    }
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                }
                $dbConnection->close();
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Get categories targeting suggestion list API
     * @return array
     */
    public function actionGetCategoriesTargetingSuggestions()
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
                    $responses = $this->amazonAdvertisingObj->getCategoryTargetingSuggestions($dbConnection, $userCredential, $post);
                    if ($responses['status']) {
                        $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Suggested categories fetched.', $responses['data']);
                    } else {
                        $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'There is issue to fetch suggested categories.', [], $responses['error']);
                    }
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                }
                $dbConnection->close();
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * get all portfolio list API
     * @return array
     */
    public function actionAllPortfolios()
    {
        try {
            $params = Yii::$app->request->get();
            $marketplaceId = (isset($params['marketplace_id'])) ? $params['marketplace_id'] : null;
            if ($marketplaceId) {
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                $dbConnection->open();
                $userCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryOne();
                if ($userCredential) {
                    $allPortfolioData = $this->amazonAdvertisingObj->getPortfolioList($dbConnection, $userCredential);
                    $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Advertising Portfolio data found.', $allPortfolioData);
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                }
                $dbConnection->close();
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Update bulk campaign data
     */
    public function actionUpdateBulkCampaign()
    {
        try {
            AllCampaignList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (!empty($post)) {
                $campaignIds = isset($post['ids']) ? $post['ids'] : [];
                $updateCampaign = [
                    'action' => null,
                    'action_value' => null,
                    'action_extra_value' => null
                ];
                if (!empty($campaignIds)) {
                    if (isset($post['campaign_status'])) {
                        $updateCampaign = [
                            'action' => "update_status",
                            'action_value' => $post['campaign_status'],
                            'action_extra_value' => null
                        ];
                    }
                    if (isset($post['end_date'])) {
                        $updateCampaign = [
                            'action' => "adjust_end_date",
                            'action_value' => $post['end_date'],
                            'action_extra_value' => null
                        ];
                    }
                    if (isset($post['budget_value']) && isset($post['budget_type'])) {
                        $updateCampaign = [
                            'action' => "adjust_budget",
                            'action_value' => $post['budget_value'],
                            'action_extra_value' => $post['budget_type']
                        ];
                    }
                    if (isset($post['move_to_portfolio'])) {
                        $updateCampaign = [
                            'action' => "move_to_portfolio",
                            'action_value' => $post['move_to_portfolio'],
                            'action_extra_value' => null
                        ];
                    }
                    if (isset($post['remove_from_portfolio'])) {
                        $updateCampaign = [
                            'action' => "remove_from_portfolio",
                            'action_value' => $post['remove_from_portfolio'],
                            'action_extra_value' => null
                        ];
                    }
                    if (!empty($updateCampaign)) {
                        AllCampaignList::updateAll($updateCampaign, ['IN', 'campaign_id', $campaignIds]);
                    }
                    $userId = $loggedUser['id'];
                    $this->consoleRunner->run("advertising/campaign/update-campaign {$userId}");
                    $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Campaign updated.');
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Campaign not updated.');
                }
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide valid data.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Delete campaign
     * @param $id
     */
    public function actionDeleteCampaign($id)
    {
        try {
            AllCampaignList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
            $dbConnection->open();
            $campaignData = AllCampaignList::findOne($id);
            if (!empty($campaignData)) {
                $marketplaceId = $campaignData->marketplace_id;
                $campaignId = $campaignData->campaign_id;
                $userCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryOne();
                $deleteCampaignRequest['campaignId'] = $campaignId;
                $deleteCampaignData[] = $deleteCampaignRequest;
                $deleteCampaignBody = ['campaigns' => $deleteCampaignData];
                print_r($deleteCampaignBody);
                die;
                $response = $this->amazonAdvertisingObj->deleteCampaign($dbConnection, $userCredential, $deleteCampaignBody);
                if (isset($response['status']) && $response['status']) {
                    $campaignData->delete();
                    $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Campaign deleted successfully', null);
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, 'Something went wrong while deleting campaign.', [], $response);
                }
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, 'Campaign is not found.');
            }
            $dbConnection->close();
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Create Stores Assets API
     * @return array
     */
    public function actionCreateStoresAssets()
    {
        try {
            $post = Yii::$app->request->post();
            $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
            if ($marketplaceId) {
                $postData['assetInfo'] = [
                    'brandEntityId' => $post['brand_entity_id'],
                    'mediaType' => isset($post['media_type']) ? $post['media_type'] : null,
                ];
                $postData['asset'] = $_FILES['asset'];
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                $dbConnection->open();
                $userCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryOne();
                if ($userCredential) {
                    $responses = $this->amazonAdvertisingObj->createStoresAssets($dbConnection, $userCredential, $postData);
                    if ($responses['status']) {
                        $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Upload image.', $responses['data']);
                    } else {
                        $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'There is issue to upload image.', [], $responses['error']);
                    }
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                }
                $dbConnection->close();
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Get AdGroup list API
     * @return array
     */
    public function actionGetAdGroupList()
    {
        try {
            AllCampaignList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
            if ($marketplaceId) {
                $spCampaignIds = $sbCampaignIds = $sdCampaignIds = [];
                $marketplaceId = isset($post['marketplace_id']) ? $post['marketplace_id'] : null;
                $campaignList = isset($post['campaign_list']) ? $post['campaign_list'] : [];
                $listingType = isset($post['listing_type']) ? $post['listing_type'] : null;
                if ($listingType == "all_campaign") {
                    $campaignList = AllCampaignList::find()->select(['ad_type as campaign_type', 'campaign_id'])
                        ->andWhere(['state' => 'ENABLED'])->asArray()->all();
                }
                foreach ($campaignList as $campaignItem) {
                    if ($campaignItem['campaign_type'] == "SPONSORED_PRODUCTS") {
                        $spCampaignIds[] = $campaignItem['campaign_id'];
                    } elseif ($campaignItem['campaign_type'] == "SPONSORED_BRANDS") {
                        $sbCampaignIds[] = $campaignItem['campaign_id'];
                    } elseif ($campaignItem['campaign_type'] == "SPONSORED_DISPLAY") {
                        $sdCampaignIds[] = $campaignItem['campaign_id'];
                    }
                }
                $campaignReqData['marketplace_id'] = $marketplaceId;
                $campaignReqData['campaign_Ids'] = $spCampaignIds;
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                $dbConnection->open();
                $userCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryOne();
                if ($userCredential) {
                    $responses = $this->amazonAdvertisingObj->getAdGroupData($dbConnection, $userCredential, $campaignReqData);
                    if ($responses['status']) {
                        $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'AdGroup list fetched.', $responses['data']);
                    } else {
                        $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'There is issue to fetch ad group.', [], $responses['error']);
                    }
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                }
                $dbConnection->close();
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * get brands list API
     * @return array
     */
    public function actionGetBrandList()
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
                    $brandData = $this->amazonAdvertisingObj->getBrandsList($dbConnection, $userCredential, $post);
                    $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $brandData);
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                }
                $dbConnection->close();
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Check Product by asin
     * @return array
     */
    public function actionCheckProductByAsin()
    {
        try {
            ProductReportData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
            if ($marketplaceId) {
                $data['asin_not_found'] = null;
                $data['product_list'] = null;
                $newAsins = [];
                $asins = isset($post['asins']) ? $post['asins'] : [];
                $mainProductAsins = isset($post['product_asins']) ? $post['product_asins'] : [];
                if (!empty($mainProductAsins)) {
                    foreach ($asins as $itemAsin) {
                        if (in_array($itemAsin, $mainProductAsins)) {
                            $data['asin_not_found'][] = [
                                "asin_not_added" => $itemAsin,
                                "reason" => "Asin already added."
                            ];
                        } else {
                            $newAsins[] = $itemAsin;
                        }
                    }
                } else {
                    $newAsins = $asins;
                }
                $newAsins = array_merge($newAsins, $mainProductAsins);
                $productList = ProductReportData::find()->select(['id', 'item_name', 'seller_sku', 'asin1', 'image_url', 'price'])
                    ->andWhere(['IN', 'asin1', $newAsins])->asArray()->all();
                $productAsins = ArrayHelper::getColumn($productList, 'asin1');
                $diffAsins = array_values(array_diff($newAsins, $productAsins));
                $data['product_list'] = $productList;
                if (!empty($diffAsins)) {
                    foreach ($diffAsins as $diffAsin) {
                        $data['asin_not_found'][] = [
                            "asin_not_added" => $diffAsin,
                            "reason" => "Asin is not valid."
                        ];
                    }
                }
                $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Check Product by file
     * @return array
     */
    public function actionCheckProductByFile()
    {
        try {
            ProductReportData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $post = Yii::$app->request->post();
            $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
            if ($marketplaceId) {
                $data['asin_not_found'] = null;
                $data['product_list'] = null;
                $mainProductAsins = isset($post['product_asins']) ? explode(',', $post['product_asins']) : [];
                $newAsins = [];
                if (!empty($_FILES['product_template_file'])) {
                    $isValid = $this->checkValidFile($_FILES['product_template_file']['tmp_name']);
                    if ($isValid['isValidFile']) {
                        $objPHPExcel = IOFactory::load($_FILES['product_template_file']['tmp_name']);
                        $sheetData = $objPHPExcel->getActiveSheet()->toArray();
                        $fileConvertData = $this->arrayHelperObj->convertAssociateDataArray($sheetData);
                        $asins = ArrayHelper::getColumn($fileConvertData, 'ASINs (list below, one ASIN per row)');
                        if (!empty($mainProductAsins)) {
                            foreach ($asins as $itemAsin) {
                                if (in_array($itemAsin, $mainProductAsins)) {
                                    $data['asin_not_found'][] = [
                                        "asin_not_added" => $itemAsin,
                                        "reason" => "Asin already added."
                                    ];
                                } else {
                                    $newAsins[] = $itemAsin;
                                }
                            }
                        } else {
                            $newAsins = $asins;
                        }
                        $newAsins = array_merge($newAsins, $mainProductAsins);
                        $productList = ProductReportData::find()->select(['id', 'item_name', 'seller_sku', 'asin1', 'image_url', 'price'])
                            ->andWhere(['IN', 'asin1', $newAsins])->asArray()->all();
                        $productAsins = ArrayHelper::getColumn($productList, 'asin1');
                        $diffAsins = array_values(array_diff($newAsins, $productAsins));
                        $data['product_list'] = $productList;
                        if (!empty($diffAsins)) {
                            foreach ($diffAsins as $diffAsin) {
                                $data['asin_not_found'][] = [
                                    "asin_not_added" => $diffAsin,
                                    "reason" => "Asin is not valid."
                                ];
                            }
                        }
                        $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
                    } else {
                        $msg = isset($isValid['errorMessage']) ? $isValid['errorMessage'] : "Product File not valid for column does not match";
                        $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, $msg, null);
                    }
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please upload file.');
                }
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    protected function checkValidFile($file)
    {
        $isValidFile = 0;
        $errorMessage = "Product File not valid for column does not match";
        $IOFactory = IOFactory::load($file);
        //$sheetData = $IOFactory->getActiveSheet()->toArray(null, true, true, true);
        $sheetData = $IOFactory->getActiveSheet();
        $highestRow = $sheetData->getHighestDataRow();
        $highestColumn = $sheetData->getHighestDataColumn();
        $rowDataList = [];
        for ($row = 1; $row <= $highestRow; $row++) {
            $rowData = $sheetData->rangeToArray('A' . $row . ':' . $highestColumn . $row, NULL, TRUE, FALSE);
            if ($this->isEmptyRow(reset($rowData))) {
                continue;
            } // skip empty row
            if (!empty($rowData[0])) {
                $rowDataList[] = $rowData[0];
            }
        }
        $fileHeaders = isset($rowDataList[0]) ? array_values($rowDataList[0]) : [];
        if ((in_array('ASINs (list below, one ASIN per row)', $fileHeaders))) {
            $arrayHelper = new CustomArrayHelper();
            $fileConvertData = $arrayHelper->convertAssociateDataArray($rowDataList);
            $asin = array_values(array_column($fileConvertData, 'ASINs (list below, one ASIN per row)'));
            if (empty($asin)) {
                $isValidFile = 0;
                $errorMessage = "Product File are empty.";
            } else {
                $isValidFile = 1;
                $errorMessage = "";
            }
        }
        return ['isValidFile' => $isValidFile, 'errorMessage' => $errorMessage];
    }

    function isEmptyRow($row)
    {
        foreach ($row as $cell) {
            if (null != trim($cell) || '' != trim($cell)) {
                return false;
            }
        }
        return true;
    }

    /**
     * get negative targeting brands suggestion list API
     * @return array
     */
    public function actionGetNegativeTargetingBrandSuggestions()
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
                    $responses = $this->amazonAdvertisingObj->getNegativeTargetingBrandSuggestions($dbConnection, $userCredential, $post);
                    if ($responses['status']) {
                        $data = $responses['data'];
                        $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Negative target brand fetched.', $data);
                    } else {
                        $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'There is issue to fetch negative target brand.', [], $responses['error']);
                    }
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                }
                $dbConnection->close();
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * get negative targeting brands search list API
     * @return array
     */
    public function actionGetNegativeTargetingBrandSearch()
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
                    $responses = $this->amazonAdvertisingObj->getNegativeTargetingBrandSearch($dbConnection, $userCredential, $post);
                    if ($responses['status']) {
                        $data = $responses['data'];
                        $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Negative target brand fetched.', $data);
                    } else {
                        $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'There is issue to fetch negative target brand.', [], $responses['error']);
                    }
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                }
                $dbConnection->close();
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    public function actionGetAllCampaigns()
    {
        try {
            AllCampaignList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = Yii::$app->request->queryParams;
            $campaignType = (!empty($params['campaign_type'])) ? explode(',', $params['campaign_type']) : null;
            $state = isset($params['state']) ? $params['state'] : 'ENABLED';
            $targetingType = isset($params['targeting_type']) ? $params['targeting_type'] : null;
            $marketplaceId = isset($params['marketplace_id']) ? $params['marketplace_id'] : null;
            $data = AllCampaignList::find()->select(['id', 'ad_type as campaign_type', 'state', 'campaign_id', 'campaign_name'])
                ->andFilterWhere(['IN', 'ad_type', $campaignType])->andFilterWhere(['marketplace_id' => $marketplaceId])
                ->andFilterWhere(['state' => $state])->andFilterWhere(['targeting_settings' => $targetingType])
                ->asArray()->all();
            $result =  $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Check Product details by asin
     * @return array
     */
    public function actionCheckProductTargetingByAsin()
    {
        try {
            $productList = $productPriceList = $data['records'] = [];
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
            if ($marketplaceId) {
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                $dbConnection->open();
                $userCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryOne();
                if ($userCredential) {
                    $data['asin_not_found'] = null;
                    $asins = isset($post['asins']) ? $post['asins'] : [];
                    $newAsins = $asins;
                    if (!empty($newAsins)) {
                        $userSpCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::SP_API_TPYE, ':marketplace_id' => $marketplaceId])->queryOne();
                        if (!empty($userSpCredential)) {
                            $credentialDetails = Json::decode($userSpCredential['credential_details'], true);
                            $config = $this->spApiHelperObj->setSpCredential($credentialDetails);
                            $asinList = $newAsins;
                            $arrayAsins = array_chunk($asinList, 19);
                            foreach ($arrayAsins as $aAsins) {
                                $spProductData = $this->spApiHelperObj->getProductSearchItems($config, $aAsins, [$marketplaceId]);
                                if (empty($spProductData['errors']) && !empty($spProductData)) {
                                    foreach ($spProductData as $productItem) {
                                        $row = isset($productItem) ? $productItem : null;
                                        $asin = !empty($row->getAsin()) ? $row->getAsin() : null;
                                        if (!empty($row->getAttributes()) && !empty($row->getAttributes()['item_name'][0]->value)) {
                                            $title = $row->getAttributes()['item_name'][0]->value;
                                        } else {
                                            $title = null;
                                        }
                                        //                                            $itemPrice = 0;
                                        //                                            if(!empty($row->getAttributes()) && !empty($row->getAttributes()['list_price'][0]->value_with_tax)) {
                                        //                                                $itemPrice = $row->getAttributes()['list_price'][0]->value_with_tax;
                                        //                                            }
                                        $image = null;
                                        if (!empty($row->getImages()) && !empty($row->getImages()[0]['images'])) {
                                            $images = $row->getImages()[0]['images'];
                                            foreach ($images as $img) {
                                                if (empty($image)) {
                                                    $image = ($img['link']) ? $img['link'] : null;
                                                    break;
                                                }
                                            }
                                        }
                                        $productList[$asin] = [
                                            'asin' => $asin,
                                            'product_name' => $title,
                                            'image_url' => $image
                                        ];
                                    }
                                }
                                $spApiProductPriceData = $this->spApiHelperObj->getProductPrice($config, $aAsins, 'Asin', $marketplaceId);
                                if (empty($spApiProductPriceData['errors']) && !empty($spApiProductPriceData)) {
                                    foreach ($spApiProductPriceData as $row) {
                                        $itemPrice = 0;
                                        $priceAsin = ($row->getAsin()) ? $row->getAsin() : null;
                                        if (!empty($row->getProduct()->getOffers()[0]) && !empty($row->getProduct()->getOffers()[0]->getBuyingPrice()->getListingPrice()->getAmount())) {
                                            $itemPrice = $row->getProduct()->getOffers()[0]->getBuyingPrice()->getListingPrice()->getAmount();
                                        }
                                        $productPriceList[$priceAsin] = [
                                            'item_price' => $itemPrice,
                                        ];
                                    }
                                }
                            }
                        }
                        foreach ($newAsins as $resItem) {
                            $productDetail = isset($productList[$resItem]) ? $productList[$resItem] : [];
                            $productPrice = isset($productPriceList[$resItem]) ? $productPriceList[$resItem] : [];
                            if (!empty($productDetail)) {
                                $data['records'][] = ArrayHelper::merge($productDetail, $productPrice);
                            } else {
                                $data['asin_not_found'][] = $resItem;
                            }
                        }
                    }
                    $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                }
                $dbConnection->close();
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * get targeting categories list API
     * @return array
     */
    public function actionGetTargetingCategoriesList()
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
                    $responses = $this->amazonAdvertisingObj->getTargetingCategoriesList($dbConnection, $userCredential, $post);
                    if ($responses['status']) {
                        $data = $responses['data'];
                        $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Targeting categories fetched.', $data);
                    } else {
                        $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'There is issue to fetch targeting categories.', [], $responses['error']);
                    }
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                }
                $dbConnection->close();
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    public function actionUpdateCampaignFilter()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (!empty($post['campaign_filter'])) {
                $userId = \Yii::$app->params['loggedUserData']['user']['id'];
                $model = User::find()->andWhere(['id' => $userId])->one();
                $model->campaign_filter = Json::encode($post['campaign_filter']);
                $model->updated_at = time();
                $model->save(false);
                $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Campaign filter updated.', $post['campaign_filter']);
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty.');
            }
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on update campaign filter', null, null, $e);
        }
        return $result;
    }
}
