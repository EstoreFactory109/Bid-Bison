<?php

namespace app\modules\advertising\controllers;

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
use app\modules\advertising\models\KeywordTargetingFilter;
use app\modules\advertising\models\SpSearchTermReport;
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
class KeywordTargetingController extends Controller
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
     * Get Search Term List API
     * @return array
     */
    public function actionGetSearchTermList()
    {
        try {
            AllCampaignList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            SpSearchTermReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if(!empty($post)) {
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $keywordTargetingFilter = new KeywordTargetingFilter();
                $keywordTargetingFilter->load(['KeywordTargetingFilter' => $post]);
                $data = $keywordTargetingFilter->getKeywordSearchTermData($loggedUser);
                $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Create keywords in campaigns
     * @return array
     */
    public function actionCreateKeywords()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if(!empty($post)) {
                $marketplaceId = isset($post['marketplace_id']) ? $post['marketplace_id'] : null;
                $advertisingType = isset($post['advertising_type']) ? $post['advertising_type'] : null;
                $keywords = isset($post['keywords']) ? $post['keywords'] : [];
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                $dbConnection->open();
                if(!empty($keywords)) {
                    $dataColumns = array_keys($keywords[0]);
                    $dataColumns = array_merge($dataColumns, ['created_at', 'updated_at']);
                    $dataValues = [];
                    foreach ($keywords as $reValue) {
                        $reValue['created_at'] = time();
                        $reValue['updated_at'] = time();
                        $dataValues [] = array_values($reValue);
                    }
                    $dbConnection->createCommand()->batchInsert('keyword_targeting_history', $dataColumns, $dataValues)->execute();
                    $userId = $loggedUser['id'];
                    $this->consoleRunner->run("advertising/keyword-targeting/create-keyword {$userId} ");
                    $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Create keywords.');
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "Keywords data not found.");
                }
                $dbConnection->close();
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Create negative keywords in campaigns
     * @return array
     */
    public function actionCreateNegativeKeywords()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if(!empty($post)) {
                $negativeKeywords = isset($post['negative_keywords']) ? $post['negative_keywords'] : [];
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                $dbConnection->open();
                if(!empty($negativeKeywords)) {
                    $dataColumns = array_keys($negativeKeywords[0]);
                    $dataColumns = array_merge($dataColumns, ['created_at', 'updated_at']);
                    $dataValues = [];
                    foreach ($negativeKeywords as $reValue) {
                        $reValue['created_at'] = time();
                        $reValue['updated_at'] = time();
                        $dataValues [] = array_values($reValue);
                    }
                    $dbConnection->createCommand()->batchInsert('negative_keyword_targeting_history', $dataColumns, $dataValues)->execute();
                    $userId = $loggedUser['id'];
                    $this->consoleRunner->run("advertising/keyword-targeting/create-negative-keyword {$userId} ");
                    $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Create negative keywords.');
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "Negative keywords data not found.");
                }
                $dbConnection->close();
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

}
