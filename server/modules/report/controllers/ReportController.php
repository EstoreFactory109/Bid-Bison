<?php

namespace app\modules\report\controllers;

use app\components\CommonHelper;
use app\components\ConsoleRunner;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\MarketplaceHelper;
use app\components\response\ApiResponse;
use app\models\User;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingHelper;
use app\modules\report\models\GetAmazonFulfilledShipmentsDataGeneral;
use app\modules\report\models\OrderReportData;
use app\modules\report\models\OrderReportDataSearch;
use app\modules\report\models\ProductReportData;
use app\modules\report\models\ProductReportDataSearch;
use PhpOffice\PhpSpreadsheet\Spreadsheet;
use Yii;
use yii\helpers\ArrayHelper;
use yii\rest\Controller;

/**
 * Report controller for the `report` module
 */
class ReportController extends Controller
{
    public $logHelperObj, $apiResponseObj, $dbHelperObj, $consoleRunner;

    public function __construct($id, $module, array $config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->apiResponseObj = (new ApiResponse());
        $this->dbHelperObj = (new DbHelper());
        $this->consoleRunner = (new ConsoleRunner(['file' => '@app/yii']));
        parent::__construct($id, $module, $config);
    }

    /**
     * get product list
     * @return array
     */
    public function actionProductList()
    {
        try {
            $user = \Yii::$app->params['loggedUserData']['user'];
            ProductReportData::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
            $params = $this->request->queryParams;
            $searchModel = new ProductReportDataSearch();
            $dataProvider = $searchModel->search(['ProductReportDataSearch' => $params]);
            if (isset($params['no_pagination'])) {
                $dataProvider->pagination = false;
            } else {
                $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            }
            $data['records'] = $dataProvider->getModels();
            if (!isset($params['no_pagination'])) {
                $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            }
            return $this->apiResponseObj->getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return $this->apiResponseObj->getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    public function actionProductReportExport()
    {
        $requestData = Yii::$app->request->get();
        $userId = isset($requestData['id']) ? base64_decode($requestData['id']) : 0;
        $marketplaceId = isset($requestData['marketplace_id']) ? $requestData['marketplace_id'] : null;
        if(!empty($marketplaceId)) {
            $exportFileName = 'product_report_data_'.'.xlsx';
            $user = User::find()->andWhere(['id' => $userId])
                ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])->one();
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $andWhere = "";
                    $andWhere .= " marketplace_id ='{$marketplaceId}'";
                    $sql = 'SELECT item_name,item_description,status,listing_id,seller_sku,brand_name,universal_sku,price,quantity,
                    sales_rank,open_date,item_is_marketplace,product_id_type,zshop_shipping_fee,item_note,item_condition,
                    zshop_category1,zshop_browse_path,zshop_storefront_feature,asin1,asin2,asin3,will_ship_internationally,
                    expedited_shipping,zshop_boldface,product_id,bid_for_featured_placement,add_delete,pending_quantity,
                    fulfillment_channel,merchant_shipping_group,product_width,product_length,product_height,product_unit_weight,
                    package_weight,source
                    FROM `product_report_data` WHERE '.$andWhere;
                    $dbConnection->open();
                    $productReportData = $dbConnection->createCommand($sql)->queryAll();
                    $dbConnection->close();
                    if(!empty($productReportData)) {
                        $spreadsheet = new Spreadsheet();
                        $sheet = $spreadsheet->getActiveSheet();
                        $sheet->getColumnDimension('A')->setWidth(15);
                        $headerArray = [];
                        if(!empty($productReportData[0])) {
                            $headerArray = array_keys($productReportData[0]);
                            $headerArray = array_map(function($item){
                                return ucwords(str_replace('_', ' ', $item));
                            }, $headerArray);
                        }
                        $sheet->fromArray($headerArray,NULL,'A1');
                        $sheet->fromArray($productReportData,NULL,'A2');
                        $writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
                        $writer->save('uploads/export_files/'.$exportFileName);
                        Yii::$app->response->sendFile('uploads/export_files/'.$exportFileName);
                        unlink('uploads/export_files/'.$exportFileName);
                    } else {
                        echo "Product Report data not found.";
                    }

                } else {
                    echo 'User not found.';
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'Product Report Data', 'Export Data', $e->getCode(), $e);
                echo "Something went wrong on export product report data.";
            }
        } else {
            echo 'Request Data is empty.';
        }
    }

}
