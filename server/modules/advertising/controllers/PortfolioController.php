<?php

namespace app\modules\advertising\controllers;

use app\components\CommonHelper;
use app\components\ConsoleRunner;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\response\ApiResponse;
use app\components\SpApiHelper;
use app\models\UserCredentials;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingHelper;
use app\modules\advertising\models\AllCampaignList;
use app\modules\advertising\models\Portfolio;
use app\modules\advertising\models\SpAdvertisedProductReport;
use app\modules\advertising\models\SpAdvertisedProductReportSearch;
use app\modules\advertising\models\SpKeywordsReport;
use app\modules\advertising\models\SpKeywordsReportSearch;
use Yii;
use yii\data\ArrayDataProvider;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;
use yii\rest\Controller;

/**
 * Class CampaignsController
 * @package app\modules\advertising\controllers
 */
class PortfolioController extends Controller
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
     * get all portfolio list API
     * @return array
     */
    public function actionGetAllPortfolios()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
            if ($marketplaceId) {
                $page = (isset($post['page'])) ? $post['page'] - 1 : 0;
                $perPage = (isset($post['per-page'])) ? $post['per-page'] : null;
                $search = isset($post['search']) ? $post['search'] : null;
                $startDate = (isset($post['start_date'])) ? $post['start_date'] : null;
                $endDate = (isset($post['end_date'])) ? $post['end_date'] : null;
                $orderKey = isset($post['order_column']) ? $post['order_column'] : null;
                $orderValue = isset($post['order_value']) ? $post['order_value'] : null;
                $orderValue = ($orderValue == 'SORT_ASC') ? SORT_ASC : SORT_DESC;
                $metricFilter = isset($post['metric_filter']) ? $post['metric_filter'] : [];
                $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                $dbConnection->open();
                $portfolioModel = (new Portfolio());
                $portfolioModel->load(['Portfolio' => $post]);
                $userCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryOne();
                if ($userCredential) {
                    $allPortfolioData = $this->amazonAdvertisingObj->getPortfolioListV3($dbConnection, $userCredential);
                    $allPortfolio = $portfolioModel->getPortfolioCampaignData($dbConnection);
                    $portfolioData = $portfolioAllData = [];
                    if(!empty($allPortfolioData)) {
                        foreach ($allPortfolioData as $item) {
                            $portfolioId = $item['portfolioId'];
                            $item['budget_amount'] = isset($item['budget']['amount']) ? $item['budget']['amount'] : 0;
                            $item['budget_start_date'] = isset($item['budget']['startDate']) ? $item['budget']['startDate'] : null;
                            $item['budget_end_date'] = isset($item['budget']['endDate']) ? $item['budget']['endDate'] : null;
                            $campaignData = isset($allPortfolio[$portfolioId]) ? $allPortfolio[$portfolioId] : [];
                            if(!empty($campaignData)) {
                                $portfolioData[] = array_merge($item, $campaignData);
                            } else {
                                $portfolioData[] = array_merge($item, [
                                    'impressions' => 0,
                                    'clicks' => 0,
                                    'spend' => 0,
                                    'sales14d' => 0,
                                    'ACos' => 0,
                                    'RoAS' => 0,
                                    'RoAS_per' => 0,
                                    'SPC' => 0,
                                    'CPC' => 0,
                                    'CPM' => 0,
                                    'SPM' => 0,
                                    'CTR' => 0,
                                ]);
                            }
                        }
                    }
                    if(!empty($search)) {
                        $portfolioData = array_filter($portfolioData, function ($item) use ($search) {
                            return (isset($item['name']) && stripos(strtolower($item['name']), strtolower($search)) !== false);
                        });
                    }
                    if(!empty($portfolioData) && !empty($metricFilter)) {
                        foreach ($portfolioData as $portfolioItem) {
                            foreach ($metricFilter as $metricFilterItem) {
                                if(!empty($metricFilterItem['attribute']) && !empty($metricFilterItem['operator'])) {
                                    $keyValue = (!empty($portfolioItem[$metricFilterItem['attribute']])) ? $portfolioItem[$metricFilterItem['attribute']] : 0;
                                    if($metricFilterItem['operator'] == '=') {
                                        $metricFilterItem['operator'] = '==';
                                    }
                                    $condition = $keyValue.' '.$metricFilterItem['operator'].' '.$metricFilterItem['value'];
                                    if (eval("return $condition;")) {
                                        $portfolioAllData[] = $portfolioItem;
                                    }
                                }
                            }
                        }
                    } else {
                        $portfolioAllData = $portfolioData;
                    }

                    $budgetAmount = round(array_sum(array_column($portfolioAllData, 'budget_amount')), 2);
                    $impressions = round(array_sum(array_column($portfolioAllData, 'impressions')), 2);
                    $clicks = round(array_sum(array_column($portfolioAllData, 'clicks')), 2);
                    $CTR = ($impressions > 0) ? round((($clicks / $impressions))*100, 2) : 0;
                    $spend = round(array_sum(array_column($portfolioAllData, 'cost')), 2);
                    $CPC = ($clicks > 0) ? round($spend / $clicks, 2) : 0;
                    $sales = round(array_sum(array_column($portfolioAllData, 'sales14d')), 2);
                    $ACoS = ($sales > 0) ? round((($spend / $sales) * 100), 2) : 0;
                    $RoAS = ($spend > 0) ? round((($sales / $spend)), 2) : 0;
                    $RoASPer = ($spend > 0) ? round((($sales / $spend))*100, 2) : 0;
                    $SPC = ($clicks > 0) ? round((($sales / $clicks)), 2) : 0;
                    $CPM = ($impressions > 0) ? round((($spend / $impressions)*1000), 2) : 0;
                    $SPM = ($impressions > 0) ? round((($sales / $impressions)*1000), 2) : 0;
                    $sumOfColumnData = [
                        'budget_amount' => $budgetAmount,
                        'impressions' => $impressions,
                        'clicks' => $clicks,
                        'CTR' => $CTR,
                        'spend' => $spend,
                        'CPC' => $CPC,
                        'sales' => $sales,
                        'ACoS' => $ACoS,
                        'RoAS' => $RoAS,
                        'RoAS_per' => $RoASPer,
                        'SPC' => $SPC,
                        'CPM' => $CPM,
                        'SPM' => $SPM,
                    ];

                    $dataProvider = new ArrayDataProvider([
                        'allModels' => $portfolioAllData,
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
                    $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, $perPage];
                    $dataProvider->pagination->setPage($page);
                    $productData = array_values($dataProvider->getModels());
                    $data['records'] = $productData;
                    $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
                    $data['sum_of_column_data'] = $sumOfColumnData;
                    $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Advertising Portfolio data found.', $data);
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
     * Create portfolio API
     * @return array
     */
    public function actionCreatePortfolio()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if(!empty($post)) {
                $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
                if ($marketplaceId) {
                    $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                    $dbConnection->open();
                    $userCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryOne();
                    if ($userCredential) {
                        $portfolioData['name'] = $post['name'];
                        $portfolioData['state'] = $post['state'];
                        if(isset($post['amount'])) {
                            $portfolioData['budget']['amount'] = (float)$post['amount'];
                        }
                        if(isset($post['start_date'])) {
                            $portfolioData['budget']['startDate'] = $post['start_date'];
                        }
                        if(isset($post['end_date'])) {
                            $portfolioData['budget']['endDate'] = $post['end_date'];
                        }
                        if(isset($post['currency_code'])) {
                            $portfolioData['budget']['currencyCode'] = $post['currency_code'];
                        }
                        if(isset($post['policy'])) {
                            $portfolioData['budget']['policy'] = $post['policy'];
                        }
                        $portfolioInsertData = ['portfolios' => [$portfolioData]];
                        $portfolioResponse = $this->amazonAdvertisingObj->createPortfolio($dbConnection, $userCredential, $portfolioInsertData);
                        if(!empty($portfolioResponse['portfolios']['success'][0]['portfolio'])) {
                            $portfolioResponseData = $portfolioResponse['portfolios']['success'][0]['portfolio'];
                            $portfolioId = isset($portfolioResponseData['portfolioId']) ? $portfolioResponseData['portfolioId'] : null;
                            $name = isset($portfolioResponseData['name']) ? $portfolioResponseData['name'] : null;
                            $state = isset($portfolioResponseData['state']) ? $portfolioResponseData['state'] : null;
                            $inBudget = isset($portfolioResponseData['inBudget']) ? $portfolioResponseData['inBudget'] : 0;
                            $amount = isset($portfolioResponseData['budget']['amount']) ? $portfolioResponseData['budget']['amount'] : 0;
                            $startDate = isset($portfolioResponseData['budget']['startDate']) ? $portfolioResponseData['budget']['startDate'] : null;
                            $endDate = isset($portfolioResponseData['budget']['endDate']) ? $portfolioResponseData['budget']['endDate'] : null;
                            $currencyCode = isset($portfolioResponseData['budget']['currencyCode']) ? $portfolioResponseData['budget']['currencyCode'] : null;
                            $policy = isset($portfolioResponseData['budget']['policy']) ? $portfolioResponseData['budget']['policy'] : null;
                            $dbConnection->createCommand()
                                ->insert("campaign_portfolios", ['portfolio_id' => $portfolioId, 'name' => $name,
                                    'state' => $state, 'in_budget' => $inBudget, 'amount' => $amount, 'start_date' => $startDate,
                                    'end_date' => $endDate, 'currency_code' => $currencyCode, 'policy' => $policy,
                                    'marketplace_id' => $marketplaceId, 'created_at' => time(), 'updated_at' => time()])->execute();
                            $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Portfolio created successfully.', null);
                        } else if(!empty($portfolioResponse['portfolios']['error'][0]['errors'])) {
                            $portfolioResponseError = $portfolioResponse['portfolios']['error'][0]['errors'];
                            $errorData = null;
                            foreach ($portfolioResponseError as $resError) {
                                $errorType = isset($resError['errorType']) ? $resError['errorType'] : null;
                                $errorValue = isset($resError['errorValue'][$errorType]['message']) ? $resError['errorValue'][$errorType]['message'] : null;
                                if(!empty($errorValue)) {
                                    $errorData[$errorType] = $errorValue;
                                }
                            }
                            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, "Portfolio not update.", $errorData);
                        } else {
                            $errorMessage = isset($portfolioResponse['message']) ? $portfolioResponse['message'] : null;
                            $errorData['error'] = $errorMessage;
                            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, "Portfolio not create.", $errorData);
                        }
                    } else {
                        $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                    }
                    $dbConnection->close();
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
                }
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide valid data.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    public function actionUpdatePortfolio()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if(!empty($post)) {
                $marketplaceId = (isset($post['marketplace_id'])) ? $post['marketplace_id'] : null;
                if ($marketplaceId) {
                    $loggedUser = \Yii::$app->params['loggedUserData']['user'];
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                    $dbConnection->open();
                    $userCredential = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND marketplace_id=:marketplace_id', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE, ':marketplace_id' => $marketplaceId])->queryOne();
                    if ($userCredential) {
                        $portfolioData['portfolioId'] = $post['portfolio_id'];
                        $portfolioData['name'] = $post['name'];
                        if(!empty($post['state'])) {
                            $portfolioData['state'] = $post['state'];
                        }
                        if(isset($post['amount'])) {
                            $portfolioData['budget']['amount'] = (float)$post['amount'];
                        }
                        if(isset($post['start_date'])) {
                            $portfolioData['budget']['startDate'] = $post['start_date'];
                        }
                        if(isset($post['end_date'])) {
                            $portfolioData['budget']['endDate'] = $post['end_date'];
                        }
                        if(isset($post['currency_code'])) {
                            $portfolioData['budget']['currencyCode'] = $post['currency_code'];
                        }
                        if(isset($post['policy'])) {
                            $portfolioData['budget']['policy'] = $post['policy'];
                        }
                        $portfolioInsertData = ['portfolios' => [$portfolioData]];
                        $portfolioResponse = $this->amazonAdvertisingObj->updatePortfolio($dbConnection, $userCredential, $portfolioInsertData);
                        if(!empty($portfolioResponse['portfolios']['success'][0]['portfolio'])) {
                            $portfolioResponseData = $portfolioResponse['portfolios']['success'][0]['portfolio'];
                            $portfolioId = isset($portfolioResponseData['portfolioId']) ? $portfolioResponseData['portfolioId'] : null;
                            $name = isset($portfolioResponseData['name']) ? $portfolioResponseData['name'] : null;
                            $state = isset($portfolioResponseData['state']) ? $portfolioResponseData['state'] : null;
                            $inBudget = isset($portfolioResponseData['inBudget']) ? $portfolioResponseData['inBudget'] : 0;
                            $amount = isset($portfolioResponseData['budget']['amount']) ? $portfolioResponseData['budget']['amount'] : 0;
                            $startDate = isset($portfolioResponseData['budget']['startDate']) ? $portfolioResponseData['budget']['startDate'] : null;
                            $endDate = isset($portfolioResponseData['budget']['endDate']) ? $portfolioResponseData['budget']['endDate'] : null;
                            $currencyCode = isset($portfolioResponseData['budget']['currencyCode']) ? $portfolioResponseData['budget']['currencyCode'] : null;
                            $policy = isset($portfolioResponseData['budget']['policy']) ? $portfolioResponseData['budget']['policy'] : null;
                            $checkPortfolioId = $dbConnection->createCommand("SELECT id FROM `campaign_portfolios` WHERE portfolio_id=:portfolio_id", [':portfolio_id' => $portfolioId])->queryScalar();
                            if(!empty($checkPortfolioId)) {
                                $dbConnection->createCommand()
                                    ->update("campaign_portfolios", ['portfolio_id' => $portfolioId, 'name' => $name,
                                        'state' => $state, 'in_budget' => $inBudget, 'amount' => $amount, 'start_date' => $startDate,
                                        'end_date' => $endDate, 'currency_code' => $currencyCode, 'policy' => $policy,
                                        'marketplace_id' => $marketplaceId, 'updated_at' => time()],
                                        ['id' => $checkPortfolioId])->execute();
                            } else {
                                $dbConnection->createCommand()
                                    ->insert("campaign_portfolios", ['portfolio_id' => $portfolioId, 'name' => $name,
                                        'state' => $state, 'in_budget' => $inBudget, 'amount' => $amount, 'start_date' => $startDate,
                                        'end_date' => $endDate, 'currency_code' => $currencyCode, 'policy' => $policy,
                                        'marketplace_id' => $marketplaceId, 'created_at' => time(), 'updated_at' => time()])->execute();
                            }
                            $result = $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Portfolio updated successfully.', null);
                        } else if(!empty($portfolioResponse['portfolios']['error'][0]['errors'])) {
                            $portfolioResponseError = $portfolioResponse['portfolios']['error'][0]['errors'];
                            $errorData = null;
                            foreach ($portfolioResponseError as $resError) {
                                $errorType = isset($resError['errorType']) ? $resError['errorType'] : null;
                                $errorValue = isset($resError['errorValue'][$errorType]['message']) ? $resError['errorValue'][$errorType]['message'] : null;
                                if(!empty($errorValue)) {
                                    $errorData[$errorType] = $errorValue;
                                }
                            }
                            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, "Portfolio not update.", $errorData);
                        } else {
                            $errorMessage = isset($portfolioResponse['message']) ? $portfolioResponse['message'] : null;
                            $errorData['error'] = $errorMessage;
                            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, "Portfolio not update.", $errorData);
                        }
                    } else {
                        $result = $this->apiResponseObj->getJson(ApiResponse::NOT_FOUND_CODE, false, "User's advertising credential is not found. Please set first.");
                    }
                    $dbConnection->close();
                } else {
                    $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide marketplace id.');
                }
            } else {
                $result = $this->apiResponseObj->getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Please provide valid data.');
            }
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    public function actionPortfolioCampaigns()
    {
        try {
            AllCampaignList::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $user = \Yii::$app->params['loggedUserData']['user'];
            $params = Yii::$app->request->queryParams;
            $portfolioId = isset($params['portfolio_id']) ? $params['portfolio_id'] : null;
            $marketplaceId = isset($params['marketplace_id']) ? $params['marketplace_id'] : null;
            $startDate = (isset($params['start_date'])) ? $params['start_date'] : null;
            $endDate = (isset($params['end_date'])) ? $params['end_date'] : null;
            $metricFilter = isset($params['metric_filter']) ? Json::decode($params['metric_filter']) : [];
            $allCampaigns = AllCampaignList::find()->andWhere(['portfolio_id' => $portfolioId])
                ->andWhere(['marketplace_id' => $marketplaceId])->asArray()->all();
            $portfolioModel = (new Portfolio());
            $portfolioModel->load(['Portfolio' => $params]);
            $allCampaignsData = $portfolioModel->getCampaignData($allCampaigns);
            $campaignData = [];
            if(!empty($allCampaignsData) && !empty($metricFilter)) {
                foreach ($allCampaignsData as $allCampaignsDataItem) {
                    foreach ($metricFilter as $metricFilterItem) {
                        if(!empty($metricFilterItem['attribute']) && !empty($metricFilterItem['operator'])) {
                            $keyValue = (!empty($allCampaignsDataItem[$metricFilterItem['attribute']])) ? $allCampaignsDataItem[$metricFilterItem['attribute']] : 0;
                            if($metricFilterItem['operator'] == '=') {
                                $metricFilterItem['operator'] = '==';
                            }
                            $condition = $keyValue.' '.$metricFilterItem['operator'].' '.$metricFilterItem['value'];
                            if (eval("return $condition;")) {
                                $campaignData[] = $allCampaignsDataItem;
                            }
                        }
                    }
                }
            } else {
                $campaignData = $allCampaignsData;
            }

            $impressions = round(array_sum(array_column($campaignData, 'impressions')), 2);
            $clicks = round(array_sum(array_column($campaignData, 'clicks')), 2);
            $CTR = ($impressions > 0) ? round((($clicks / $impressions)), 2) : 0;
            $spend = round(array_sum(array_column($campaignData, 'cost')), 2);
            $CPC = ($clicks > 0) ? round($spend / $clicks, 2) : 0;
            $sales = round(array_sum(array_column($campaignData, 'sales14d')), 2);
            $ACoS = ($sales > 0) ? round((($spend / $sales)*100), 2) : 0;
            $RoAS = ($spend > 0) ? round((($sales / $spend)), 2) : 0;
            $SPC = ($clicks > 0) ? round((($sales / $clicks)), 2) : 0;
            $CPM = ($impressions > 0) ? round((($spend / $impressions)), 2) : 0;
            $SPM = ($impressions > 0) ? round((($spend / $impressions)), 2) : 0;
            $sumOfColumnData = [
                'impressions' => $impressions,
                'clicks' => $clicks,
                'CTR' => $CTR,
                'spend' => $spend,
                'CPC' => $CPC,
                'sales' => $sales,
                'ACoS' => $ACoS,
                'RoAS' => $RoAS,
                'SPC' => $SPC,
                'CPM' => $CPM,
                'SPM' => $SPM,
            ];

            $data['records'] = $campaignData;
            $data['sum_of_column_data'] = $sumOfColumnData;

            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get portfolio campaign list', null, null, $e);
        }
        return $result;
    }

}
