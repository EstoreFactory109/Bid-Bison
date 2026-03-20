<?php
namespace app\modules\advertising\components\amazonAdvertisingApi;

use app\models\UserCredentials;
use app\modules\advertising\components\amazonAdvertising\Client;
use app\components\LogHelper;
use app\modules\advertising\models\AdvertisingCampaigns;
use app\modules\advertising\models\AllCampaignList;
use Yii;
use yii\base\Component;
use app\models\User;
use yii\db\Connection;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

/**
 * Amazon Advertising Helper for Advertising API
 * Class AmazonAdvertisingHelper
 * @package app\modules\advertising\components\amazonAdvertisingApi
 */
class AmazonAdvertisingHelper extends AmazonAdvertisingService
{
    /**
     * get budget recommended events
     * @param $dbConnection
     * @param $credential
     * @param $campaignId
     * @param array $data
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getBudgetRecommendedEvents($dbConnection, $credential, $campaignId, $data = [], $params = [])
    {
        try {
            $body = [
                'campaignId' => $campaignId
            ];
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->getBudgetRecommendedEvents($body);
            $responseData = (isset($response['response']) && !empty($response['response'])) ? Json::decode($response['response'], true) : [];
            $recommendedBudgetRuleEventList = [];
            if ($response && $response['success']) {
                $recommendedBudgetRuleEvents = (isset($responseData['recommendedBudgetRuleEvents']) && !empty($responseData['recommendedBudgetRuleEvents'])) ? $responseData['recommendedBudgetRuleEvents'] : [];
                foreach ($recommendedBudgetRuleEvents as $event) {
                    $startDate = \DateTime::createFromFormat('Ymd', $event['startDate'])->format('Y-m-d');
                    $endDate = \DateTime::createFromFormat('Ymd', $event['endDate'])->format('Y-m-d');
                    $startDateLabel = date('M j, Y', strtotime($startDate));
                    $endDateLabel = date('M j, Y', strtotime($endDate));
                    $eventLabel = $event['eventName']." (".$startDateLabel." - ".$endDateLabel.")";
                    $recommendedBudgetRuleEventList[] = [
                        'event_id' => $event['eventId'],
                        'event_name' => $event['eventName'],
                        'event_label' => $eventLabel,
                        'start_date' => $startDate,
                        'end_date' => $endDate,
                        'suggested_budget_increase_percent' => $event['suggestedBudgetIncreasePercent']
                    ];
                }
                return ['status' => true, 'data' => $recommendedBudgetRuleEventList, 'error' => null];
            }
            return ['status' => false, 'data' => [], 'error' => $responseData];
        } catch (\Exception $e) {
            return ['status' => false, 'data' => [], 'error' => $e->getMessage()];
        }
    }

    /**
     * get keyword targeting bid suggestions
     * @param $dbConnection
     * @param $credential
     * @param string $recommendationType
     * @param array $data
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getKeywordTargetingSuggestions($dbConnection, $credential, $recommendationType = 'KEYWORDS_FOR_ASINS', $data = [], $params = [])
    {
        try {
            $body = $this->getKeywordTargetingSuggestionsOptions($data, $recommendationType);
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->getSpKeywordSuggestions($body);
            $keywordTargetData = [];
            if ($response && $response['success']) {
                $response = Json::decode($response['response'], true);
                $keywordTargetList = (isset($response['keywordTargetList'])) ? $response['keywordTargetList'] : [];
                if ($keywordTargetList) {
                    foreach ($keywordTargetList as $kt) {
                        $bidInfo = (isset($kt['bidInfo'])) ? $kt['bidInfo'] : [];
                        $matchTypeList = [];
                        foreach ($bidInfo as $bi) {
                            $matchTypeList[$bi['matchType']] = [
                                'match_type' => $bi['matchType'],
                                'rank' => $bi['rank'],
                                'suggested_bid' => ($bi['bid']/100),
                                'suggested_bid_range' => [
                                    'start_range' => (isset($bi['suggestedBid']['rangeStart'])) ? ($bi['suggestedBid']['rangeStart']/100) : null,
                                    'median_range' => (isset($bi['suggestedBid']['rangeMedian'])) ? ($bi['suggestedBid']['rangeMedian']/100) : null,
                                    'end_range' => (isset($bi['suggestedBid']['rangeEnd'])) ? ($bi['suggestedBid']['rangeEnd']/100) : null,
                                ],
                            ];
                        }
                        $keywordTargetData[] = [
                            'rec_id' => $kt['recId'],
                            'keyword' => $kt['keyword'],
                            'search_term_impression_rank' => $kt['searchTermImpressionRank'],
                            'search_term_impression_share' => $kt['searchTermImpressionShare'],
                            'bid_info' => $matchTypeList,
                        ];
                    }
                }
                return ['status' => true, 'data' => $keywordTargetData, 'error' => null];
            } else {
                return ['status' => false, 'data' => [], 'error' => $response['response']];
            }
        } catch (\Exception $e) {
            return ['status' => false, 'data' => [], 'error' => $e->getMessage()];
        }
    }

    /**
     * get keyword targeting suggestions options
     * @param $data
     * @param $recommendationType
     * @return array
     */
    protected function getKeywordTargetingSuggestionsOptions($data, $recommendationType)
    {
        $body = [
            'recommendationType' => $recommendationType,
            'bidsEnabled' => true,
        ];

        if (isset($data['bidding_strategy'])) {
            $body['biddingStrategy'] = $data['bidding_strategy'];
        }
        if (isset($data['sort_dimension'])) {
            $body['sortDimension'] = $data['sort_dimension'];
        }
        if (isset($data['limit'])) {
            $body['maxRecommendations'] = $data['limit'];
        }
        if (isset($data['asins'])) {
            $body['asins'] = $data['asins'];
        }
        return $body;
    }

