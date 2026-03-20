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
use app\modules\advertising\models\SpKeywordsReport;
use app\modules\advertising\models\SpKeywordsReportSearch;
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
class KeywordController extends Controller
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

    public function actionIndex()
    {
        try {
            SpKeywordsReport::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = Yii::$app->request->queryParams;
            $latestData = SpKeywordsReport::find()->select(['report_date'])->orderBy(['report_date' => SORT_DESC])->asArray()->one();
            $params = array_merge($params, $latestData);
            $searchModel = new SpKeywordsReportSearch();
            $dataProvider = $searchModel->search(['SpKeywordsReportSearch' => $params]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $data['records'] = $dataProvider->getModels();
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $result =  $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

}
