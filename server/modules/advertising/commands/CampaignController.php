<?php

namespace app\modules\advertising\commands;


use app\components\ClimateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\MarketplaceHelper;
use app\models\User;
use app\models\UserCredentials;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingHelper;
use app\modules\advertising\components\CampaignHelper;
use yii\console\Controller;
use yii\db\Connection;
use yii\helpers\Json;

/**
 * Class CampaignController
 * @package app\modules\advertising\commands
 */
class CampaignController extends Controller
{
    public $climateObj,
        $logHelperObj,
        $amazonAdvertisingObj,
        $dbHelperObj;
    CONST DELAY_PROCESS = 120;

    public function __construct($id, $module, $config = [])
    {
        $this->climateObj = new ClimateHelper();
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        $this->amazonAdvertisingObj = (new AmazonAdvertisingHelper());

        parent::__construct($id, $module, $config);
    }

    /**
     * create campaign
     * @param null $id
     * @param null $campaignRowId
     * @param string $marketplaceId
     */
    public function actionCreateCampaign($id = null, $campaignRowId = null, $marketplaceId = null)
    {
        try {
            $userData = User::find()->andFilterWhere(['id' => $id])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
                ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
                ->andWhere(['deleted_at' => null])
                ->all();

            foreach ($userData as $user) {
                try {
                    if ($user->db_name) {
                        $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                        $dbConnection->open();

                        if ($campaignRowId) {
                            $campaignsData = $dbConnection->createCommand("SELECT * FROM `advertising_campaigns` WHERE id=:campaign_id AND is_fully_created=:is_fully_created", [':campaign_id' => $campaignRowId, ':is_fully_created' => 0])->queryAll();
                        } else {
                            $campaignsData = $dbConnection->createCommand("SELECT * FROM `advertising_campaigns` WHERE is_fully_created=:is_fully_created", [':is_fully_created' => 0])->queryAll();
                        }
                        if ($campaignsData) {
                            foreach ($campaignsData as $campaign) {
                                $campaignRowId = $campaign['id'];
                                $marketplaceId = $campaign['marketplace_id'];
                                $targetingType = $campaign['targeting_type'];
                                $advertisingType = $campaign['advertising_type'];
                                $userCredential = $dbConnection->createCommand('SELECT * FROM `user_credentials` WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryAll();
                                foreach ($userCredential as $credentials) {
                                    $placementBidding = [];
                                    $campaignRequestData = [
                                        "name" => $campaign['campaign_name'],
                                        "targetingType" => $targetingType, // $campaign['targeting_type'],
                                        "portfolioId" => $campaign['portfolio_id'],
                                        "startDate" => $campaign['start_date'],
                                        "endDate" => $campaign['end_date'],
                                        "state" => $campaign['campaign_state'],
                                        "budget" => [
                                            "budgetType" => "DAILY", // Always "DAILY"
                                            "budget" => (int)$campaign['budget_amount'],
                                        ]
                                    ];
                                    if ($campaign['top_of_search_placement']) {
                                        $placementBidding[] = [
                                            "placement" => "PLACEMENT_TOP",
                                            "percentage" => (int)$campaign['top_of_search_placement']
                                        ];
                                    }
                                    if ($campaign['product_pages_placement']) {
                                        $placementBidding[] = [
                                            "placement" => "PLACEMENT_PRODUCT_PAGE",
                                            "percentage" => (int)$campaign['product_pages_placement']
                                        ];
                                    }
                                    if ($placementBidding)
                                        $campaignRequestData['dynamicBidding']['placementBidding'] = $placementBidding;

                                    $campaignRequestData['dynamicBidding']['strategy'] = $campaign['bidding_strategy_type'];
                                    $campaignsRequestBody = ["campaigns" => [$campaignRequestData]];
                                    $campaignResponse = $this->amazonAdvertisingObj->createCampaign($dbConnection, $credentials, $campaignsRequestBody); // create campaign
                                    print_r($campaignResponse);
                                    if(isset($campaignResponse['response']['campaigns']['error'][0]['errors'][0]) && !empty($campaignResponse['response']['campaigns']['error'][0]['errors'][0])) {
                                        $campaignErrorData = $campaignResponse['response']['campaigns']['error'][0]['errors'][0];
                                        $errorType = isset($campaignErrorData['errorType']) ? $campaignErrorData['errorType'] : null;
                                        $errorValue = isset($campaignErrorData['errorValue'][$errorType]['message']) ? $campaignErrorData['errorValue'][$errorType]['message'] : null;
                                        $dbConnection->createCommand()
                                            ->update("advertising_campaigns", ['note' => $errorValue], ['id' => $campaignRowId])->execute();
                                    }
                                    if ($campaignResponse['status']) {
                                        $campaignId = (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['campaignId'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['campaignId'] : null;
                                        if ($campaignId) {
                                            $adType = null;
                                            if($advertisingType == "SP") {
                                                $adType = "SPONSORED_PRODUCTS";
                                            }
                                            $insertCampaignData = [
                                                'ad_type' => $adType,
                                                'campaign_id' => $campaignId,
                                                'portfolio_id' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['portfolioId'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['portfolioId'] : null,
                                                'campaign_name' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['name'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['name'] : null,
                                                'start_date' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['startDate'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['startDate'] : null,
                                                'end_date' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['endDate'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['endDate'] : null,
                                                'state' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['state'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['state'] : null,
                                                'bid_strategy' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['dynamicBidding']['strategy'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['dynamicBidding']['strategy'] : null,
                                                'budget_type' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['budget']['budgetType'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['budget']['budgetType'] : null,
                                                'budget_amount' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['budget']['budget'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['budget']['budget'] : null,
                                                'targeting_settings' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['targetingType'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['targetingType'] : null,
                                                'top_of_search_placement' => isset($campaign['top_of_search_placement']) ? $campaign['top_of_search_placement'] : 0,
                                                'product_pages_placement' => isset($campaign['product_pages_placement']) ? $campaign['product_pages_placement'] : 0,
                                                'bidding_strategy_type' => isset($campaign['bidding_strategy_type']) ? $campaign['bidding_strategy_type'] : null,
                                                'creation_date_time' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['extendedData']['creationDateTime'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['extendedData']['creationDateTime'] : null,
                                                'last_updated_date_time' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['extendedData']['lastUpdateDateTime'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['extendedData']['lastUpdateDateTime'] : null,
                                                'marketplace_id' => $marketplaceId,
                                                'created_at' => time(),
                                                'updated_at' => time(),
                                            ];
                                            $dbConnection->createCommand()->insert("all_campaign_list", $insertCampaignData)->execute();
                                            $message = "Campaign created successfully!. Campaign ID: {$campaignId}";
                                            $this->climateObj->climate()->green($message);
                                            $campaignUpdateData = [
                                                'campaign_id' => $campaignId,
                                                'updated_at' => time()
                                            ];
                                            $campaignUpdateCondition = [
                                                'id' => $campaign['id']
                                            ];
                                            $dbConnection->createCommand()
                                                ->update("advertising_campaigns", $campaignUpdateData, $campaignUpdateCondition)
                                                ->execute();

                                            $campaignAdGroupList = $dbConnection->createCommand("SELECT * FROM `advertising_campaign_ad_groups` WHERE campaigns_table_id=:campaigns_table_id", [':campaigns_table_id' => $campaign['id']])
                                                ->queryAll();
                                            foreach ($campaignAdGroupList as $adGroup) {
                                                $adGroupData = [];
                                                $adGroupRowId = $adGroup['id'];
                                                $adGroupData[] = [
                                                    "campaignId" => $campaignId,
                                                    "name" => $adGroup['ad_group_name'],
                                                    "defaultBid" => (float)$adGroup['default_bid'],
                                                    "state" => $adGroup['ad_group_state'],
                                                ];
                                                if ($adGroupData) {
                                                    $adGroupRequestBody = ["adGroups" => $adGroupData];
                                                    $adGroupResponse = $this->amazonAdvertisingObj->createAdGroup($dbConnection, $credentials, $adGroupRequestBody); // create AdGroup
                                                    //print_r($adGroupResponse);
                                                    if ($adGroupResponse['status']) {
                                                        $adGroupId = (isset($adGroupResponse['response']['adGroups']['success'][0]['adGroupId'])) ? $adGroupResponse['response']['adGroups']['success'][0]['adGroupId'] : null;
                                                        if ($adGroupId) {
                                                            $message = "AdGroup created successfully!. AdGroup ID: {$adGroupId}";
                                                            $this->climateObj->climate()->green($message);
                                                            $adGroupUpdateData = [
                                                                'campaign_id' => $campaignId,
                                                                'ad_group_id' => $adGroupId,
                                                                'updated_at' => time()
                                                            ];
                                                            $adGroupUpdateCondition = [
                                                                'id' => $adGroupRowId
                                                            ];
                                                            $dbConnection->createCommand()
                                                                ->update("advertising_campaign_ad_groups", $adGroupUpdateData, $adGroupUpdateCondition)
                                                                ->execute();

                                                            $campaignProductAdList = $dbConnection->createCommand("SELECT * FROM `advertising_product_ads` WHERE campaigns_table_id=:campaigns_table_id AND ad_group_table_id=:ad_group_table_id", [':campaigns_table_id' => $campaignRowId, ':ad_group_table_id' => $adGroupRowId])
                                                                ->queryAll();
                                                            foreach ($campaignProductAdList as $productAd) {
                                                                $productAdData = [];
                                                                $productAdRowId = $productAd['id'];
                                                                $productAdData[] = [
                                                                    "campaignId" => $campaignId,
                                                                    "adGroupId" => $adGroupId,
                                                                    "sku" => $productAd['sku'],
                                                                    "state" => $productAd['product_ads_state'],
                                                                ];
                                                               if ($productAdData) {
                                                                   $productAdRequestBody = ["productAds" => $productAdData];
                                                                   $productAdResponse = $this->amazonAdvertisingObj->createProductAd($dbConnection, $credentials, $productAdRequestBody); // create Product Ad
                                                                   if ($productAdResponse['status']) {
                                                                       $productAdId = (isset($productAdResponse['response']['productAds']['success'][0]['adId'])) ? $productAdResponse['response']['productAds']['success'][0]['adId'] : null;
                                                                       if ($productAdId) {
                                                                           $message = "ProductAd created successfully!. ProductAd ID: {$productAdId}";
                                                                           $this->climateObj->climate()->green($message);
                                                                           $productAdUpdateData = [
                                                                               'campaign_id' => $campaignId,
                                                                               'ad_group_id' => $adGroupId,
                                                                               'product_ad_id' => $productAdId,
                                                                               'updated_at' => time()
                                                                           ];
                                                                           $productAdUpdateCondition = [
                                                                               'id' => $productAdRowId
                                                                           ];
                                                                           $dbConnection->createCommand()
                                                                               ->update("advertising_product_ads", $productAdUpdateData, $productAdUpdateCondition)
                                                                               ->execute();
                                                                       }
                                                                   } else {
                                                                       $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising campaign product Ads. Error: '.Json::encode($productAdResponse), 'Error', ERROR_CODE);
                                                                   }
                                                               }
                                                            }

                                                            if ($targetingType == AUTO_CAMPAIGN_TYPE) {  // "AUTO" Campaign Type
                                                                $targetRequestBody = [
                                                                    "campaignIdFilter" => [
                                                                        "include" => [
                                                                            (string)$campaignId
                                                                        ]
                                                                    ]
                                                                ];
                                                                $targetsData = $this->amazonAdvertisingObj->getTargetsList($dbConnection, $credentials, $targetRequestBody); // create AUTO targeting
                                                                $targetsList = $targetsData['targetingClauses'];
                                                                $autoTargetsData = [];
                                                                foreach ($targetsList as $targets) {
                                                                    $targetsCampaignId = $targets['campaignId'];
                                                                    $targetsAdGroupId = $targets['adGroupId'];
                                                                    $expression = (isset($targets['expression'][0]['type'])) ? $targets['expression'][0]['type'] : null;
                                                                    $state = $targets['state'];
                                                                    $targetId = $targets['targetId'];
                                                                    $autoTargetsData[$targetsAdGroupId][$expression] = [
                                                                        'campaign_id' => $targetsCampaignId,
                                                                        'ad_group_id' => $targetsAdGroupId,
                                                                        'expression_type' => $expression,
                                                                        'state' => $state,
                                                                        'target_id' => $targetId
                                                                    ];
                                                                }

                                                                $productTargetingList = $dbConnection->createCommand("SELECT * FROM `advertising_product_targeting` WHERE campaigns_table_id=:campaigns_table_id AND ad_group_table_id=:ad_group_table_id", [':campaigns_table_id' => $campaignRowId, ':ad_group_table_id' => $adGroupRowId])
                                                                    ->queryAll();
                                                                foreach ($productTargetingList as $productTargeting) {
                                                                    $targetingShortExpressionType = $productTargeting['targeting_expression_type'];
                                                                    $targetingExpressionState = $productTargeting['product_targeting_state'];
                                                                    $targetingRowId = $productTargeting['id'];
                                                                    $targetingAdGroupId = $adGroupId; // $productTargeting['ad_group_id'];
                                                                    $targetingExpression = CampaignHelper::getAutoCampaignExpressionType($targetingShortExpressionType);
                                                                    $targetingData = (isset($autoTargetsData[$targetingAdGroupId][$targetingExpression])) ? $autoTargetsData[$targetingAdGroupId][$targetingExpression] : [];
                                                                    if ($targetingData) {
                                                                        $targetingRequestData = [];
                                                                        $targetId = $targetingData['target_id'];
                                                                        $bid = $productTargeting['bid'];
                                                                        $targetingRequestData[] = [
                                                                            "targetId" => $targetId,
                                                                            "bid" => (float)$bid,
                                                                            "state" => $targetingExpressionState
                                                                        ];
                                                                        $targetingRequestBody = ["targetingClauses" => $targetingRequestData];
                                                                        $targetingResponse = $this->amazonAdvertisingObj->updateTargets($dbConnection, $credentials, $targetingRequestBody);
                                                                        if (isset($targetingResponse['response']['targetingClauses']['success']) && $targetingResponse['response']['targetingClauses']['success']) {
                                                                            $targetingUpdateData = [
                                                                                'campaign_id' => $targetingData['campaign_id'],
                                                                                'ad_group_id' => $targetingData['ad_group_id'],
                                                                                'target_id' => $targetId,
                                                                                'updated_at' => time()
                                                                            ];
                                                                            $targetingUpdateCondition = [
                                                                                'id' => $targetingRowId
                                                                            ];
                                                                            $dbConnection->createCommand()
                                                                                ->update("advertising_product_targeting", $targetingUpdateData, $targetingUpdateCondition)
                                                                                ->execute();
                                                                            $message = "Product Targeting {$targetingShortExpressionType} created successfully!. Target ID: {$targetId}";
                                                                            $this->climateObj->climate()->green($message);
                                                                        } else {
                                                                            $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising campaign product targeting AUTO. Error: '.Json::encode($targetingResponse), 'Error', ERROR_CODE);
                                                                        }
                                                                    }
                                                                    sleep(1);
                                                                }
                                                            } else {  // "MANUAL" Campaign Type
                                                                $productTargetingList = $dbConnection->createCommand("SELECT * FROM `advertising_product_targeting` WHERE campaigns_table_id=:campaigns_table_id AND ad_group_table_id=:ad_group_table_id", [':campaigns_table_id' => $campaignRowId, ':ad_group_table_id' => $adGroupRowId])
                                                                    ->queryAll(); // Product/Category Targeting
                                                                foreach ($productTargetingList as $productTargeting) {
                                                                    $manualExpression = $manualTargetingData = [];
                                                                    $targetingShortExpressionType = $productTargeting['targeting_expression_type'];
                                                                    $targetingRowId = $productTargeting['id'];
                                                                    //$targetingAdGroupId = $productTargeting['ad_group_id'];
                                                                    //$targetingExpression = CampaignHelper::getAutoCampaignExpressionType($targetingShortExpressionType);

                                                                    $manualExpression[] = [
                                                                        'type' => $productTargeting['targeting_expression_type'],
                                                                        'value' => $productTargeting['targeting_expression_value'],
                                                                    ];
                                                                    $manualTargetingData[] = [
                                                                        'expression' => $manualExpression,
                                                                        'campaignId' => $campaignId,
                                                                        'adGroupId' => $adGroupId,
                                                                        'expressionType' => $productTargeting['targeting_type'],
                                                                        'state' => $productTargeting['product_targeting_state'],
                                                                        'bid' => (float)$productTargeting['bid'],
                                                                    ];

                                                                    $targetingRequestBody = ["targetingClauses" => $manualTargetingData];
                                                                    $targetingResponse = $this->amazonAdvertisingObj->createTargets($dbConnection, $credentials, $targetingRequestBody);
                                                                    $targetingResponseSuccessData = (isset($targetingResponse['response']['targetingClauses']['success']) && !empty($targetingResponse['response']['targetingClauses']['success'])) ? $targetingResponse['response']['targetingClauses']['success'] : [];
                                                                    if ($targetingResponseSuccessData) {
                                                                        $targetingResponseData = (isset($targetingResponseSuccessData[0]['targetingClause'])) ? $targetingResponseSuccessData[0]['targetingClause'] : [];
                                                                        if ($targetingResponseData) {
                                                                            $targetId = $targetingResponseData['targetId'];
                                                                            $targetingCreateData = [
                                                                                'campaign_id' => $targetingResponseData['campaignId'],
                                                                                'ad_group_id' => $targetingResponseData['adGroupId'],
                                                                                'target_id' => $targetId,
                                                                                'updated_at' => time()
                                                                            ];
                                                                            $targetingUpdateCondition = [
                                                                                'id' => $targetingRowId
                                                                            ];
                                                                            $dbConnection->createCommand()
                                                                                ->update("advertising_product_targeting", $targetingCreateData, $targetingUpdateCondition)
                                                                                ->execute();
                                                                            $message = "Manual Product Targeting {$targetingShortExpressionType} created successfully!. Target ID: {$targetId}";
                                                                            $this->climateObj->climate()->green($message);
                                                                        }
                                                                    } else {
                                                                        $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising campaign product targeting. Error: '.Json::encode($targetingResponse), 'Error', ERROR_CODE);
                                                                    }
                                                                }
                                                                sleep(2);
                                                                if (!$productTargetingList) {
                                                                    $this->climateObj->climate()->red("Product Targeting data not found!");
                                                                }

                                                                $keywordTargetingList = $dbConnection->createCommand("SELECT * FROM `advertising_keyword_targeting` WHERE campaigns_table_id=:campaigns_table_id AND ad_group_table_id=:ad_group_table_id", [':campaigns_table_id' => $campaignRowId, ':ad_group_table_id' => $adGroupRowId])
                                                                    ->queryAll();  // Keyword Targeting
                                                                foreach ($keywordTargetingList as $keywordTargeting) {
                                                                    $manualKeywordTargetingData = [];
                                                                    $keywordMatchType = $keywordTargeting['match_type'];
                                                                    $keywordTargetingRowId = $keywordTargeting['id'];
                                                                    //$targetingAdGroupId = $productTargeting['ad_group_id'];
                                                                    //$targetingExpression = CampaignHelper::getAutoCampaignExpressionType($targetingShortExpressionType);

                                                                    $manualKeywordTargetingData[] = [
                                                                        'campaignId' => $campaignId,
                                                                        'adGroupId' => $adGroupId,
                                                                        'matchType' => $keywordMatchType,
                                                                        'keywordText' => $keywordTargeting['keyword_text'],
                                                                        'state' => $keywordTargeting['state'],
                                                                        'bid' => (float)$keywordTargeting['bid'],
                                                                    ];

                                                                    $keywordTargetingRequestBody = ["keywords" => $manualKeywordTargetingData];
                                                                    $keywordTargetingResponse = $this->amazonAdvertisingObj->createKeyword($dbConnection, $credentials, $keywordTargetingRequestBody);
                                                                    $keywordTargetingResponseSuccessData = (isset($keywordTargetingResponse['response']['keywords']['success']) && !empty($keywordTargetingResponse['response']['keywords']['success'])) ? $keywordTargetingResponse['response']['keywords']['success'] : [];
                                                                    if ($keywordTargetingResponseSuccessData) {
                                                                        $keywordTargetingResponseData = (isset($keywordTargetingResponseSuccessData[0]['keyword'])) ? $keywordTargetingResponseSuccessData[0]['keyword'] : [];
                                                                        if ($keywordTargetingResponseData) {
                                                                            $keywordId = $keywordTargetingResponseData['keywordId'];
                                                                            $targetingCreateData = [
                                                                                'campaign_id' => $keywordTargetingResponseData['campaignId'],
                                                                                'ad_group_id' => $keywordTargetingResponseData['adGroupId'],
                                                                                'keyword_id' => $keywordId,
                                                                                'updated_at' => time()
                                                                            ];
                                                                            $targetingUpdateCondition = [
                                                                                'id' => $keywordTargetingRowId
                                                                            ];
                                                                            $dbConnection->createCommand()
                                                                                ->update("advertising_keyword_targeting", $targetingCreateData, $targetingUpdateCondition)
                                                                                ->execute();
                                                                            $message = "Manual Keyword Targeting {$keywordMatchType} created successfully!. Keyword Target ID: {$keywordTargetingRowId}";
                                                                            $this->climateObj->climate()->green($message);
                                                                        }
                                                                    } else {
                                                                        $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising campaign keyword targeting. Error: '.Json::encode($keywordTargetingResponse), 'Error', ERROR_CODE);
                                                                    }
                                                                }
                                                                if (!$keywordTargetingList) {
                                                                    $this->climateObj->climate()->red("Keyword Targeting data not found!");
                                                                }
                                                            }

                                                            $negativeKeywordTargetingList = $dbConnection->createCommand("SELECT * FROM `advertising_negative_keywords` WHERE campaigns_table_id=:campaigns_table_id AND ad_group_table_id=:ad_group_table_id", [':campaigns_table_id' => $campaignRowId, ':ad_group_table_id' => $adGroupRowId])
                                                                ->queryAll();  // Negative Keyword Targeting
                                                            foreach ($negativeKeywordTargetingList as $negativeKeywordTargeting) {
                                                                $manualNegativeKeywordTargetingData = [];
                                                                $negativeKeywordMatchType = $negativeKeywordTargeting['match_type'];
                                                                $negativeKeywordTargetingRowId = $negativeKeywordTargeting['id'];

                                                                $manualNegativeKeywordTargetingData[] = [
                                                                    'campaignId' => $campaignId,
                                                                    'adGroupId' => $adGroupId,
                                                                    'matchType' => $negativeKeywordMatchType,
                                                                    'keywordText' => $negativeKeywordTargeting['keyword_text'],
                                                                    'state' => $negativeKeywordTargeting['state'],
                                                                ];

                                                                $negativeKeywordTargetingRequestBody = ["negativeKeywords" => $manualNegativeKeywordTargetingData];
                                                                $negativeKeywordTargetingResponse = $this->amazonAdvertisingObj->createNegativeKeyword($dbConnection, $credentials, $negativeKeywordTargetingRequestBody);
                                                                $negativeKeywordTargetingResponseSuccessData = (isset($negativeKeywordTargetingResponse['response']['negativeKeywords']['success']) && !empty($negativeKeywordTargetingResponse['response']['negativeKeywords']['success'])) ? $negativeKeywordTargetingResponse['response']['negativeKeywords']['success'] : [];
                                                                if ($negativeKeywordTargetingResponseSuccessData) {
                                                                    $negativeKeywordTargetingResponseData = (isset($negativeKeywordTargetingResponseSuccessData[0])) ? $negativeKeywordTargetingResponseSuccessData[0] : [];
                                                                    if ($negativeKeywordTargetingResponseData) {
                                                                        $negativeKeywordId = $negativeKeywordTargetingResponseData['negativeKeywordId'];
                                                                        $negativeKeywordCreateData = [
                                                                            'campaign_id' => $campaignId,
                                                                            'ad_group_id' => $adGroupId,
                                                                            'keyword_id' => $negativeKeywordId,
                                                                            'updated_at' => time()
                                                                        ];
                                                                        $negativeKeywordUpdateCondition = [
                                                                            'id' => $negativeKeywordTargetingRowId
                                                                        ];
                                                                        $dbConnection->createCommand()
                                                                            ->update("advertising_negative_keywords", $negativeKeywordCreateData, $negativeKeywordUpdateCondition)
                                                                            ->execute();
                                                                        $message = "Negative Keyword Targeting {$negativeKeywordMatchType} created successfully!. Negative Keyword Target ID: {$negativeKeywordTargetingRowId}";
                                                                        $this->climateObj->climate()->green($message);
                                                                    }
                                                                } else {
                                                                    $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising campaign keyword targeting. Error: '.Json::encode($negativeKeywordTargetingResponse), 'Error', ERROR_CODE);
                                                                }
                                                            }
                                                            if (!$negativeKeywordTargetingList) {
                                                                $this->climateObj->climate()->red("Negative Keyword Targeting data not found!");
                                                            }

                                                            $negativeProductTargetingList = $dbConnection->createCommand("SELECT * FROM `advertising_negative_product_targeting` WHERE campaigns_table_id=:campaigns_table_id AND ad_group_table_id=:ad_group_table_id", [':campaigns_table_id' => $campaignRowId, ':ad_group_table_id' => $adGroupRowId])
                                                                ->queryAll();  // Negative Product Targeting
                                                            foreach ($negativeProductTargetingList as $negativeProductTargeting) {
                                                                $manualNegativeProductTargetingData = [];
                                                                $negativeProductExpressionType = $negativeProductTargeting['expression_type'];
                                                                $negativeProductTargetingRowId = $negativeProductTargeting['id'];

                                                                $manualNegativeProductTargetingData[0] = [
                                                                    'campaignId' => $campaignId,
                                                                    'adGroupId' => $adGroupId,
                                                                    'state' => $negativeProductTargeting['state'],
                                                                ];
                                                                $manualNegativeProductTargetingData[0]['expression'][] = [
                                                                    'type' => $negativeProductExpressionType,
                                                                    'value' => $negativeProductTargeting['expression_value'],
                                                                ];

                                                                $negativeProductTargetingRequestBody = ["negativeTargetingClauses" => $manualNegativeProductTargetingData];
                                                                $negativeProductTargetingResponse = $this->amazonAdvertisingObj->createNegativeTargets($dbConnection, $credentials, $negativeProductTargetingRequestBody);
                                                                $negativeProductTargetingResponseSuccessData = (isset($negativeProductTargetingResponse['response']['negativeTargetingClauses']['success']) && !empty($negativeProductTargetingResponse['response']['negativeTargetingClauses']['success'])) ? $negativeProductTargetingResponse['response']['negativeTargetingClauses']['success'] : [];
                                                                if ($negativeProductTargetingResponseSuccessData) {
                                                                    $negativeProductTargetingResponseData = (isset($negativeProductTargetingResponseSuccessData[0])) ? $negativeProductTargetingResponseSuccessData[0] : [];
                                                                    if ($negativeProductTargetingResponseData) {
                                                                        $negativeProductId = $negativeProductTargetingResponseData['targetId'];
                                                                        $negativeProductCreateData = [
                                                                            'campaign_id' => $campaignId,
                                                                            'ad_group_id' => $adGroupId,
                                                                            'target_id' => $negativeProductId,
                                                                            'updated_at' => time()
                                                                        ];
                                                                        $negativeProductUpdateCondition = [
                                                                            'id' => $negativeProductTargetingRowId
                                                                        ];
                                                                        $dbConnection->createCommand()
                                                                            ->update("advertising_negative_product_targeting", $negativeProductCreateData, $negativeProductUpdateCondition)
                                                                            ->execute();
                                                                        $message = "Negative Product Targeting {$negativeProductExpressionType} created successfully!. Negative Product Target ID: {$negativeProductTargetingRowId}";
                                                                        $this->climateObj->climate()->green($message);
                                                                    }
                                                                } else {
                                                                    $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising campaign keyword targeting. Error: '.Json::encode($negativeProductTargetingResponse), 'Error', ERROR_CODE);
                                                                }
                                                            }
                                                            if (!$negativeProductTargetingList) {
                                                                $this->climateObj->climate()->red("Negative Product Targeting data not found!");
                                                            }

                                                        }
                                                    } else {
                                                        $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising campaign adGroup. Error: '.Json::encode($adGroupResponse), 'Error', ERROR_CODE);
                                                    }
                                                }
                                                sleep(2);
                                            }
                                            $dbConnection->createCommand()->update('advertising_campaigns', ['is_fully_created' => 1], ['id' => $campaignRowId])->execute();
                                            $this->climateObj->climate()->info("Campaign Table updated for status");
                                        } else {
                                            $this->climateObj->climate()->red("Campaign ID is not found.");
                                            print_r($campaignResponse);
                                        }
                                    } else {
                                        $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising campaign. Error: '.Json::encode($campaignResponse), 'Error', ERROR_CODE, null);
                                    }
                                    print_r($campaignResponse);
                                    $this->climateObj->climate()->info("Done!");
                                    exit();
                                }
                            }
                        }
                        $dbConnection->close();
                    }
                } catch (\Exception $e) {
                    $this->climateObj->climate()->red($e->getMessage());
                    $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising campaign', 'Error', $e->getCode(), $e);
                }
            }
        } catch (\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $this->logHelperObj->adminSystemLog(null, 'Something went wrong while create advertising campaign', 'Error', $e->getCode(), $e);
        }
    }

    /**
     * create campaign
     * @param null $id
     * @param null $campaignRowId
     * @param string $marketplaceId
     */
    public function actionUpdateCampaign($id = null)
    {
        try {
            $userData = User::find()->andFilterWhere(['id' => $id])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
                ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
                ->andWhere(['deleted_at' => null])
                ->all();

            foreach ($userData as $user) {
                try {
                    if ($user->db_name) {
                        $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                        $dbConnection->open();
                        $campaignsData = $dbConnection->createCommand("SELECT * FROM `all_campaign_list` WHERE action IN ('update_status','adjust_end_date','adjust_budget','move_to_portfolio','remove_from_portfolio')  ")->queryAll();
                        if ($campaignsData) {
                            foreach ($campaignsData as $campaign) {
                                $updateCampaignData = $campaignsRequestBody = [];
                                $campaignRowId = $campaign['id'];
                                $campaignAdType = $campaign['ad_type'];
                                $campaignId = $campaign['campaign_id'];
                                $oldBudgetAmount = $campaign['budget_amount'];
                                $marketplaceId = $campaign['marketplace_id'];
                                $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplaceId);
                                $action = $campaign['action'];
                                $actionValue = $campaign['action_value'];
                                $actionExtraValue = $campaign['action_extra_value'];
                                $userCredential = $dbConnection->createCommand('SELECT * FROM `user_credentials` WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryAll();
                                foreach ($userCredential as $credentials) {
                                    $updateCampaignData = [
                                        'campaignId' => (string)$campaignId,
                                    ];
                                    if($action == 'update_status') {
                                        if($campaignAdType == 'SPONSORED_DISPLAY') {
                                            $updateCampaignData['state'] = strtolower($actionValue);
                                        } else {
                                            $updateCampaignData['state'] = $actionValue;
                                        }
                                    } else if($action == 'adjust_end_date') {
                                        $updateCampaignData['endDate'] = $actionValue;
                                    } else if($action == 'adjust_budget') {
                                        $budgetAmount = $oldBudgetAmount;
                                        if($actionExtraValue == "increase_budget_by_per") {
                                            $budgetPerAmount = round((($oldBudgetAmount * $actionValue)/100), 2);
                                            $budgetAmount = $oldBudgetAmount + $budgetPerAmount;
                                        } else if($actionExtraValue == "increase_budget_by_value") {
                                            $budgetAmount = $oldBudgetAmount + $actionValue;
                                        } else if($actionExtraValue == "set_budget") {
                                            $budgetAmount = $actionValue;
                                        } else if($actionExtraValue == "decrease_budget_by_per") {
                                            $budgetPerAmount = round((($oldBudgetAmount * $actionValue)/100), 2);
                                            $budgetAmount = $oldBudgetAmount - $budgetPerAmount;
                                        } else if($actionExtraValue == "decrease_budget_by_value") {
                                            $budgetAmount = $oldBudgetAmount - $actionValue;
                                        }
                                        if($campaignAdType == 'SPONSORED_BRANDS') {
                                            $updateCampaignData['budget'] = (float)$budgetAmount;
                                        } else {
                                            $updateCampaignData['budget'] = [
                                                "budgetType" => "DAILY", // Always "DAILY"
                                                "budget" => (float)$budgetAmount,
                                            ];
                                        }
                                    } else if($action == 'move_to_portfolio') {
                                        $updateCampaignData['portfolioId'] = $actionValue;
                                    } else if($action == 'remove_from_portfolio' && $actionValue == "removed") {
                                        $updateCampaignData['portfolioId'] = null;
                                    }
                                    if($campaignAdType == 'SPONSORED_DISPLAY') {
                                        $campaignsRequestBody[] = $updateCampaignData;
                                    } else {
                                        $campaignsRequestBody = ["campaigns" => [$updateCampaignData]];
                                    }
                                    if($campaignAdType == 'SPONSORED_DISPLAY') {
                                        $campaignResponse = $this->amazonAdvertisingObj->updateDisplayCampaigns($dbConnection, $credentials, $campaignsRequestBody); // update campaign
                                    } else if($campaignAdType == 'SPONSORED_BRANDS') {
                                        $campaignResponse = $this->amazonAdvertisingObj->updateBrandCampaign($dbConnection, $credentials, $campaignsRequestBody); // update campaign
                                    } else {
                                        $campaignResponse = $this->amazonAdvertisingObj->updateCampaign($dbConnection, $credentials, $campaignsRequestBody); // update campaign
                                    }
                                    print_r($campaignResponse);
                                    if ($campaignResponse['status']) {
                                        if($campaignAdType == 'SPONSORED_DISPLAY') {
                                            $campaignId = (!empty($campaignResponse['response'][0]['campaignId'])) ? $campaignResponse['response'][0]['campaignId'] : null;
                                        } else {
                                            $campaignId = (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['campaignId'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['campaignId'] : null;
                                        }
                                        if ($campaignId) {
                                            $campaignState = (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['state'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['state'] : null;
                                            $campaignEndDate = (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['endDate'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['endDate'] : null;
                                            if($campaignAdType == 'SPONSORED_BRANDS') {
                                                $campaignBudgetAmount = (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['budget'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['budget'] : 0;
                                            } else {
                                                $campaignBudgetAmount = (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['budget']['budget'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['budget']['budget'] : 0;
                                            }
                                            $campaignPortfolioId = (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['portfolioId'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['portfolioId'] : null;
                                            if($campaignAdType == 'SPONSORED_DISPLAY') {
                                                if($action == 'update_status') {
                                                    $campaignState = strtolower($actionValue);
                                                }
                                                if($action == 'adjust_budget') {
                                                    $campaignBudgetAmount = $actionValue;
                                                }
                                            }
                                            $message = "Campaign Updated successfully!. Campaign ID: {$campaignId}";
                                            $this->climateObj->climate()->green($message);
                                            $campaignUpdateData = [
                                                'state' => strtoupper($campaignState),
                                                'end_date' => $campaignEndDate,
                                                'budget_amount' => $campaignBudgetAmount,
                                                'portfolio_id' => $campaignPortfolioId,
                                                'action' => null,
                                                'action_value' => null,
                                                'action_extra_value' => null,
                                                'updated_at' => time()
                                            ];
                                            $campaignUpdateCondition = [
                                                'id' => $campaignRowId
                                            ];
                                            $dbConnection->createCommand()
                                                ->update("all_campaign_list", $campaignUpdateData, $campaignUpdateCondition)
                                                ->execute();

                                            $advertising_type = SP_ADVERTISING_TYPE;
                                            if($campaignAdType == 'SPONSORED_BRANDS') {
                                                $advertising_type = SB_ADVERTISING_TYPE;
                                            } else if($campaignAdType == 'SPONSORED_DISPLAY') {
                                                $advertising_type = SD_ADVERTISING_TYPE;
                                            }
                                            $insertData = [
                                                'campaign_id' => $campaignId,
                                                'update_type' => 'UPDATE_CAMPAIGN',
                                                'advertising_type' => $advertising_type,
                                                'old_budget' => $oldBudgetAmount,
                                                'new_budget' => $campaignBudgetAmount,
                                                'marketplace' => isset($marketplaceData['name']) ? $marketplaceData['name'] : null,
                                                'marketplace_id' => $marketplaceId,
                                                'remark' => "Update Campaign Request Data: ".Json::encode($updateCampaignData),
                                                'created_at' => time(),
                                                'updated_at' => time()
                                            ];
                                            $dbConnection->createCommand()->insert('campaign_update_log', $insertData)->execute();

                                        } else {
                                            $this->climateObj->climate()->red("Campaign ID is not found.");
                                        }
                                    } else {
                                        $this->logHelperObj->userSystemLog($user, 'Something went wrong while update advertising campaign. Error: '.Json::encode($campaignResponse), 'Error', ERROR_CODE, null);
                                    }
                                    $this->climateObj->climate()->info("Done!");
                                }
                            }
                        }
                        $dbConnection->close();
                    }
                } catch (\Exception $e) {
                    $this->climateObj->climate()->red($e->getMessage());
                    $this->logHelperObj->userSystemLog($user, 'Something went wrong while update advertising campaign', 'Error', $e->getCode(), $e);
                }
            }
        } catch (\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $this->logHelperObj->adminSystemLog(null, 'Something went wrong while update advertising campaign', 'Error', $e->getCode(), $e);
        }
    }

    /**
     * request all campaign export data
     * @param null $id
     * @param string $marketplaceId
     */
    public function actionRequestAllCampaignListExport($id = null)
    {
        try {
            $userData = User::find()->andFilterWhere(['id' => $id])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
                ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
                ->andWhere(['deleted_at' => null])
                ->all();

            foreach ($userData as $user) {
                try {
                    if ($user->db_name) {
                        $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                        $dbConnection->open();
                        $eventName = "GET_ALL_CAMPAIGN_LIST";
                        $eventStatus = PENDING_EVENT_STATUS;
                        $eventLogs = $dbConnection->createCommand("SELECT * FROM `system_event_processes` WHERE event_name = :event_name AND event_status =:event_status AND status=:status", [':event_name' => $eventName, ':event_status' => $eventStatus, ':status' => 0])->queryAll();
                        if ($eventLogs) {
                            foreach ($eventLogs as $eventLog) {
                                $marketplaceId = $eventLog['marketplace_id'];
                                $profileId = '';//$eventLog['profile_id'];
                                $eventDetails = Json::decode($eventLog['event_details']);
                                $userCredentials = $dbConnection->createCommand('SELECT * FROM `user_credentials` WHERE status=:status AND credential_type=:credential_type AND  marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE,  ':marketplace_id' => $marketplaceId])->queryAll();
                                foreach ($userCredentials as $userCredential) {
                                    $requestData = [
                                        'stateFilter' => [
                                            "ENABLED",
                                            "PAUSED",
                                            "ARCHIVED"
                                        ],
                                        /*'adProductFilter' => [
                                            'SPONSORED_PRODUCTS'
                                        ]*/
                                    ];
                                    $requestedResult = $this->amazonAdvertisingObj->requestCampaignListExport($dbConnection, $userCredential, $requestData);
                                    if (isset($requestedResult['status']) && $requestedResult['status']) {
                                        $response = $requestedResult['response'];
                                        $exportId = (isset($response['exportId'])) ? $response['exportId'] : null;
                                        $exportStatus = (isset($response['status'])) ? $response['status'] : null;
                                        $eventDetails['report_id'] = $exportId;
                                        $eventDetails['report_status'] = $exportStatus;

                                        $updateData = [
                                            'event_details' => Json::encode($eventDetails),
                                            'event_status' => IN_PROGRESS_EVENT_STATUS,
                                            'status' => 1,
                                            'updated_at' => time()
                                        ];
                                        $updateCondition = [
                                            'id' => $eventLog['id']
                                        ];
                                        $dbConnection->createCommand()->update('system_event_processes', $updateData, $updateCondition)->execute();
                                        $message = "Get Campaign List Export Requested for Marketplace: {$marketplaceId} and ProfileID: {$profileId}";
                                        $this->climateObj->climate()->green($message);
                                    } else {
                                        $message = "Get Campaign List Export is not Requested for Marketplace: {$marketplaceId} and ProfileID: {$profileId}";
                                        $this->climateObj->climate()->red($message);
                                    }
                                    sleep(60);
                                }
                            }
                        } else {
                            $this->climateObj->climate()->yellow("Event with PENDING status is not found.");
                        }
                        $dbConnection->close();
                        $message = "Done for User: {$user->name}";
                        $this->climateObj->climate()->blue($message);
                    }
                } catch (\Exception $e) {
                    $this->climateObj->climate()->red($e->getMessage());
                    $this->logHelperObj->userSystemLog($user, 'Something went wrong while requesting all campaign list export for User: '.$user->name, 'Error', $e->getCode(), $e);
                }
            }
            $this->climateObj->climate()->green("Done!!");
        } catch (\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $this->logHelperObj->adminSystemLog(null, 'Something went wrong while requesting all campaign list export', 'Error', $e->getCode(), $e);
        }
    }

    /**
     * download all campaign list export data
     * @param null $id
     * @param string $marketplaceId
     */
    public function actionDownloadAllCampaignListExport($id = null)
    {
        try {
            $userData = User::find()->andFilterWhere(['id' => $id])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
                ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
                ->andWhere(['deleted_at' => null])
                ->all();

            foreach ($userData as $user) {
                try {
                    if ($user->db_name) {
                        $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                        $dbConnection->open();
                        $eventType = "GET_ALL_CAMPAIGN_LIST";
                        $eventStatus = IN_PROGRESS_EVENT_STATUS;
                        $eventLogs = $dbConnection->createCommand("SELECT * FROM `system_event_processes` WHERE event_name = :event_type AND event_status =:event_status AND status=:status", [':event_type' => $eventType, ':event_status' => $eventStatus, ':status' => 1])->queryAll();
                        if ($eventLogs) {
                            foreach ($eventLogs as $eventLog) {
                                $marketplaceId = $eventLog['marketplace_id'];
                                $profileId = '';//$eventLog['profile_id'];
                                $eventDetails = Json::decode($eventLog['event_details']);
                                $userCredentials = $dbConnection->createCommand('SELECT * FROM `user_credentials` WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE,  ':marketplace_id' => $marketplaceId])->queryAll();
                                foreach ($userCredentials as $userCredential) {
                                    $exportId = $eventDetails['report_id'];
                                    if ($exportId) {
                                        $requestedResult = $this->amazonAdvertisingObj->getCampaignListExport($dbConnection, $userCredential, $exportId);
                                        if (isset($requestedResult['status']) && $requestedResult['status']) {
                                            $response = $requestedResult['response'];
                                            $exportId = (isset($response['exportId'])) ? $response['exportId'] : null;
                                            $exportStatus = (isset($response['status'])) ? $response['status'] : null;
                                            $eventDetails['report_status'] = $exportStatus;

                                            $campaignData = (isset($response['url_data']) && !empty($response['url_data'])) ? Json::decode($response['url_data']) : [];
                                            $saveStatus = false;
                                            if ($campaignData) {
                                                $saveStatus = $this->storeAllCampaignData($dbConnection, $campaignData, $eventLog, $user, $marketplaceId);
                                                $updateData = [
                                                    'event_details' => Json::encode($eventDetails),
                                                    'event_status' => ($saveStatus) ? DONE_EVENT_STATUS : IN_PROGRESS_EVENT_STATUS,
                                                    'updated_at' => time(),
                                                ];
                                            } else {
                                                $updateData = [
                                                    'event_details' => Json::encode($eventDetails),
                                                    'event_status' => NO_DATA_EVENT_STATUS,
                                                    'updated_at' => time(),
                                                ];
                                            }

                                            $updateCondition = [
                                                'id' => $eventLog['id']
                                            ];
                                            $dbConnection->createCommand()->update('system_event_processes', $updateData, $updateCondition)->execute();
                                            $message = "Get Campaign List Export Downloaded for Marketplace: {$marketplaceId} and ProfileID: {$profileId}";
                                            $this->climateObj->climate()->green($message);
                                        } else {
                                            $message = "Get Campaign List Export is not Downloaded for Marketplace: {$marketplaceId} and ProfileID: {$profileId}";
                                            $this->climateObj->climate()->red($message);
                                        }
                                        sleep(30);
                                    }
                                }
                            }
                        } else {
                            $this->climateObj->climate()->yellow("Event with IN_PROGRESS status is not found.");
                        }
                        $dbConnection->close();
                        $message = "Done for User: {$user->name}";
                        $this->climateObj->climate()->blue($message);
                    }
                } catch (\Exception $e) {
                    $this->climateObj->climate()->red($e->getMessage());
                    $this->logHelperObj->userSystemLog($user, 'Something went wrong while fetching all campaign list export for User: '.$user->name, 'Error', $e->getCode(), $e);
                }
            }
            $this->climateObj->climate()->green("Done!!");
        } catch (\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $this->logHelperObj->adminSystemLog(null, 'Something went wrong while fetching all campaign list export', 'Error', $e->getCode(), $e);
        }
    }

    /**
     * @param Connection $dbConnection
     * @param $campaignData
     * @param $eventLog
     * @param User $user
     * @return bool
     * @throws \yii\db\Exception
     */
    protected function storeAllCampaignData($dbConnection, $campaignData, $eventLog, $user, $marketplaceId = null)
    {
        try {
            $campaignList = [];
            $status = false;
            // truncate table to prevent duplication
            //$dbConnection->createCommand()->truncateTable("all_campaign_list")->execute();
            $dbConnection->createCommand()->delete("all_campaign_list", ['marketplace_id' => $marketplaceId])->execute();
            sleep(1);
            foreach ($campaignData as $campaign) {
                $topOfSearch = 0;
                $productPages = 0;
                if(!empty($campaign['optimization']['placementBidAdjustments'])) {
                    foreach ($campaign['optimization']['placementBidAdjustments'] as $placementItem) {
                        if(!empty($placementItem['placement']) && $placementItem['placement'] == 'TOP_OF_SEARCH') {
                            $topOfSearch = isset($placementItem['percentage']) ? $placementItem['percentage'] : 0;
                        }
                        if(!empty($placementItem['placement']) && $placementItem['placement'] == 'PRODUCT_PAGE') {
                            $productPages = isset($placementItem['percentage']) ? $placementItem['percentage'] : 0;
                        }
                    }
                }
                $campaignList[] = [
                    'ad_type' => (isset($campaign['adProduct'])) ? $campaign['adProduct'] : null,
                    'campaign_id' => (isset($campaign['campaignId'])) ? $campaign['campaignId'] : null,
                    'portfolio_id' => (isset($campaign['portfolioId'])) ? $campaign['portfolioId'] : null,
                    'campaign_name' => (isset($campaign['name'])) ? $campaign['name'] : null,
                    'start_date' => (isset($campaign['startDate'])) ? $campaign['startDate'] : null,
                    'end_date' => (isset($campaign['endDate'])) ? $campaign['endDate'] : null,
                    'state' => (isset($campaign['state'])) ? $campaign['state'] : null,
                    'delivery_status' => (isset($campaign['deliveryStatus'])) ? $campaign['deliveryStatus'] : null,
                    'bid_strategy' => (isset($campaign['optimization']['bidStrategy'])) ? $campaign['optimization']['bidStrategy'] : null,
                    'placement_bid_adjustments' => (isset($campaign['optimization']['placementBidAdjustments']) && !empty($campaign['optimization']['placementBidAdjustments'])) ? Json::encode($campaign['optimization']['placementBidAdjustments']) : null,
                    'top_of_search_placement' => $topOfSearch,
                    'product_pages_placement' => $productPages,
                    'recurrence_time_period' => (isset($campaign['budgetCaps']['recurrenceTimePeriod'])) ? $campaign['budgetCaps']['recurrenceTimePeriod'] : null,
                    'budget_type' => (isset($campaign['budgetCaps']['budgetType'])) ? $campaign['budgetCaps']['budgetType'] : null,
                    'budget_amount' => (isset($campaign['budgetCaps']['budgetValue']['monetaryBudget']['amount'])) ? $campaign['budgetCaps']['budgetValue']['monetaryBudget']['amount'] : null,
                    'budget_currency' => (isset($campaign['budgetCaps']['budgetValue']['monetaryBudget']['currencyCode'])) ? $campaign['budgetCaps']['budgetValue']['monetaryBudget']['currencyCode'] : null,
                    'targeting_settings' => (isset($campaign['targetingSettings'])) ? $campaign['targetingSettings'] : null,
                    'creation_date_time' => (isset($campaign['creationDateTime'])) ? $campaign['creationDateTime'] : null,
                    'last_updated_date_time' => (isset($campaign['lastUpdatedDateTime'])) ? $campaign['lastUpdatedDateTime'] : null,
                    'marketplace' => (isset($eventLog['marketplace'])) ? $eventLog['marketplace'] : null,
                    'marketplace_id' => (isset($eventLog['marketplace_id'])) ? $eventLog['marketplace_id'] : null,
                    'profile_id' => (isset($eventLog['profile_id'])) ? $eventLog['profile_id'] : null,
                    'created_at'=> time(),
                    'updated_at'=> time(),
                ];
            }
            $chunkArray = array_chunk($campaignList, 3000);
            foreach ($chunkArray as $index => $reportData) {
                $dataColumns = array_keys($reportData[0]);
                $dataValues = [];
                foreach ($reportData as $reValue) {
                    $dataValues [] = array_values($reValue);
                }
                $status = $dbConnection->createCommand()->batchInsert('all_campaign_list', $dataColumns, $dataValues)->execute();
                if ($status) {
                    $this->climateObj->climate()->blue("Campaign List: " . $index . " data Saved. ");
                }
                $status = true;
            }
            return $status;
        } catch (\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $this->logHelperObj->userSystemLog($user, 'Something went wrong while storing campaign list export data', 'Error', $e->getCode(), $e);
            return false;
        }
    }

    /**
     * create campaign brand
     * @param null $id
     * @param null $campaignRowId
     * @param string $marketplaceId
     */
    public function actionCreateCampaignBrand($id = null, $campaignRowId = null, $marketplaceId = null)
    {
        try {
            $userData = User::find()->andFilterWhere(['id' => $id])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
                ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
                ->andWhere(['deleted_at' => null])
                ->all();

            foreach ($userData as $user) {
                try {
                    if ($user->db_name) {
                        $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                        $dbConnection->open();

                        $credentials = $dbConnection->createCommand('SELECT * FROM `user_credentials` WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => 'ATVPDKIKX0DER'])->queryAll();
                        $campaignAdGroupList = $dbConnection->createCommand("SELECT * FROM `advertising_campaign_ad_groups` WHERE campaigns_table_id=:campaigns_table_id", [':campaigns_table_id' => 12])->queryAll();
                        if(!empty($campaignAdGroupList)) {
                            foreach ($campaignAdGroupList as $adGroup) {
                                $adGroupData = [];
                                $adGroupRowId = $adGroup['id'];
                                $adGroupData[] = [
                                    "campaignId" => '301981345193632',//$campaignId,
                                    "name" => $adGroup['ad_group_name'],
                                    "state" => $adGroup['ad_group_state'],
                                ];
                                if ($adGroupData) {
                                    $adGroupRequestBody = ["adGroups" => $adGroupData];
                                    $adGroupResponse = $this->amazonAdvertisingObj->createBrandAdGroup($dbConnection, $credentials, $adGroupRequestBody); // create AdGroup
                                    print_r($adGroupResponse);
                                }
                            }
                        }


                        if ($campaignRowId) {
                            $campaignsData = $dbConnection->createCommand("SELECT * FROM `advertising_campaigns` WHERE advertising_type = 'SB' AND id=:campaign_id AND is_fully_created=:is_fully_created", [':campaign_id' => $campaignRowId, ':is_fully_created' => 1])->queryAll();
                        } else {
                            $campaignsData = $dbConnection->createCommand("SELECT * FROM `advertising_campaigns` WHERE advertising_type = 'SB' AND is_fully_created=:is_fully_created", [':is_fully_created' => 1])->queryAll();
                        }
                        if ($campaignsData) {
                            foreach ($campaignsData as $campaign) {
                                $campaignRowId = $campaign['id'];
                                $marketplaceId = $campaign['marketplace_id'];
                                $targetingType = $campaign['targeting_type'];
                                $advertisingType = $campaign['advertising_type'];
                                $userCredential = $dbConnection->createCommand('SELECT * FROM `user_credentials` WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryAll();
                                foreach ($userCredential as $credentials) {
                                    $campaignRequestData = [
                                        "budgetType" => $campaign['budget_type'],
                                        "brandEntityId" => $campaign['brand_entity_id'],
                                        //"goal" => $campaign['goal'],
                                        //"endDate" => $campaign['end_date'],
                                        //"portfolioId" => $campaign['portfolio_id'],
                                        //"costType" => $campaign['cost_type'],
                                        "name" => $campaign['campaign_name'],
                                        "state" => $campaign['campaign_state'],
                                        "startDate" => $campaign['start_date'],
                                        "budget" => (float)$campaign['budget_amount']
                                    ];
                                    if(!empty($campaign['smart_default'])) {
                                        //$campaignRequestData['smartDefault'] = Json::decode($campaign['smart_default']);
                                    }
                                    $campaignsRequestBody = ["campaigns" => [$campaignRequestData]];
                                    $campaignResponse = $this->amazonAdvertisingObj->createBrandCampaign($dbConnection, $credentials, $campaignsRequestBody); // create campaign
                                    print_r($campaignResponse);
                                    if(isset($campaignResponse['response']['campaigns']['error'][0]['errors'][0]) && !empty($campaignResponse['response']['campaigns']['error'][0]['errors'][0])) {
                                        $campaignErrorData = $campaignResponse['response']['campaigns']['error'][0]['errors'][0];
                                        $errorType = isset($campaignErrorData['errorType']) ? $campaignErrorData['errorType'] : null;
                                        $errorValue = isset($campaignErrorData['errorValue'][$errorType]['message']) ? $campaignErrorData['errorValue'][$errorType]['message'] : null;
                                        if(empty($errorValue)) {
                                            $errorValue = isset($campaignErrorData['errorValue']['otherError']['message']) ? $campaignErrorData['errorValue']['otherError']['message'] : null;
                                        }
                                        $dbConnection->createCommand()->update("advertising_campaigns", ['note' => $errorValue], ['id' => $campaignRowId])->execute();
                                    }
                                    if ($campaignResponse['status']) {
                                        $campaignId = (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['campaignId'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['campaignId'] : null;
                                        if ($campaignId) {
                                            $adType = null;
                                            if($advertisingType == "SP") {
                                                $adType = "SPONSORED_PRODUCTS";
                                            } else if($advertisingType == "SB") {
                                                $adType = "SPONSORED_BRANDS";
                                            }
                                            $insertCampaignData = [
                                                'ad_type' => $adType,
                                                'campaign_id' => $campaignId,
                                                'portfolio_id' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['portfolioId'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['portfolioId'] : null,
                                                'campaign_name' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['name'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['name'] : null,
                                                'start_date' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['startDate'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['startDate'] : null,
                                                'end_date' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['endDate'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['endDate'] : null,
                                                'state' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['state'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['state'] : null,
                                                'budget_type' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['budgetType'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['budgetType'] : null,
                                                'budget_amount' => (isset($campaignResponse['response']['campaigns']['success'][0]['campaign']['budget'])) ? $campaignResponse['response']['campaigns']['success'][0]['campaign']['budget'] : null,
                                                'marketplace_id' => $marketplaceId,
                                                'created_at' => time(),
                                                'updated_at' => time(),
                                            ];
                                            $dbConnection->createCommand()->insert("all_campaign_list", $insertCampaignData)->execute();
                                            $message = "Campaign created successfully!. Campaign ID: {$campaignId}";
                                            $this->climateObj->climate()->green($message);
                                            $campaignUpdateData = [
                                                'campaign_id' => $campaignId,
                                                'note' => null,
                                                'updated_at' => time()
                                            ];
                                            $campaignUpdateCondition = [
                                                'id' => $campaign['id']
                                            ];
                                            $dbConnection->createCommand()
                                                ->update("advertising_campaigns", $campaignUpdateData, $campaignUpdateCondition)
                                                ->execute();

                                            $campaignAdGroupList = $dbConnection->createCommand("SELECT * FROM `advertising_campaign_ad_groups` WHERE campaigns_table_id=:campaigns_table_id", [':campaigns_table_id' => $campaign['id']])->queryAll();

                                            $dbConnection->createCommand()->update('advertising_campaigns', ['is_fully_created' => 1], ['id' => $campaignRowId])->execute();
                                            $this->climateObj->climate()->info("Campaign Table updated for status");
                                        } else {
                                            $this->climateObj->climate()->red("Campaign ID is not found.");
                                        }
                                    } else {
                                        $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising brand campaign. Error: '.Json::encode($campaignResponse), 'Error', ERROR_CODE, null);
                                    }
                                    $this->climateObj->climate()->info("Done!");
                                }
                            }
                        }
                        $dbConnection->close();
                    }
                } catch (\Exception $e) {
                    print_r($e->getMessage());die;
                    $this->climateObj->climate()->red($e->getMessage());
                    $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising brand campaign', 'Error', $e->getCode(), $e);
                }
            }
        } catch (\Exception $e) {
            print_r($e->getMessage());die;
            $this->climateObj->climate()->red($e->getMessage());
            $this->logHelperObj->adminSystemLog(null, 'Something went wrong while create advertising brand campaign', 'Error', $e->getCode(), $e);
        }
    }

    /**
     * SB targeting data
     * @return mixed
     */
    public function actionUpdateTargetingData($id = null)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['deleted_at' => null])
            ->all();

        foreach ($userData as $user) {
            try {
                if ($user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $dbConnection->open();
                    $marketplaceId = "ATVPDKIKX0DER";
                    $userCredential = $dbConnection->createCommand('SELECT * FROM `user_credentials` WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryOne();
                    $filterData = ['adGroupIdFilter' => '143855121312292'];
                    $targetingData = $this->amazonAdvertisingObj->getDisplayTargetingList($dbConnection, $userCredential, $filterData);
                    $dbConnection->close();
                }
            } catch (\Exception $e) {
                print_r($e->getMessage());
                die;
            }
        }
    }
}