    /**
     * get product targeting suggestion list
     * @param $dbConnection
     * @param $credential
     * @param array $data
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getProductTargetingSuggestions($dbConnection, $credential, $data = [], $params = [])
    {
        try {
            // fetch suggested products for product targeting
            $asinList = (isset($data['asins']) && !empty($data['asins'])) ? $data['asins'] : [];
            if (empty($asinList)) {
                return ['status' => false, 'data' => [], 'error' => ['message' => 'Please provide valid ASIN list.']];
            }
            $body = [
                'adAsins' => $data['asins'],
                'count' => (isset($data['limit']) && !empty($data['limit'])) ? $data['limit'] : 200,
            ];
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->getProductTargetBidSuggestions($body);
            $suggestedBidByTargetingData = [];
            $responseData = (isset($response['response'])) ? Json::decode($response['response']) : [];
            if ($response && $response['success']) {
                if(isset($responseData['recommendations'])) {
                    foreach ($responseData['recommendations'] as $asinData) {
                        $minBid = 0;
                        $suggestedBid = 0;
                        $maxBid = 0;
                        $suggestedBidByTargetingData[] = [
                            'recommendedAsin' => $asinData['recommendedAsin'],
                            'min_bid' => $minBid,
                            'suggested_bid' => $suggestedBid,
                            'max_bid' => $maxBid
                        ];
                    }
                }
                return ['status' => true, 'data' => $suggestedBidByTargetingData, 'error' => []];
            }
            return ['status' => false, 'data' => [], 'error' => $response['response']];
        } catch (\Exception $e) {
            return ['status' => false, 'data' => [], 'error' => $e->getMessage()];
        }
    }

    /**
     * get category targeting suggestions
     * @param $dbConnection
     * @param $credential
     * @param array $data
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getCategoryTargetingSuggestions($dbConnection, $credential, $data = [], $params = [])
    {
        try {
            // fetch suggested categories for category targeting
            $asinList = (isset($data['asins']) && !empty($data['asins'])) ? $data['asins'] : [];
            if (empty($asinList)) {
                return ['status' => false, 'data' => [], 'error' => ['message' => 'Please provide valid ASIN list.']];
            }
            $body = [
                'asins' => $data['asins'],
                'includeAncestor' => (isset($data['include_ancestor']) && !empty($data['include_ancestor'])) ? $data['include_ancestor'] : false,
            ];
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->getCategoryTargetBidSuggestions($body);
            $suggestedBidByTargetingData = [];
            $responseData = (isset($response['response'])) ? Json::decode($response['response']) : [];
            if ($response && $response['success']) {
                if(isset($responseData['categories'])) {
                    foreach ($responseData['categories'] as $categoryData) {
                        $minBid = 0;
                        $suggestedBid = 0;
                        $maxBid = 0;
                        $suggestedBidByTargetingData[] = [
                            'category_id' => $categoryData['id'],
                            'parent_category_id' => $categoryData['parentCategoryId'],
                            'category_name' => $categoryData['name'],
                            'category_translated_name' => $categoryData['translatedName'],
                            'category_path' => $categoryData['categoryPath'],
                            'category_translated_path' => $categoryData['translatedCategoryPath'],
                            'products' => [
                                'min' => (isset($categoryData['asinCounts']['min'])) ? $categoryData['asinCounts']['min'] : 0,
                                'max' => (isset($categoryData['asinCounts']['max'])) ? $categoryData['asinCounts']['max'] : 0,
                            ],
                            'min_bid' => $minBid,
                            'suggested_bid' => $suggestedBid,
                            'max_bid' => $maxBid
                        ];
                    }
                }
                return ['status' => true, 'data' => $suggestedBidByTargetingData, 'error' => []];
            }
            return ['status' => false, 'data' => [], 'error' => $response['response']];
        } catch (\Exception $e) {
            return ['status' => false, 'data' => [], 'error' => $e->getMessage()];
        }
    }

    /**
     * get bid suggestions for AUTO campaign type
     * @param $dbConnection
     * @param $credential
     * @param string $recommendationType
     * @param array $data
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getBidSuggestions($dbConnection, $credential, $recommendationType = 'NEW', $data = [], $params = [])
    {
        try {
            $responseData = $this->fetchThemeBasedBidSuggestions($dbConnection, $credential, $recommendationType, $data, $params);
            $suggestedBidByTargetingData = [];
            $defaultBidValue = [
                'targeting_expression_type' => '',
                'min_bid' => 0,
                'suggested_bid' => 0,
                'max_bid' => 0,
            ];
            $suggestedBidByTargetingGroupDefault = [
                [
                    'targeting_expression_type' => 'Close Match',
                    'min_bid' => 0,
                    'suggested_bid' => 0,
                    'max_bid' => 0,
                ],
                [
                    'targeting_expression_type' => 'Loose Match',
                    'min_bid' => 0,
                    'suggested_bid' => 0,
                    'max_bid' => 0,
                ],
                [
                    'targeting_expression_type' => 'Substitutes',
                    'min_bid' => 0,
                    'suggested_bid' => 0,
                    'max_bid' => 0,
                ],
                [
                    'targeting_expression_type' => 'Complements',
                    'min_bid' => 0,
                    'suggested_bid' => 0,
                    'max_bid' => 0,
                ]
            ];
            if ($responseData && $responseData['status']) {
                if(isset($responseData['response']['bidRecommendations'])) {
                    foreach ($responseData['response']['bidRecommendations'] as $bidData) {
                        $bidRecommendationsForTargetingExpressions = $bidData['bidRecommendationsForTargetingExpressions'];
                        foreach ($bidRecommendationsForTargetingExpressions as $bidsByTarget) {
                            if ($bidsByTarget['targetingExpression']) {
                                $targetingExpression = $bidsByTarget['targetingExpression']['type'];
                                $targetingExpressionLabel = AdvertisingCampaigns::getTargetingExpressionTypeLabel($targetingExpression);
                                $bidValues = ArrayHelper::getColumn($bidsByTarget['bidValues'], 'suggestedBid');
                                if ($bidValues) {
                                    $minBid = (isset($bidValues[0]) && !empty($bidValues[0])) ? $bidValues[0] : null;
                                    $suggestedBid = (isset($bidValues[1]) && !empty($bidValues[1])) ? $bidValues[1] : null;
                                    $maxBid = (isset($bidValues[2]) && !empty($bidValues[2])) ? $bidValues[2] : null;
                                    $suggestedBidByTargetingData[$targetingExpression] = [
                                        'targeting_expression_type' => $targetingExpressionLabel,
                                        'min_bid' => $minBid,
                                        'suggested_bid' => $suggestedBid,
                                        'max_bid' => $maxBid
                                    ];
                                }
                            }
                        }
                    }
                }
                $suggestedBidList = ArrayHelper::getColumn($suggestedBidByTargetingData, 'suggested_bid');
                $maxValueKey = ($suggestedBidList) ? array_search(max($suggestedBidList), $suggestedBidList) : null;
                $defaultBidData = (isset($suggestedBidByTargetingData[$maxValueKey])) ? $suggestedBidByTargetingData[$maxValueKey] : $defaultBidValue;
                $suggestedBidByTargetingGroup = array_values($suggestedBidByTargetingData);

                $data = [
                    'default_bid' => $defaultBidData,
                    'bids_by_targeting_group' => ($suggestedBidByTargetingGroup) ? $suggestedBidByTargetingGroup : $suggestedBidByTargetingGroupDefault
                ];
                return ['status' => true, 'data' => $data, 'error' => []];
            }
            return ['status' => false, 'data' => [], 'error' => $responseData['response']];
        } catch (\Exception $e) {
            return ['status' => false, 'data' => [], 'error' => $e->getMessage()];
        }
    }
    /**
     * get theme based Bid suggestions
     * @param $dbConnection
     * @param $credential
     * @param string $recommendationType NEW, EXISTING
     * @param array $data
     * @param array $params
     * @return array|mixed|null
     * @throws \yii\db\Exception
     */
    public function fetchThemeBasedBidSuggestions($dbConnection, $credential, $recommendationType = 'NEW', $data = [], $params = [])
    {
        try {
            $body = $this->getThemeBasedBidSuggestionOptions($data, $recommendationType);
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->getThemeBasedBidSuggestions($body);
            if ($response && $response['success']) {
                return ['status' => $response['success'], 'response' => Json::decode($response['response'], true)];
            }
            return ['status' => false, 'response' => Json::decode($response['response'], true)];
        } catch (\Exception $e) {
            return ['status' => false, 'response' => $e->getMessage()];
        }
    }

