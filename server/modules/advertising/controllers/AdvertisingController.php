<?php

namespace app\modules\advertising\controllers;

use app\components\ConsoleRunner;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\response\ApiResponse;
use app\models\User;
use app\models\UserDataScheduler;
use PhpOffice\PhpSpreadsheet\Spreadsheet;
use Yii;
use yii\helpers\ArrayHelper;
use yii\web\Controller;
use yii\web\UploadedFile;

/**
 * Default controller for the `advertising` module
 */
class AdvertisingController extends Controller
{
    public $consoleRunner, $apiResponseObj, $dbHelperObj, $logHelperObj;

    public function __construct($id, $module, $config = [])
    {
        $this->consoleRunner = (new ConsoleRunner(['file' => '@app/yii']));
        $this->apiResponseObj = (new ApiResponse());
        $this->dbHelperObj = (new DbHelper());
        $this->logHelperObj = (new LogHelper());
        parent::__construct($id, $module, $config);
    }

    public function actionGetType()
    {
        try {
            UserDataScheduler::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = Yii::$app->request->queryParams;
            $data = UserDataScheduler::find()->select(['event_type','event_name','marketplace_id'])
                ->andWhere(['!=', 'event_name', 'GET_ALL_CAMPAIGN_LIST'])
                ->andWhere(['!=', 'event_name', 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL'])
                ->andWhere(['status' => 1])
                ->asArray()->all();
            $result =  $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
        return $result;
    }

    /**
     * Export SP Campaign Report Data
     */
    public function actionSpCampaignsReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sp_campaign_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,campaign_name,campaign_id,campaign_status,campaign_budget_amount,campaign_budget_type,campaign_budget_currency_code,impressions,clicks,cost,purchases1d,purchases7d,purchases14d,purchases30d,purchases_same_sku1d,purchases_same_sku7d,purchases_same_sku14d,purchases_same_sku30d,units_sold_clicks1d,units_sold_clicks7d,units_sold_clicks14d,units_sold_clicks30d,sales1d,sales7d,sales14d,sales30d,attributed_sales_same_sku1d,attributed_sales_same_sku7d,attributed_sales_same_sku14d,attributed_sales_same_sku30d,units_sold_same_sku1d,units_sold_same_sku7d,units_sold_same_sku14d,units_sold_same_sku30d,kindle_edition_normalized_pages_read14d,kindle_edition_normalized_pages_royalties_14d,cost_per_click,click_through_rate,marketplace_id as marketplace FROM `sp_targeting_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $spCampaignData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();

                    if(!empty($spCampaignData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($spCampaignData[0])) {
                            $headerArray = array_keys($spCampaignData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($spCampaignData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SP campaigns data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SP Campaign Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sp campaigns data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SP Advertised Product Report Data
     */
    public function actionSpAdvertisedProductReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sp_advertised_product_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,impressions,clicks,cost_per_click,click_through_rate,cost,spend,purchases1d,
                    purchases7d,purchases14d,purchases30d,purchases_same_sku1d,purchases_same_sku7d,purchases_same_sku14d,
                    purchases_same_sku30d,units_sold_clicks1d,units_sold_clicks7d,units_sold_clicks14d,units_sold_clicks30d,
                    sales1d,sales7d,sales14d,sales30d,attributed_sales_same_sku1d,attributed_sales_same_sku7d,
                    attributed_sales_same_sku14d,attributed_sales_same_sku30d,units_sold_same_sku1d,units_sold_same_sku7d,
                    units_sold_same_sku14d,units_sold_same_sku30d,kindle_edition_normalized_pages_read14d,
                    kindle_edition_normalized_pages_royalties_14d,sales_other_sku7d,units_sold_other_sku7d,acos_clicks7d,
                    acos_clicks14d,roas_clicks7d,roas_clicks14d,campaign_budget_currency_code,portfolio_id,
                    campaign_name,campaign_id,campaign_status,campaign_budget_amount,campaign_budget_type,ad_group_name,
                    ad_group_id,ad_id,advertised_asin,advertised_sku,marketplace_id as marketplace 
                    FROM `sp_advertised_product_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $spAdvertisedProductData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();

                    if(!empty($spAdvertisedProductData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($spAdvertisedProductData[0])) {
                            $headerArray = array_keys($spAdvertisedProductData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($spAdvertisedProductData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SP advertised product data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SP Advertised Product Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sp advertised product data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SP AdGroup Report Data
     */
    public function actionSpAdGroupReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sp_ad_group_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,campaign_name,campaign_id,campaign_status,campaign_budget_amount,campaign_budget_type,campaign_budget_currency_code,impressions,ad_group_name,ad_group_id,ad_keyword_status,clicks,cost,purchases1d,purchases7d,purchases14d,purchases30d,purchases_same_sku1d,purchases_same_sku7d,purchases_same_sku14d,purchases_same_sku30d,units_sold_clicks1d,units_sold_clicks7d,units_sold_clicks14d,units_sold_clicks30d,sales1d,sales7d,sales14d,sales30d,attributed_sales_same_sku1d,attributed_sales_same_sku7d,attributed_sales_same_sku14d,attributed_sales_same_sku30d,units_sold_same_sku1d,units_sold_same_sku7d,units_sold_same_sku14d,units_sold_same_sku30d,kindle_edition_normalized_pages_read14d,kindle_edition_normalized_pages_royalties_14d,cost_per_click,click_through_rate,marketplace_id as marketplace FROM `sp_targeting_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $spAdGroupData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();

                    if(!empty($spAdGroupData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($spAdGroupData[0])) {
                            $headerArray = array_keys($spAdGroupData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($spAdGroupData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SP ad group data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SP Ad Group Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sp ad group data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SP Keywords Report Data
     */
    public function actionSpKeywordsReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sp_keywords_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,impressions,clicks,cost_per_click,click_through_rate,cost,purchases1d,purchases7d,
                    purchases14d,purchases30d,purchases_same_sku1d,purchases_same_sku7d,purchases_same_sku14d,purchases_same_sku30d,
                    units_sold_clicks1d,units_sold_clicks7d,units_sold_clicks14d,units_sold_clicks30d,sales1d,sales7d,
                    sales14d,sales30d,attributed_sales_same_sku1d,attributed_sales_same_sku7d,attributed_sales_same_sku14d,
                    attributed_sales_same_sku30d,units_sold_same_sku1d,units_sold_same_sku7d,units_sold_same_sku14d,
                    units_sold_same_sku30d,kindle_edition_normalized_pages_read14d,kindle_edition_normalized_pages_royalties_14d,
                    sales_other_sku7d,units_sold_other_sku7d,acos_clicks7d,acos_clicks14d,roas_clicks7d,roas_clicks14d,
                    keyword_id,keyword,campaign_budget_currency_code,portfolio_id,campaign_name,campaign_id,campaign_status,
                    campaign_budget_amount,campaign_budget_type,keyword_bid,ad_group_name,ad_group_id,keyword_type,match_type,
                    targeting,marketplace_id as marketplace
                    FROM `sp_keywords_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $spKeywordsData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();

                    if(!empty($spKeywordsData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($spKeywordsData[0])) {
                            $headerArray = array_keys($spKeywordsData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($spKeywordsData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SP keywords data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SP Keywords Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sp keywords data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SP Search Term Report Data
     */
    public function actionSpSearchTermReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sp_search_term_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,impressions,clicks,cost_per_click,click_through_rate,cost,purchases1d,purchases7d,
                    purchases14d,purchases30d,purchases_same_sku1d,purchases_same_sku7d,purchases_same_sku14d,purchases_same_sku30d,
                    units_sold_clicks1d,units_sold_clicks7d,units_sold_clicks14d,units_sold_clicks30d,sales1d,sales7d,sales14d,sales30d,
                    attributed_sales_same_sku1d,attributed_sales_same_sku7d,attributed_sales_same_sku14d,attributed_sales_same_sku30d,
                    units_sold_same_sku1d,units_sold_same_sku7d,units_sold_same_sku14d,units_sold_same_sku30d,kindle_edition_normalized_pages_read14d,
                    kindle_edition_normalized_pages_royalties_14d,sales_other_sku7d,units_sold_other_sku7d,acos_clicks7d,acos_clicks14d,roas_clicks7d,
                    roas_clicks14d,keyword_id,keyword,campaign_budget_currency_code,portfolio_id,campaign_name,search_term,campaign_id,
                    campaign_status,campaign_budget_amount,campaign_budget_type,keyword_bid,ad_group_name,ad_group_id,keyword_type,
                    match_type,targeting,ad_keyword_status,marketplace_id as marketplace
                    FROM `sp_search_term_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $spSearchTermData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($spSearchTermData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($spSearchTermData[0])) {
                            $headerArray = array_keys($spSearchTermData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($spSearchTermData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SP search term data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SP Search Term Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sp search term data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SP Targeting Report Data
     */
    public function actionSpTargetingReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sp_targeting_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,impressions,clicks,cost_per_click,click_through_rate,cost,purchases1d,purchases7d,purchases14d,purchases30d,purchases_same_sku1d,purchases_same_sku7d,purchases_same_sku14d,purchases_same_sku30d,units_sold_clicks1d,units_sold_clicks7d,units_sold_clicks14d,units_sold_clicks30d,sales1d,sales7d,sales14d,sales30d,attributed_sales_same_sku1d,attributed_sales_same_sku7d,attributed_sales_same_sku14d,attributed_sales_same_sku30d,units_sold_same_sku1d,units_sold_same_sku7d,units_sold_same_sku14d,units_sold_same_sku30d,kindle_edition_normalized_pages_read14d,kindle_edition_normalized_pages_royalties_14d,sales_other_sku7d,units_sold_other_sku7d,acos_clicks7d,acos_clicks14d,roas_clicks7d,roas_clicks14d,keyword_id,keyword,ad_keyword_status,campaign_budget_currency_code,portfolio_id,campaign_name,campaign_id,campaign_status,campaign_budget_amount,campaign_budget_type,keyword_bid,ad_group_name,ad_group_id,keyword_type,match_type,targeting,sip_medium,sip_targeting_type,top_of_search_impression_share,marketplace_id as marketplace FROM `sp_targeting_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $spTargetingData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($spTargetingData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($spTargetingData[0])) {
                            $headerArray = array_keys($spTargetingData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($spTargetingData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SP targeting data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SP Targeting Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sp targeting data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SP Campaign Placement Report Data
     */
    public function actionSpCampaignPlacementReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sp_campaign_placement_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,campaign_name,campaign_id,campaign_status,campaign_budget_amount,
                    campaign_budget_type,campaign_rule_based_budget_amount,campaign_applicable_budget_rule_id,
                    campaign_applicable_budget_rule_name,campaign_budget_currency_code,impressions,placement_classification,
                    clicks,cost,purchases1d,purchases7d,purchases14d,purchases30d,purchases_same_sku1d,purchases_same_sku7d,
                    purchases_same_sku14d,purchases_same_sku30d,units_sold_clicks1d,units_sold_clicks7d,units_sold_clicks14d,
                    units_sold_clicks30d,sales1d,sales7d,sales14d,sales30d,attributed_sales_same_sku1d,attributed_sales_same_sku7d,
                    attributed_sales_same_sku14d,attributed_sales_same_sku30d,units_sold_same_sku1d,units_sold_same_sku7d,
                    units_sold_same_sku14d,units_sold_same_sku30d,kindle_edition_normalized_pages_read14d,
                    kindle_edition_normalized_pages_royalties_14d,campaign_bidding_strategy,cost_per_click,click_through_rate,
                    spend,marketplace_id as marketplace
                    FROM `sp_campaign_placement_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $spCampaignPlacementData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($spCampaignPlacementData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($spCampaignPlacementData[0])) {
                            $headerArray = array_keys($spCampaignPlacementData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($spCampaignPlacementData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SP campaign placement data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SP Campaign Placement Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sp campaign placement data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SP Purchased Product Report Data
     */
    public function actionSpPurchasedProductReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sp_purchased_product_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,purchases1d,purchases7d,purchases14d,purchases30d,sales1d,sales7d,sales14d,
                    sales30d,kindle_edition_normalized_pages_read14d,kindle_edition_normalized_pages_royalties_14d,
                    keyword_id,keyword,campaign_budget_currency_code,portfolio_id,campaign_name,campaign_id,ad_group_name,ad_group_id,
                    keyword_type,match_type,advertised_asin,purchased_asin,advertised_sku,units_sold_other_sku1d,units_sold_other_sku7d,
                    units_sold_other_sku14d,units_sold_other_sku30d,sales_other_sku1d,sales_other_sku7d,sales_other_sku14d,
                    sales_other_sku30d,units_sold_clicks1d,units_sold_clicks7d,units_sold_clicks14d,units_sold_clicks30d,
                    purchases_other_sku1d,purchases_other_sku7d,purchases_other_sku14d,purchases_other_sku30d,
                    marketplace_id as marketplace
                    FROM `sp_purchased_product_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $spPurchasedProductData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($spPurchasedProductData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($spPurchasedProductData[0])) {
                            $headerArray = array_keys($spPurchasedProductData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($spPurchasedProductData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SP purchased product data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SP Purchased Product Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sp purchased product data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SB Campaigns Report Data
     */
    public function actionSbCampaignsReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sb_campaigns_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,add_to_cart,add_to_cart_clicks,add_to_cart_rate,branded_searches,branded_searches_clicks,
                    campaign_budget_amount,campaign_budget_currency_code,campaign_budget_type,campaign_id,campaign_name,campaign_status,
                    clicks,cost,cost_type,detail_page_views,detail_page_views_clicks,e_cp_add_to_cart,impressions,
                    new_to_brand_detail_page_view_rate,new_to_brand_detail_page_views,new_to_brand_detail_page_views_clicks,
                    new_to_brand_ecp_detail_page_view,new_to_brand_purchases,new_to_brand_purchases_clicks,
                    new_to_brand_purchases_percentage,new_to_brand_purchases_rate,new_to_brand_sales,new_to_brand_sales_clicks,
                    new_to_brand_sales_percentage,new_to_brand_units_sold,new_to_brand_units_sold_clicks,
                    new_to_brand_units_sold_percentage,purchases,purchases_clicks,purchases_promoted,sales,sales_clicks,
                    sales_promoted,top_of_search_impression_share,units_sold,units_sold_clicks,video5_second_view_tate,
                    video5_second_views,video_complete_views,video_first_quartile_views,video_midpoint_views,video_third_quartile_views,
                    video_unmutes,viewability_rate,viewable_impressions,view_click_through_rate,marketplace_id as marketplace
                    FROM `sb_campaigns_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $sbCampaignsData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($sbCampaignsData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($sbCampaignsData[0])) {
                            $headerArray = array_keys($sbCampaignsData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($sbCampaignsData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SB Campaigns data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SB Campaigns Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sb campaigns data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SB AdGroup Report Data
     */
    public function actionSbAdGroupReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sb_ad_group_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,add_to_cart,add_to_cart_clicks,add_to_cart_rate,ad_group_name,ad_group_id,
                    ad_status,branded_searches,branded_searches_clicks,campaign_budget_amount,campaign_budget_currency_code,
                    campaign_budget_type,campaign_id,campaign_name,campaign_status,clicks,cost,cost_type,detail_page_views,
                    detail_page_views_clicks,e_cp_add_to_cart,impressions,new_to_brand_detail_page_view_rate,
                    new_to_brand_detail_page_views,new_to_brand_detail_page_views_clicks,new_to_brand_ecp_detail_page_view,
                    new_to_brand_purchases,new_to_brand_purchases_clicks,new_to_brand_purchases_percentage,new_to_brand_purchases_rate,
                    new_to_brand_sales,new_to_brand_sales_clicks,new_to_brand_sales_percentage,new_to_brand_Units_sold,
                    new_to_brand_Units_sold_clicks,new_to_brand_Units_sold_percentage,purchases,purchases_clicks,purchases_promoted,
                    sales,sales_clicks,sales_promoted,units_sold,units_sold_clicks,video5_second_view_rate,video5_second_views,
                    video_complete_views,video_first_quartile_views,video_midpoint_views,video_third_quartile_views,video_unmutes,
                    viewability_rate,marketplace_id as marketplace
                    FROM `sb_ad_group_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $sbCampaignsData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($sbCampaignsData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($sbCampaignsData[0])) {
                            $headerArray = array_keys($sbCampaignsData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($sbCampaignsData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SB AdGroup data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SB AdGroup Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sb ad group data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SB Keywords Report Data
     */
    public function actionSbKeywordsReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sb_keywords_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,campaign_name,campaign_id,campaign_status,campaign_budget,campaign_budget_type,
                    group_id,group_name,keyword_id,keyword_text,keyword_status,keyword_bid,match_type,impressions,clicks,
                    cost,search_term_impression_rank,targeting_expression,targeting_text,targeting_type,
                    attributed_detail_page_views_clicks_14d,attributed_sales_14d,attributed_sales_14d_same_sku,
                    attributed_conversions_14d,attributed_conversions_14d_same_sku,attributed_orders_new_to_brand_14d,
                    attributed_orders_new_to_brand_percentage_14d,attributed_order_rate_new_to_brand_14d,
                    attributed_sales_new_to_brand_14d,attributed_sales_new_to_brand_percentage_14d,
                    attributed_units_ordered_new_to_brand_14d,attributed_units_ordered_new_to_brand_percentage_14d,
                    units_sold_14d,dpv_14d,marketplace_id as marketplace
                    FROM `sb_keywords_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $sbKeywordsData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($sbKeywordsData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($sbKeywordsData[0])) {
                            $headerArray = array_keys($sbKeywordsData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($sbKeywordsData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SB keywords data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SB Keywords Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sb keywords data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SB Purchased Product Report Data
     */
    public function actionSbPurchasedProductReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sb_purchased_product_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,campaign_id,campaign_name,ad_group_id,ad_group_name,campaign_budget_currency_code,
                    campaign_price_type_code,attribution_type,purchased_asin,orders_clicks_14d,product_name,product_category,
                    sales_14d,sales_clicks_14d,orders_14d,units_sold_14d,new_to_brand_sales_14d,new_to_brand_purchases_14d,
                    new_to_brand_units_sold_14d,new_to_brand_sales_percentage_14d,new_to_brand_purchases_percentage_14d,
                    new_to_brand_units_sold_percentage_14d,units_sold_clicks_14d,marketplace_id as marketplace
                    FROM `sb_purchased_product_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $sbKeywordsData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($sbKeywordsData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($sbKeywordsData[0])) {
                            $headerArray = array_keys($sbKeywordsData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($sbKeywordsData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SB purchased product data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SB Purchased Product Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sb purchased product data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SB Campaign Placement Report Data
     */
    public function actionSbCampaignPlacementReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sb_campaign_placement_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,add_to_cart,add_to_cart_clicks,add_to_cart_rate,branded_searches,
                    branded_searches_clicks,campaign_budget_amount,campaign_budget_currency_code,campaign_budget_type,
                    campaign_id,campaign_name,campaign_status,clicks,cost,cost_type,detail_page_views,detail_page_views_clicks,
                    e_cp_add_to_cart,impressions,new_to_brand_detail_page_view_rate,new_to_brand_detail_page_views,
                    new_to_brand_detail_page_views_clicks,new_to_brand_ecp_detail_page_view,new_to_brand_purchases,
                    new_to_brand_purchases_clicks,new_to_brand_purchases_percentage,new_to_brand_purchases_rate,
                    new_to_brand_sales,new_to_brand_sales_clicks,new_to_brand_sales_percentage,new_to_brand_units_sold,
                    new_to_brand_units_sold_clicks,new_to_brand_units_sold_percentage,purchases,purchases_clicks,
                    purchases_promoted,sales,sales_clicks,sales_promoted,units_sold,units_sold_clicks,video5_second_view_rate,
                    video5_second_views,video_complete_views,video_first_quartile_views,video_midpoint_views,
                    video_third_quartile_views,video_unmutes,viewability_rate,viewable_impressions,view_click_through_rate,
                    marketplace_id as marketplace
                    FROM `sb_campaign_placement_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $sbCampaignPlacementData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($sbCampaignPlacementData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($sbCampaignPlacementData[0])) {
                            $headerArray = array_keys($sbCampaignPlacementData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($sbCampaignPlacementData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SB campaign placement data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SB Campaign Placement Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sb campaign placement data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SB Targeting Report Data
     */
    public function actionSbTargetingReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sb_targeting_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,add_to_cart,add_to_cart_clicks,add_to_cart_rate,ad_group_id,ad_group_name,
                    branded_searches,branded_searches_clicks,campaign_budget_amount,campaign_budget_currency_code,
                    campaign_budget_type,campaign_id,campaign_name,campaign_status,clicks,units_sold,cost,cost_type,
                    detail_page_views,detail_page_views_clicks,e_cp_add_to_cart,impressions,keyword_bid,keyword_id,
                    ad_keyword_status,keyword_text,keyword_type,match_type,new_to_brand_detail_page_view_rate,
                    new_to_brand_detail_page_views,new_to_brand_detail_page_views_clicks,new_to_brand_ecp_detail_page_view,
                    new_to_brand_purchases,new_to_brand_purchases_clicks,new_to_brand_purchases_percentage,
                    new_to_brand_purchases_rate,new_to_brand_sales,new_to_brand_sales_clicks,new_to_brand_sales_percentage,
                    new_to_brand_units_sold,new_to_brand_units_sold_clicks,new_to_brand_units_sold_percentage,
                    purchases,purchases_clicks,purchases_promoted,sales,sales_clicks,sales_promoted,targeting_expression,
                    targeting_id,targeting_text,targeting_type,top_of_search_impression_share,marketplace_id as marketplace
                    FROM `sb_targeting_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $sbTargetingData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($sbTargetingData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($sbTargetingData[0])) {
                            $headerArray = array_keys($sbTargetingData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($sbTargetingData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SB targeting data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SB Targeting Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sb targeting data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     * Export SD Campaigns Report data
     */
    public function actionSdCampaignsReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sd_campaigns_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,campaign_id,campaign_name,campaign_status,add_to_cart,add_to_cart_clicks,add_to_cart_rate,
                    add_to_cart_views,branded_searches,branded_searches_clicks,branded_searches_views,branded_search_rate,
                    campaign_budget_amount,campaign_budget_currency_code,clicks,cost,cost_type,detail_page_views,detail_page_views_clicks,
                    e_cp_add_to_cart as ecp_add_to_cart,e_cp_brand_search as ecp_brand_search,cumulative_reach,impressions,
                    impressions_views,lead_form_opens,leads,link_outs,new_to_brand_purchases,new_to_brand_purchases_clicks,
                    new_to_brand_sales_clicks,new_to_brand_units_sold,new_to_brand_units_sold_clicks,purchases,
                    purchases_clicks,purchases_promoted_clicks,sales,sales_clicks,sales_promoted_clicks,units_sold,
                    units_sold_clicks,impressions_frequency_average,new_to_brand_detail_page_view_clicks,
                    new_to_brand_detail_page_view_rate,new_to_brand_detail_page_views,new_to_brand_detail_page_view_views,
                    new_to_brand_ecp_detail_page_view,new_to_brand_sales,video_complete_views,video_first_quartile_views,
                    video_midpoint_views,video_third_quartile_views,video_unmutes,viewability_rate,view_click_through_rate,
                    marketplace_id as marketplace
                    FROM `sd_campaigns_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $sbKeywordsData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($sbKeywordsData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($sbKeywordsData[0])) {
                            $headerArray = array_keys($sbKeywordsData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($sbKeywordsData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SD campaigns data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SD Campaigns Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sd campaigns data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     *  Export SD AdGroup Report Data
     */
    public function actionSdAdGroupReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sd_ad_group_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,add_to_cart,add_to_cart_clicks,add_to_cart_rate,add_to_cart_views,ad_group_id,
                    ad_group_name,bid_optimization,branded_searches,branded_searches_clicks,branded_searches_views,
                    branded_search_rate,campaign_budget_currency_code,campaign_id,campaign_name,clicks,cost,detail_page_views,
                    detail_page_views_clicks,e_cp_add_to_cart,e_cp_brand_search,impressions,impressions_views,lead_form_opens,
                    leads,link_outs,new_to_brand_purchases,new_to_brand_purchases_clicks,new_to_brand_sales,
                    new_to_brand_sales_clicks,new_to_brand_units_sold,new_to_brand_units_sold_clicks,purchases,purchases_clicks,
                    purchases_promoted_clicks,sales,sales_clicks,sales_promoted_clicks,units_sold,units_sold_clicks,video_complete_views,
                    video_first_quartile_views,video_midpoint_views,video_third_quartile_views,video_unmutes,viewability_rate,
                    view_click_through_Rate,marketplace_id as marketplace
                    FROM `sd_ad_group_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $sdAdGroupData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($sdAdGroupData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($sdAdGroupData[0])) {
                            $headerArray = array_keys($sdAdGroupData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($sdAdGroupData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SD ad group data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SD Ad Group Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sd ad group data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     *  Export SD Targeting Report Data
     */
    public function actionSdTargetingReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sd_targeting_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,add_to_cart,add_to_cart_clicks,add_to_cart_rate,add_to_cart_views,ad_group_id,
                    ad_group_name,branded_searches,branded_searches_clicks,branded_searches_views,branded_search_rate,
                    campaign_budget_currency_code,campaign_id,campaign_name,clicks,cost,detail_page_views,detail_page_views_clicks,
                    e_cp_add_to_cart,e_cp_brand_search,impressions,impressions_views,new_to_brand_purchases,new_to_brand_purchases_clicks,
                    new_to_brand_sales,new_to_brand_sales_clicks,new_to_brand_units_sold,new_to_brand_units_sold_clicks,
                    purchases,purchases_clicks,purchases_promoted_clicks,sales,sales_clicks,sales_promoted_clicks,targeting_expression,
                    targeting_id,targeting_text,units_sold,units_sold_clicks,video_complete_views,ad_keyword_status,
                    video_first_quartile_views,video_midpoint_views,video_third_quartile_views,video_unmutes,view_ability_rate,
                    view_click_through_rate,marketplace_id as marketplace
                    FROM `sd_targeting_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $sdTargetingData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($sdTargetingData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($sdTargetingData[0])) {
                            $headerArray = array_keys($sdTargetingData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($sdTargetingData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SD targeting data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SD Targeting Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sd targeting data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     *  Export SD Advertised Product Report Data
     */
    public function actionSdAdvertisedProductReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sd_advertised_product_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,tactic_name,tactic_type,campaign_name,campaign_id,group_id,group_name,ad_id,
                    currency,sku,asin,impressions,clicks,cost,attributed_conversions1d,attributed_conversions7d,
                    attributed_conversions14d,attributed_conversions30d,attributed_conversions_1d_same_sku,
                    attributed_conversions_7d_same_sku,attributed_conversions_14d_same_sku,
                    attributed_conversions_30d_same_sku,attributed_units_ordered1d,attributed_units_ordered7d,
                    attributed_units_ordered14d,attributed_units_ordered30d,attributed_sales1d,attributed_sales7d,
                    attributed_sales14d,attributed_sales30d,attributed_sales_1d_same_sku,attributed_sales_7d_same_sku,
                    attributed_sales_14d_same_sku,attributed_sales_30d_same_sku,marketplace_id as marketplace
                    FROM `sd_product_ads_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $sdAdvertisedProductData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($sdAdvertisedProductData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($sdAdvertisedProductData[0])) {
                            $headerArray = array_keys($sdAdvertisedProductData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($sdAdvertisedProductData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SD advertised product data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SD Advertised Product Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sd advertised product data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     *  Export SD Purchased Product Report Data
     */
    public function actionSdPurchasedProductReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'sd_purchased_product_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,ad_group_name,ad_group_id,asin_brand_halo,campaign_budget_currency_code,
                    campaign_name,campaign_id,conversions_brand_halo,conversions_brand_halo_clicks,promoted_asin,
                    promoted_sku,sales_brand_halo,sales_brand_halo_clicks,units_sold_brand_halo,units_sold_brand_halo_clicks,
                    marketplace_id as marketplace
                    FROM `sd_purchased_product_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $sdPurchasedProductData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($sdPurchasedProductData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($sdPurchasedProductData[0])) {
                            $headerArray = array_keys($sdPurchasedProductData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($sdPurchasedProductData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "SD purchased product data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'SD Purchased Product Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export sd purchased product data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     *  Export ST Campaigns Report Data
     */
    public function actionStCampaignsReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'st_campaigns_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,add_to_cart,add_to_cart_clicks,add_to_cart_views,branded_searches,
                    branded_searches_clicks,branded_searches_views,clicks,click_through_rate,cost,cost_per_thousand_impressions,
                    detail_page_views,detail_page_views_clicks,detail_page_views_views,impressions,new_to_brand_detail_page_views_clicks,
                    new_to_brand_detail_page_views,new_to_brand_detail_page_view_views,new_to_brand_purchases,
                    new_to_brand_purchases_clicks,new_to_brand_purchases_views,new_to_brand_sales,new_to_brand_sales_clicks,
                    new_to_brand_sales_views,portfolio_id,purchases,purchases_clicks,purchases_views,roas,sales,sales_clicks,
                    sales_views,units_sold,units_sold_clicks,units_sold_views,video_complete_views,video_first_quartile_views,
                    video_midpoint_views,video_third_quartile_views,campaign_id,campaign_name,campaign_status,
                    campaign_budget_amount,campaign_budget_type,campaign_budget_currency_code,marketplace_id as marketplace
                    FROM `st_campaigns_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $stCampaignsData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($stCampaignsData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($stCampaignsData[0])) {
                            $headerArray = array_keys($stCampaignsData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($stCampaignsData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "ST campaigns data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'ST Campaigns Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export st campaigns data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

    /**
     *  Export ST Targeting Report Data
     */
    public function actionStTargetingReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $startDate = isset($requestData['start_date']) ? $requestData['start_date'] : date('Y-m-d');
        $endDate = isset($requestData['end_date']) ? $requestData['end_date'] : date('Y-m-d');
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($startDate) && !empty($endDate) && !empty($marketplaceId)) {
            $exportFileName = 'st_targeting_data_'.$startDate.'_to_'.$endDate.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " report_date BETWEEN '{$startDate}' AND '{$endDate}'";
                    $andWhere .= " AND marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT report_date,add_to_cart,add_to_cart_clicks,add_to_cart_views,branded_searches,
                    branded_searches_clicks,branded_searches_views,clicks,click_through_rate,cost,cost_per_thousand_impressions,
                    detail_page_views,detail_page_views_clicks,detail_page_views_views,impressions,keyword,keyword_bid,keyword_id,
                    keyword_type,match_type,new_to_brand_detail_page_views_clicks,new_to_brand_detail_page_views,
                    new_to_brand_detail_page_view_views,new_to_brand_purchases,new_to_brand_purchases_clicks,
                    new_to_brand_purchases_views,new_to_brand_sales,new_to_brand_sales_clicks,new_to_brand_sales_views,
                    portfolio_id,purchases,purchases_clicks,purchases_views,roas,sales,sales_clicks,sales_views,targeting_text,
                    sip_targeting_type,sip_medium,sip_destination,sip_destination_url,sip_placement,units_sold,units_sold_clicks,
                    units_sold_views,video_complete_views,video_first_quartile_views,video_midpoint_views,video_third_quartile_views,
                    ad_keyword_status,marketplace_id as marketplace
                    FROM `st_targeting_report` WHERE '.$andWhere;
                    $dbConnection->open();
                    $stTargetingData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($stTargetingData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($stTargetingData[0])) {
                            $headerArray = array_keys($stTargetingData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($stTargetingData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "ST targeting data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'ST Targeting Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export st targeting data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

}
