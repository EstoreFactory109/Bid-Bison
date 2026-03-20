<?php

namespace app\modules\advertising\commands;


use app\components\ClimateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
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
class KeywordTargetingController extends Controller
{
    public $climateObj, $logHelperObj, $amazonAdvertisingObj, $dbHelperObj;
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
     * create keyword
     * @param null $id
     */
    public function actionCreateKeyword($id = null)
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

                        $userCredentials = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type group by marketplace_id ', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE])->queryAll();
                        if(!empty($userCredentials)) {
                            foreach ($userCredentials as $userCredential) {
                                $marketplaceId = $userCredential['marketplace_id'];
                                $checkKeywordData = $dbConnection->createCommand("SELECT * FROM `keyword_targeting_history` WHERE is_unique = 0 AND status = 0 AND advertising_type = 'SPONSORED_PRODUCTS' AND marketplace_id = '{$marketplaceId}' ")->queryAll();
                                if ($checkKeywordData) {
                                    foreach ($checkKeywordData as $checkKeyword) {
                                        $keywordRowId = $checkKeyword['id'];
                                        $adGroupId = $checkKeyword['ad_group_id'];
                                        $keywordText = $checkKeyword['keyword_text'];
                                        $matchType = $checkKeyword['match_type'];
                                        $checkKeywordRow = $dbConnection->createCommand("SELECT id FROM `keyword_targeting_history` 
                                        WHERE id != {$keywordRowId} AND ad_group_id = '{$adGroupId}' AND keyword_text = '{$keywordText}'
                                        AND match_type = '{$matchType}' AND status = 1 AND advertising_type = 'SPONSORED_PRODUCTS' AND marketplace_id = '{$marketplaceId}' ")->queryScalar();
                                        if(empty($checkKeywordRow)) {
                                            $dbConnection->createCommand()->update('keyword_targeting_history', ['is_unique' => 1], ['id' => $keywordRowId])->execute();
                                        }
                                    }
                                }

                                $keywordList = $dbConnection->createCommand("SELECT id, 
                                campaign_id, ad_group_id, keyword_text, match_type, bid, state 
                                FROM `keyword_targeting_history` WHERE is_unique = 1 AND status = 0 AND advertising_type = 'SPONSORED_PRODUCTS' AND marketplace_id = '{$marketplaceId}' ")->queryAll();
                                if(!empty($keywordList)) {
                                    foreach ($keywordList as $keywordItem) {
                                        $manualKeywordTargetingData = [];
                                        $keywordItemRowId = $keywordItem['id'];
                                        $manualKeywordTargetingData[] = [
                                            'campaignId' => $keywordItem['campaign_id'],
                                            'matchType' => $keywordItem['match_type'],
                                            'state' => $keywordItem['state'],
                                            'bid' => (float)$keywordItem['bid'],
                                            'adGroupId' => $keywordItem['ad_group_id'],
                                            'keywordText' => $keywordItem['keyword_text'],
                                        ];
                                        $keywordTargetingRequestBody = ["keywords" => $manualKeywordTargetingData];
                                        $keywordTargetingResponse = $this->amazonAdvertisingObj->createKeyword($dbConnection, $userCredential, $keywordTargetingRequestBody);
                                        //print_r($keywordTargetingResponse);
                                        $keywordTargetingResponseSuccessData = (isset($keywordTargetingResponse['response']['keywords']['success']) && !empty($keywordTargetingResponse['response']['keywords']['success'])) ? $keywordTargetingResponse['response']['keywords']['success'] : [];
                                        if(!empty($keywordTargetingResponseSuccessData)) {
                                            foreach ($keywordTargetingResponseSuccessData as $keywordTargetingResponseSuccessItem) {
                                                if(!empty($keywordTargetingResponseSuccessItem['keyword'])) {
                                                    $keywordId = isset($keywordTargetingResponseSuccessItem['keyword']['keywordId']) ? $keywordTargetingResponseSuccessItem['keyword']['keywordId'] : null;
                                                    $dbConnection->createCommand()->update('keyword_targeting_history',
                                                        ['keyword_id' => $keywordId, 'status' => 1], ['id' => $keywordItemRowId])->execute();
                                                }
                                            }
                                        }
                                        $keywordTargetingResponseErrorData = (isset($keywordTargetingResponse['response']['keywords']['error'][0]) && !empty($keywordTargetingResponse['response']['keywords']['error'][0])) ? $keywordTargetingResponse['response']['keywords']['error'][0] : [];
                                        if(!empty($keywordTargetingResponseErrorData['errors'])) {
                                            foreach ($keywordTargetingResponseErrorData['errors'] as $keywordTargetingResponseErrorDataItem) {
                                                $errorType = isset($keywordTargetingResponseErrorDataItem['errorType']) ? $keywordTargetingResponseErrorDataItem['errorType'] : null;
                                                $errorMsg = isset($keywordTargetingResponseErrorDataItem['errorValue'][$errorType]['message']) ? $keywordTargetingResponseErrorDataItem['errorValue'][$errorType]['message'] : null;
                                                $dbConnection->createCommand()->update('keyword_targeting_history',
                                                    ['note' => $errorMsg, 'status' => 2], ['id' => $keywordItemRowId])->execute();

                                            }
                                        }
                                    }
                                }
                            }
                        }

                        $dbConnection->close();
                    }
                } catch (\Exception $e) {
                    $this->climateObj->climate()->red($e->getMessage());
                    $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising campaign keyword', 'Error', $e->getCode(), $e);
                }
            }
        } catch (\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $this->logHelperObj->adminSystemLog(null, 'Something went wrong while create advertising campaign keyword', 'Error', $e->getCode(), $e);
        }
    }

    /**
     * create negative keywords
     * @param null $id
     */
    public function actionCreateNegativeKeyword($id = null)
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

                        $userCredentials = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type group by marketplace_id ', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE])->queryAll();
                        if(!empty($userCredentials)) {
                            foreach ($userCredentials as $userCredential) {
                                $marketplaceId = $userCredential['marketplace_id'];
                                $checkNegativeKeywordData = $dbConnection->createCommand("SELECT * FROM `negative_keyword_targeting_history` WHERE is_unique = 0 AND status = 0 AND advertising_type = 'SPONSORED_PRODUCTS' AND marketplace_id = '{$marketplaceId}' ")->queryAll();
                                if ($checkNegativeKeywordData) {
                                    foreach ($checkNegativeKeywordData as $checkNegativeKeyword) {
                                        $keywordRowId = $checkNegativeKeyword['id'];
                                        $campaignId = $checkNegativeKeyword['ad_group_id'];
                                        $adGroupId = $checkNegativeKeyword['ad_group_id'];
                                        $keywordText = $checkNegativeKeyword['keyword_text'];
                                        $matchType = $checkNegativeKeyword['match_type'];
                                        $checkKeywordRow = $dbConnection->createCommand("SELECT id FROM `keyword_targeting_history` 
                                        WHERE id != {$keywordRowId} AND campaign_id = '{$campaignId}' AND ad_group_id = '{$adGroupId}' AND keyword_text = '{$keywordText}'
                                        AND match_type = '{$matchType}' AND status != 0 AND advertising_type = 'SPONSORED_PRODUCTS' AND marketplace_id = '{$marketplaceId}' ")->queryScalar();
                                        if(empty($checkKeywordRow)) {
                                            $dbConnection->createCommand()->update('negative_keyword_targeting_history', ['is_unique' => 1], ['id' => $keywordRowId])->execute();
                                        } else if(!empty($checkKeywordRow)) {
                                            $dbConnection->createCommand()->update('negative_keyword_targeting_history', ['status' => 3], ['id' => $keywordRowId])->execute(); // duplicate keyword status
                                        }
                                    }
                                }

                                $negativeKeywordList = $dbConnection->createCommand("SELECT id,
                                campaign_id, ad_group_id, keyword_text, match_type, state 
                                FROM `negative_keyword_targeting_history` WHERE is_unique = 1 AND status = 0 AND advertising_type = 'SPONSORED_PRODUCTS' AND marketplace_id = '{$marketplaceId}' ")->queryAll();
                                if(!empty($negativeKeywordList)) {
                                    foreach ($negativeKeywordList as $negativeKeywordItem) {
                                        $negativeKeywordRowId = $negativeKeywordItem['id'];
                                        $manualNegativeKeywordTargetingData = [];
                                        $manualNegativeKeywordTargetingData[] = [
                                            'campaignId' => $negativeKeywordItem['campaign_id'],
                                            'adGroupId' => $negativeKeywordItem['ad_group_id'],
                                            'matchType' => $negativeKeywordItem['match_type'],
                                            'keywordText' => $negativeKeywordItem['keyword_text'],
                                            'state' => $negativeKeywordItem['state'],
                                        ];
                                        $negativeKeywordTargetingRequestBody = ["negativeKeywords" => $manualNegativeKeywordTargetingData];
                                        $negativeKeywordTargetingResponse = $this->amazonAdvertisingObj->createNegativeKeyword($dbConnection, $userCredential, $negativeKeywordTargetingRequestBody);
                                        //print_r($negativeKeywordTargetingResponse);
                                        $negativeKeywordTargetingResponseSuccessData = (isset($negativeKeywordTargetingResponse['response']['negativeKeywords']['success']) && !empty($negativeKeywordTargetingResponse['response']['negativeKeywords']['success'])) ? $negativeKeywordTargetingResponse['response']['negativeKeywords']['success'] : [];
                                        if(!empty($negativeKeywordTargetingResponseSuccessData)) {
                                            foreach ($negativeKeywordTargetingResponseSuccessData as $negativeKeywordTargetingResponseSuccessItem) {
                                                $negativeKeywordId = $negativeKeywordTargetingResponseSuccessItem['negativeKeywordId'];
                                                $dbConnection->createCommand()->update('negative_keyword_targeting_history',
                                                    ['keyword_id' => $negativeKeywordId, 'status' => 1], ['id' => $negativeKeywordRowId])->execute();
                                            }
                                        }
                                        $negativeKeywordTargetingResponseErrorData = (isset($negativeKeywordTargetingResponse['response']['negativeKeywords']['error'][0]) && !empty($negativeKeywordTargetingResponse['response']['negativeKeywords']['error'][0])) ? $negativeKeywordTargetingResponse['response']['negativeKeywords']['error'][0] : [];
                                        if(!empty($negativeKeywordTargetingResponseErrorData['errors'])) {
                                            foreach ($negativeKeywordTargetingResponseErrorData['errors'] as $negativeKeywordTargetingResponseErrorDataItem) {
                                                $errorType = isset($negativeKeywordTargetingResponseErrorDataItem['errorType']) ? $negativeKeywordTargetingResponseErrorDataItem['errorType'] : null;
                                                $errorMsg = isset($negativeKeywordTargetingResponseErrorDataItem['errorValue'][$errorType]['message']) ? $negativeKeywordTargetingResponseErrorDataItem['errorValue'][$errorType]['message'] : null;
                                                $dbConnection->createCommand()->update('negative_keyword_targeting_history',
                                                    ['note' => $errorMsg, 'status' => 2], ['id' => $negativeKeywordRowId])->execute();

                                            }
                                        }
                                    }
                                }
                            }
                        }

                        $dbConnection->close();
                    }
                } catch (\Exception $e) {
                    $this->climateObj->climate()->red($e->getMessage());
                    $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while create advertising campaign negative keyword', 'Error', $e->getCode(), $e);
                }
            }
        } catch (\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $this->logHelperObj->adminSystemLog(null, 'Something went wrong while create advertising campaign negative keyword', 'Error', $e->getCode(), $e);
        }
    }


}