    /**
     * generate theme based bid suggestion options
     * @param $data
     * @param $recommendationType
     * @return array
     */
    protected function getThemeBasedBidSuggestionOptions($data, $recommendationType)
    {
        $targetingExpressions = [
            /*[
                'type' => 'ASIN_EXPANDED_FROM',
                'value' => 'B09J1MGGXR'
            ],*/
            [
                'type' => 'CLOSE_MATCH',
            ],
            [
                'type' => 'LOOSE_MATCH',
            ],
            [
                'type' => 'SUBSTITUTES',
            ],
            [
                'type' => 'COMPLEMENTS',
            ],
        ];
        $body = [
            'recommendationType' => ($recommendationType == 'NEW') ? NEW_RECOMMENDATION_TYPE : EXISTING_RECOMMENDATION_TYPE,
            'asins' => $data['asins'],
            'targetingExpressions' => $targetingExpressions,
            'bidding' => [
                'strategy' => $data['bidding_strategy']
            ]
        ];
        if(isset($data['top_of_search_placement']) && !empty($data['top_of_search_placement'])) {
            $body['bidding']['adjustments'][] = [
                'predicate' => 'PLACEMENT_TOP',
                'percentage' => $data['top_of_search_placement']
            ];
        }
        if(isset($data['product_pages_placement']) && !empty($data['product_pages_placement'])) {
            $body['bidding']['adjustments'][] = [
                'predicate' => 'PLACEMENT_PRODUCT_PAGE',
                'percentage' => $data['product_pages_placement']
            ];
        }
        return $body;
    }

    /**
     * get advertising portfolio list
     * @param $dbConnection
     * @param $credential
     * @param array $params
     * @return array|mixed|null
     * @throws \yii\db\Exception
     */
    public function getPortfolioList($dbConnection, $credential, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential);
            $response = $client->listPortfolios($params);
            if ($response && $response['success']) {
                return Json::decode($response['response'], true);
            }
            return [];
        } catch (\Exception $e) {
            return [];
        }
    }

    /**
     * get advertising portfolio list v3
     * @param $dbConnection
     * @param $credential
     * @param array $params
     * @return array|mixed|null
     * @throws \yii\db\Exception
     */
    public function getPortfolioListV3($dbConnection, $credential, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, '', '');
            $response = $client->listPortfoliosV3($params, 'create_portfolios');
            if ($response && $response['success']) {
                $responseData = (isset($response['response'])) ? Json::decode($response['response']) : [];
                if(!empty($responseData['portfolios'])) {
                    return $responseData['portfolios'];
                }
            }
            return [];
        } catch (\Exception $e) {
            return [];
        }
    }

    /**
     * create advertising portfolio
     * @param $dbConnection
     * @param $credential
     * @param array $params
     * @return array|mixed|null
     * @throws \yii\db\Exception
     */
    public function createPortfolio($dbConnection, $credential, $portfolioData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->createPortfolios($portfolioData, "create_portfolios");
            if ($response && $response['success']) {
                return Json::decode($response['response'], true);
            } else if(!$response['success'] && !empty($response['response'])) {
                return Json::decode($response['response'], true);
            }
            return [];
        } catch (\Exception $e) {
            return [];
        }
    }

    /**
     * update advertising portfolio
     * @param $dbConnection
     * @param $credential
     * @param array $params
     * @return array|mixed|null
     * @throws \yii\db\Exception
     */
    public function updatePortfolio($dbConnection, $credential, $portfolioData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->updatePortfolios($portfolioData, "create_portfolios");
            if ($response && $response['success']) {
                return Json::decode($response['response'], true);
            } else if(!$response['success'] && !empty($response['response'])) {
                return Json::decode($response['response'], true);
            }
            return [];
        } catch (\Exception $e) {
            return [];
        }
    }

    /**
     * create campaign (currently Sponsored Product supported)
     * @param $dbConnection
     * @param $credential
     * @param $campaignData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function createCampaign($dbConnection, $credential, $campaignData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->createCampaigns($campaignData, 'create_campaign');
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while creating advertising campaign.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * update campaign
     * @param $dbConnection
     * @param $credential
     * @param $campaignData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function updateCampaign($dbConnection, $credential, $campaignData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->updateCampaigns($campaignData, 'update_campaign');
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while updating advertising campaign.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * update brand campaign
     * @param $dbConnection
     * @param $credential
     * @param $campaignData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function updateBrandCampaign($dbConnection, $credential, $campaignData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->updateBrandCampaigns($campaignData, 'create_sb_campaign');
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while updating advertising brand campaign.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * update display campaign
     * @param $dbConnection
     * @param $credential
     * @param $campaignData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function updateDisplayCampaigns($dbConnection, $credential, $campaignData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->updateDisplayCampaigns($campaignData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while updating advertising display campaign.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * update adGroup
     * @param $dbConnection
     * @param $credential
     * @param $adGroupData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function updateAgGroup($dbConnection, $credential, $adGroupData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->updateAdGroups($adGroupData, 'create_ad_group');
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while creating advertising adGroup.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * Delete Campaign
     * @param $dbConnection
     * @param $credential
     * @param $campaignData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function deleteCampaign($dbConnection, $credential, $campaignData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->deleteCampaign($campaignData, 'delete_campaign');
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while deleting advertising campaign.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * create Ad Group
     * @param $dbConnection
     * @param $credential
     * @param $adGroupData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function createAdGroup($dbConnection, $credential, $adGroupData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->createAdGroups($adGroupData, 'create_ad_group');
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while creating advertising ad group.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * create product ad
     * @param $dbConnection
     * @param $credential
     * @param $productAdData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function createProductAd($dbConnection, $credential, $productAdData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->createProductAds($productAdData, 'create_product_ad');
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while creating advertising product ad.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * get campaign list
     * @param $dbConnection
     * @param $credential
     * @param $campaignData
     * @param array $params
     * @return array|mixed|null
     * @throws \yii\db\Exception
     */
    public function getCampaignList($dbConnection, $credential, $campaignData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            /*$campaignData = [
                "stateFilter" => [
                    'include' => ["ENABLED"]
                ],
                "maxResults" => 10
            ];*/
            $response = $client->listCampaigns($campaignData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while fetching advertising campaign.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * get campaign list SB
     * @param $dbConnection
     * @param $credential
     * @param $campaignData
     * @param array $params
     * @return array|mixed|null
     * @throws \yii\db\Exception
     */
    public function getSbCampaignList($dbConnection, $credential, $campaignData = [], $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            /*$campaignData = [
                "stateFilter" => [
                    'include' => ["ENABLED"]
                ],
                "maxResults" => 10
            ];*/
            $response = $client->listSbCampaigns($campaignData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while fetching advertising campaign.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * get campaign list SD
     * @param $dbConnection
     * @param $credential
     * @param $campaignData
     * @param array $params
     * @return array|mixed|null
     * @throws \yii\db\Exception
     */
    public function getDisplayCampaignList($dbConnection, $credential, $campaignData = [], $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            /*$campaignData = [
                "stateFilter" => [
                    'include' => ["ENABLED"]
                ],
                "maxResults" => 10
            ];*/
            $response = $client->listDisplayCampaigns($campaignData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            print_r($e->getMessage());die;
            $this->logHelperObj->errorLog('Something went wrong while fetching advertising display campaign.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * create campaign (currently Sponsored brand supported)
     * @param $dbConnection
     * @param $credential
     * @param $campaignData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function createBrandCampaign($dbConnection, $credential, $campaignData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->createBrandCampaigns($campaignData, 'create_sb_campaign');
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while creating advertising brand campaign.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * create Ad Group
     * @param $dbConnection
     * @param $credential
     * @param $adGroupData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function createBrandAdGroup($dbConnection, $credential, $adGroupData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->createBrandAdGroups($adGroupData, 'create_brand_ad_group');
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while creating advertising brand ad group.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * get adGroup List
     * @param $dbConnection
     * @param $credential
     * @param $adGroupData
     * @param array $params
     * @return array|mixed|null
     * @throws \yii\db\Exception
     */
    public function getAdGroupList($dbConnection, $credential, $adGroupData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->listAdGroups($adGroupData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while fetching advertising adGroups.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * get brand adGroup List
     * @param $dbConnection
     * @param $credential
     * @param $adGroupData
     * @param array $params
     * @return array|mixed|null
     * @throws \yii\db\Exception
     */
    public function getBrandAdGroupList($dbConnection, $credential, $adGroupData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->listBrandAdGroups($adGroupData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while fetching advertising brand adGroups.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * update brand adGroup
     * @param $dbConnection
     * @param $credential
     * @param $adGroupData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function updateBrandAdGroup($dbConnection, $credential, $adGroupData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->updateBrandAdGroups($adGroupData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while updating advertising brand adGroup.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * get brand adGroup List
     * @param $dbConnection
     * @param $credential
     * @param $adGroupData
     * @param array $params
     * @return array|mixed|null
     * @throws \yii\db\Exception
     */
    public function getDisplayAdGroupList($dbConnection, $credential, $adGroupData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->listDisplayAdGroups($adGroupData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while fetching advertising display adGroups.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * update display adGroup
     * @param $dbConnection
     * @param $credential
     * @param $adGroupData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function updateDisplayAdGroup($dbConnection, $credential, $adGroupData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->updateDisplayAdGroups($adGroupData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while updating advertising display adGroup.', "Error", $e->getCode(), $e);
            return ['response' => [], 'status' => false, 'error' => ['message' => $e->getMessage(), 'details' => $e->getTraceAsString()]];
        }
    }

    /**
     * List product Targets
     * @param $dbConnection
     * @param $credential
     * @param $targetsData
     * @param array $params
     * @return array|mixed|null
     * @throws \yii\db\Exception
     */
    public function getTargetsList($dbConnection, $credential, $targetsData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->listTargets($targetsData);
            if ($response && $response['success']) {
                return Json::decode($response['response'], true);
            }
            return [];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while fetching advertising targets.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * Create Targets
     * @param $dbConnection
     * @param $credential
     * @param $targetsData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function createTargets($dbConnection, $credential, $targetsData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->createTargets($targetsData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while creating advertising targets.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * Update Targets
     * @param $dbConnection
     * @param $credential
     * @param $targetsData
     * @param array $params
     * @return array|mixed|null
     * @throws \yii\db\Exception
     */
    public function updateTargets($dbConnection, $credential, $targetsData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->updateTargets($targetsData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while updating advertising targets.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * create keyword for advertising targeting
     * @param $dbConnection
     * @param $credential
     * @param $keywordData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function createKeyword($dbConnection, $credential, $keywordData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->createBiddableKeywords($keywordData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            return ['response' => null, 'status' => false, 'error' => null];
        }
    }

    /**
     * update keyword
     * @param $dbConnection
     * @param $credential
     * @param $keywordData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function updateKeyword($dbConnection, $credential, $keywordData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->updateBiddableKeywords($keywordData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while creating advertising keyword targets.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * get keyword list
     * @param $dbConnection
     * @param $credential
     * @param $keywordData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getKeywordList($dbConnection, $credential, $keywordData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->listBiddableKeywords($keywordData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while fetching advertising keyword targets.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * get keyword list
     * @param $dbConnection
     * @param $credential
     * @param $keywordData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getBrandKeywordList($dbConnection, $credential, $keywordData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->listBiddableBrandKeywords($keywordData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while fetching advertising brand keyword targets.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * update brand keyword
     * @param $dbConnection
     * @param $credential
     * @param $keywordData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function updateBrandKeyword($dbConnection, $credential, $keywordData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->updateBiddableBrandKeywords($keywordData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while updating advertising brand keyword targets.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * delete keyword
     * @param $dbConnection
     * @param $credential
     * @param $keywordData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function deleteKeyword($dbConnection, $credential, $keywordData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->deleteBiddableKeywords($keywordData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while deleting advertising keyword targets.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * create negative keywords
     * @param $dbConnection
     * @param $credential
     * @param $keywordData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function createNegativeKeyword($dbConnection, $credential, $keywordData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->createNegativeKeywords($keywordData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while creating advertising negative keywords.', "Error", $e->getCode(), $e);
            return ['response' => null, 'status' => false, 'error' => null];
        }
    }

    /**
     * create negative targets (product or brand)
     * @param $dbConnection
     * @param $credential
     * @param $targetData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function createNegativeTargets($dbConnection, $credential, $targetData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->createNegativeTargets($targetData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while creating advertising negative targets.', "Error", $e->getCode(), $e);
            return ['response' => null, 'status' => false, 'error' => null];
        }
    }

    /**
     * @param $dbConnection
     * @param $credential
     * @param $targetData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function deleteNegativeTargets($dbConnection, $credential, $targetData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->deleteNegativeTargets($targetData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while deleting advertising negative targets.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * delete targeting
     * @param $dbConnection
     * @param $credential
     * @param $targetData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function deleteTargets($dbConnection, $credential, $targetData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->deleteTargets($targetData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while deleting advertising targets.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * Get profile list
     * @param $dbConnection
     * @param $credential
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getProfileList($dbConnection, $credential, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential);
            $response = $client->listProfiles();
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while fetching advertising keyword targets.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * request campaign list export
     * @param $dbConnection
     * @param $credential
     * @param $requestData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function requestCampaignListExport($dbConnection, $credential, $requestData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->requestCampaignExport($requestData, 'request_campaigns_export');
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while requesting campaign export.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * get requested export data
     * @param $dbConnection
     * @param $credential
     * @param $exportId
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getCampaignListExport($dbConnection, $credential, $exportId, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->getExport($exportId, $params, 'request_campaigns_export');
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                if (isset($data['url']) && !empty($data['url'])) {
                    $urlData = file_get_contents($data['url']);
                    $data["url_data"] = gzdecode($urlData);
                }
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            $this->logHelperObj->errorLog('Something went wrong while fetching export using export id.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * get/create advertising Client obj.
     * @param Connection $dbConnection DB connection object
     * @param array $credential user's advertising credentials
     * @param string $apiType
     * @param string $apiVersion
     * @param bool $isSandBox
     * @return Client
     * @throws \Exception
     */
    protected function getClient($dbConnection, $credential, $apiType = "", $apiVersion = "v2", $isSandBox = false)
    {
        $credentialDetails = Json::decode($credential['credential_details'], true);
        $clientId = $credentialDetails['client_id'];
        $clientSecret = $credentialDetails['client_secret'];
        $region = $credentialDetails['region'];
        $accessToken = $this->getAccessToken($dbConnection, $credential);
        $config = [
            "clientId" => $clientId,
            "clientSecret" => $clientSecret,
            "accessToken" => $accessToken,
            "region" => $region,
            "apiType" => $apiType,
            "apiVersion" => $apiVersion,
            "sandbox" => $isSandBox,
        ];
        $client = new Client($config);
        $client->profileId = $credentialDetails['profile_id'];
        return $client;
    }

    /**
     * Get stores assets list
     * @param $dbConnection
     * @param $credential
     * @param $requestData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getBrandsList($dbConnection, $credential, $requestData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->getBrands($requestData);
            $brandList = [];
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                if(!empty($data)) {
                    foreach ($data as $item) {
                        $brandList[] = [
                            'brand_id' => $item['brandId'],
                            'brand_entity_id' => $item['brandEntityId'],
                            'brand_registry_name' => $item['brandRegistryName']
                        ];
                    }
                }
                return ['data' => $brandList, 'status' => true, 'error' => null];
            }
            return ['data' => [], 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            return [];
        }
    }

    /**
     * Create stores assets
     * @param $dbConnection
     * @param $credential
     * @param $requestData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function createStoresAssets($dbConnection, $credential, $requestData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->createStoresAssets($requestData);
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['data' => $data, 'status' => true, 'error' => null];
            }
            return ['data' => [], 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            print_r($e->getMessage());die;
            return ['data' => [], 'status' => false, 'error' => null];
        }
    }

    /**
     * Get AdGroup List
     * @param $dbConnection
     * @param $credential
     * @param array $data
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getAdGroupData($dbConnection, $credential, $data = [], $params = [])
    {
        try {
            // fetch AdGroup List
            $campaignIds = (isset($data['campaign_Ids']) && !empty($data['campaign_Ids'])) ? $data['campaign_Ids'] : [];
            if (empty($campaignIds)) {
                return ['status' => false, 'data' => [], 'error' => ['message' => 'Please provide campaign list.']];
            }
            $body = [
                'campaignIdFilter' => [
                    'include' => $campaignIds
                ],
                /*'stateFilter' => [
                    'include' => [
                        'ENABLED'
                    ]
                ]*/
            ];
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->getAdGroupList($body);
            $adGroupData = $resData = [];
            $responseData = (isset($response['response'])) ? Json::decode($response['response']) : [];
            if ($response && $response['success']) {
                $campaignList = AllCampaignList::find()->select(['id','campaign_id','campaign_name','ad_type as campaign_type'])
                    ->andWhere(['IN', 'campaign_id', $campaignIds])->asArray()->all();
                if(isset($responseData['adGroups'])) {
                    foreach ($responseData['adGroups'] as $adGroupItem) {
                        $adGroupData[$adGroupItem['campaignId']][] = [
                            'ad_group_id' => $adGroupItem['adGroupId'],
                            'campaign_id' => $adGroupItem['campaignId'],
                            'default_bid' => $adGroupItem['defaultBid'],
                            'name' => $adGroupItem['name'],
                            'state' => $adGroupItem['state'],
                        ];
                    }
                }
                if(!empty($campaignList)) {
                    foreach ($campaignList as $campaignItem) {
                        $campaignItem['ad_group_list'] = isset($adGroupData[$campaignItem['campaign_id']]) ? $adGroupData[$campaignItem['campaign_id']] : [];
                        if(!empty($campaignItem['ad_group_list'])) {
                            $resData[] = $campaignItem;
                        }
                    }
                }
                return ['status' => true, 'data' => $resData, 'error' => []];
            }
            return ['status' => false, 'data' => [], 'error' => $response['response']];
        } catch (\Exception $e) {
            return ['status' => false, 'data' => [], 'error' => $e->getMessage()];
        }
    }

    /**
     * get negative targeting brand suggestion list
     * @param $dbConnection
     * @param $credential
     * @param array $data
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getNegativeTargetingBrandSuggestions($dbConnection, $credential, $data = [], $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->getNegativeTargetBrandSuggestions($data);
            $brandData = [];
            $responseData = (isset($response['response'])) ? Json::decode($response['response']) : [];
            if ($response && $response['success']) {
                if(isset($responseData)) {
                    foreach ($responseData as $brandItem) {
                        $brandData[] = [
                            'name' => $brandItem['name'],
                            'id' => $brandItem['id'],
                        ];
                    }
                }
                return ['status' => true, 'data' => $brandData, 'error' => []];
            }
            return ['status' => false, 'data' => [], 'error' => $response['response']];
        } catch (\Exception $e) {
            return ['status' => false, 'data' => [], 'error' => $e->getMessage()];
        }
    }

    /**
     * get negative targeting brand search list
     * @param $dbConnection
     * @param $credential
     * @param array $data
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getNegativeTargetingBrandSearch($dbConnection, $credential, $data = [], $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->getNegativeTargetBrandSearch($data);
            $brandData = [];
            $responseData = (isset($response['response'])) ? Json::decode($response['response']) : [];
            if ($response && $response['success']) {
                if(isset($responseData)) {
                    foreach ($responseData as $brandItem) {
                        $brandData[] = [
                            'name' => $brandItem['name'],
                            'id' => $brandItem['id'],
                        ];
                    }
                }
                return ['status' => true, 'data' => $brandData, 'error' => []];
            }
            return ['status' => false, 'data' => [], 'error' => $response['response']];
        } catch (\Exception $e) {
            return ['status' => false, 'data' => [], 'error' => $e->getMessage()];
        }
    }

    /**
     * get targeting categories list
     * @param $dbConnection
     * @param $credential
     * @param array $data
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getTargetingCategoriesList($dbConnection, $credential, $data = [], $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "sp", "");
            $response = $client->getTargetingCategoriesList($data);
            $categoryData = $categoryList = [];
            $responseData = (isset($response['response'])) ? Json::decode($response['response']) : [];
            if ($response && $response['success']) {
                if(isset($responseData['CategoryTree'])) {
                    $categoryTreeData = (isset($responseData['CategoryTree'])) ? Json::decode($responseData['CategoryTree']) : [];
                    foreach ($categoryTreeData as $categoryTreeDataItem) {
                        $categoryData = [];
                        $mainCategoryId = $categoryTreeDataItem['id'];
                        $mainCategoryName = $categoryTreeDataItem['na'];
                        $subCategory1List = isset($categoryTreeDataItem['ch']) ? $categoryTreeDataItem['ch'] : [];
                        $subCategory1Data = [];
                        foreach ($subCategory1List as $subCategory1Item) {
                            $subCategory1Id = $subCategory1Item['id'];
                            $subCategory1Name = $subCategory1Item['na'];
                            $subCategory2List = isset($subCategory1Item['ch']) ? $subCategory1Item['ch'] : [];
                            $subCategory2Data = [];
                            foreach ($subCategory2List as $subCategory2Item) {
                                $subCategory2Id = $subCategory2Item['id'];
                                $subCategory2Name = $subCategory2Item['na'];
                                $subCategory3List = isset($subCategory2Item['ch']) ? $subCategory2Item['ch'] : [];
                                $subCategory3Data = [];
                                foreach ($subCategory3List as $subCategory3Item) {
                                    $subCategory3Id = $subCategory3Item['id'];
                                    $subCategory3Name = $subCategory3Item['na'];
                                    $subCategory3Data[] = [
                                        'id' => $subCategory3Id,
                                        'name' => $subCategory3Name
                                    ];
                                }
                                $subCategory2Data[] = [
                                    'id' => $subCategory2Id,
                                    'name' => $subCategory2Name,
                                    'sub_category3' => $subCategory3Data
                                ];
                            }
                            $subCategory1Data[] = [
                                'id' => $subCategory1Id,
                                'name' => $subCategory1Name,
                                'sub_category2' => $subCategory2Data
                            ];
                        }
                        $categoryData = [
                            'id' => $mainCategoryId,
                            'name' => $mainCategoryName,
                            'sub_category1' => $subCategory1Data
                        ];
                        $categoryList[] = $categoryData;
                    }
                }
                return ['status' => true, 'data' => $categoryList, 'error' => []];
            }
            return ['status' => false, 'data' => [], 'error' => $response['response']];
        } catch (\Exception $e) {
            return ['status' => false, 'data' => [], 'error' => $e->getMessage()];
        }
    }

    /**
     * get brand targeting list
     * @param $dbConnection
     * @param $credential
     * @param $keywordData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getBrandTargetingList($dbConnection, $credential, $keywordData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->getBrandTargetingList($keywordData);
            print_r($response);die;
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            print_r($e->getMessage());die;
            $this->logHelperObj->errorLog('Something went wrong while fetching advertising brand keyword targets.', "Error", $e->getCode(), $e);
            return [];
        }
    }

    /**
     * get display targeting list
     * @param $dbConnection
     * @param $credential
     * @param $keywordData
     * @param array $params
     * @return array
     * @throws \yii\db\Exception
     */
    public function getDisplayTargetingList($dbConnection, $credential, $keywordData, $params = [])
    {
        try {
            $client = $this->getClient($dbConnection, $credential, "", "");
            $response = $client->getDisplayTargetingList($keywordData);
            print_r($response);die;
            if ($response && $response['success']) {
                $data = Json::decode($response['response'], true);
                return ['response' => $data, 'status' => true, 'error' => null];
            }
            return ['response' => $response, 'status' => false, 'error' => null];
        } catch (\Exception $e) {
            print_r($e->getMessage());die;
            $this->logHelperObj->errorLog('Something went wrong while fetching advertising brand keyword targets.', "Error", $e->getCode(), $e);
            return [];
        }
    }


}