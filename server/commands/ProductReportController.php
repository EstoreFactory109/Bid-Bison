<?php


namespace app\commands;


use app\components\AwsHelper;
use app\components\ClimateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\SpApiHelper;
use app\models\SystemEventProcesses;
use app\models\User;
use yii\console\Controller;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

class ProductReportController extends Controller
{
    public $logHelperObj, $dbHelperObj, $climateObj, $awsHelperObj, $spApiHelperObj;

    public function __construct($id, $module, $config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        $this->climateObj = new ClimateHelper();
        $this->awsHelperObj = (new AwsHelper());
        $this->spApiHelperObj = (new SpApiHelper());
        parent::__construct($id, $module, $config);
    }

    protected function getUserData($id = null)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['deleted_at' => null])
            ->all();
        return $userData;
    }

    public function actionSyncImages($id = null)
    {
        $userData = $this->getUserData($id);
        foreach ($userData as $user) {
            try {
                if ($user && $user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $dbConnection->open();

                    $userCredentials = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND app_type=:app_type order by id asc ', [':status' => 1, ':credential_type' => \app\models\UserCredentials::SP_API_TPYE, ':app_type' => 'Marketplace'])->queryAll();
                    foreach ($userCredentials as $credential) {
                        $credentialDetails = Json::decode($credential['credential_details'], true);
                        $config = $this->spApiHelperObj->setSpCredential($credentialDetails);
                        $maketplaceId = $credential['marketplace_id'];
                        $brandData = $dbConnection->createCommand('Select * from brands where marketplace_id = :marketplace_id', [':marketplace_id' => $maketplaceId])->queryAll();
                        $brandList =  ArrayHelper::map($brandData, 'name', 'id');
                        $where = " ";
                        $productList = $dbConnection->createCommand('SELECT * from product_report_data where (asin1 != "") AND (brand_id = 0 OR image_url is null OR image_url = "") '.$where.' and marketplace_id = :marketplace_id order by id asc limit 50',[':marketplace_id' => $maketplaceId])->queryAll();
                        foreach ($productList as $item) {
                            $image = null;
                            $skuDataId = $item['id'];
                            $asin = $item['asin1'];
                            $marketplaceId = $credential['marketplace_id'];
                            $maketplace =$item['marketplace'];
                            $productData = $this->spApiHelperObj->getProductDetails($config, $asin, $marketplaceId);
                            if(empty($productData['errors'])) {
                                $image = ($productData->getAttributeSets() && $productData->getAttributeSets()[0]) ? $productData->getAttributeSets()[0]->getSmallImage()->getURL() : null;
                                $title = ($productData->getAttributeSets() && $productData->getAttributeSets()[0]) ? $productData->getAttributeSets()[0]->getTitle() : null;
                                $brandName = ($productData->getAttributeSets() && $productData->getAttributeSets()[0]) ? $productData->getAttributeSets()[0]->getBrand() : null;
                                $productDiamension = ($productData->getAttributeSets() && $productData->getAttributeSets()[0]) ? $productData->getAttributeSets()[0]->getItemDimensions() : null;
                                $productWeight = ($productDiamension) ? $productDiamension->getWeight() :null;
                                $weightValue = ($productWeight) ? $productWeight->getValue() :0;
                                $brandId =0;
                                if($brandName){

                                    if (isset($brandList[$brandName])) {
                                        $brandId = $brandList[$brandName];
                                    } else {
                                        $checkBrand = $dbConnection->createCommand('SELECT id FROM brands WHERE name=:bName and marketplace_id = :marketplace_id', [':bName' => $brandName, ':marketplace_id' => $maketplaceId])->queryScalar();
                                        if (!$checkBrand) {
                                            $brandData = [
                                                'name' => $brandName,
                                                'slug' => str_replace(' ', '-', preg_replace('/[^A-Za-z0-9 ]/', '', strtolower($brandName))),
                                                'marketplace' => $maketplace,
                                                'marketplace_id' => $marketplaceId,
                                                'created_at' => time(),
                                                'updated_at' => time(),
                                            ];

                                            $dbConnection->createCommand()->insert('brands', $brandData)->execute();
                                            $brandId = $dbConnection->getLastInsertID();
                                            $brandList[$brandName] = $brandId;
                                        } else {
                                            $brandId = $checkBrand;
                                        }
                                    }
                                }
                            }

                            if ($image) {
                                $updateData = ['image_url' => $image, 'brand_id' => $brandId, 'brand_name' => $brandName, 'product_weight' => $weightValue];
                                $dbConnection->createCommand()->update('product_report_data', $updateData, ['id' => $skuDataId])->execute();
                                $message = $item['seller_sku'] . ' Image added. '.$marketplaceId;
                                $this->climateObj->climate()->green($message);
                            } else {
                                $updateSql = "UPDATE product_report_data SET image_url = 'Not Found' WHERE id = {$skuDataId}";
                                $dbConnection->createCommand($updateSql)->execute();
                                $message = " not found product data of this sku " . $item['seller_sku'].' '.$marketplaceId;
                                $this->climateObj->climate()->green($message);
                            }
                            sleep(5);
                        }
                    }
                    $dbConnection->close();
                }

            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'Sync Product Data Images', 'Product Report', $e->getCode(), $e);
            }

        }

    }

    public function actionSyncProductStock($id = null)
    {
        $userData = $this->getUserData($id);
        foreach ($userData as $user) {
            try {
                if ($user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $dbConnection->open();

                    $userCredentials = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND app_type=:app_type', [':status' => 1, ':credential_type' => \app\models\UserCredentials::SP_API_TPYE, ':app_type' => 'Marketplace'])->queryAll();
                    if(!empty($userCredentials)) {
                        foreach ($userCredentials as $credential) {
                            $credentialDetails = Json::decode($credential['credential_details'], true);
                            $config = $this->spApiHelperObj->setSpCredential($credentialDetails);
                            $marketplaceId = $credential['marketplace_id'];
                            $productReport = $dbConnection->createCommand('SELECT seller_sku FROM product_report_data WHERE marketplace_id = :marketplace_id', [':marketplace_id' => $marketplaceId])->queryAll();
                            if (!empty($productReport)) {
                                $chunkArray = array_chunk($productReport, 45);
                                foreach ($chunkArray as $index => $productData) {
                                    try {
                                        $skus = ArrayHelper::getColumn($productData, 'seller_sku');
                                        $itemPayload = $this->spApiHelperObj->getInventoryDataBySku($config, 'Marketplace', $marketplaceId, [$marketplaceId], $skus);
                                        $inventoryData = ($itemPayload->getInventorySummaries()) ? $itemPayload->getInventorySummaries() : [];
                                        if(!empty($inventoryData)) {
                                            foreach($inventoryData as $inventory) {
                                                $asin = ($inventory->getAsin()) ? $inventory->getAsin() : null;
                                                $sku = ($inventory->getSellerSku()) ? $inventory->getSellerSku() : null;
                                                $fulfillableQuantity = ($inventory->getInventoryDetails()->getFulfillableQuantity()) ? $inventory->getInventoryDetails()->getFulfillableQuantity() : 0;
                                                //$afn_reserved_quantity = ($inventory->getInventoryDetails()->getReservedQuantity()->getTotalReservedQuantity()) ? $inventory->getInventoryDetails()->getReservedQuantity()->getTotalReservedQuantity() : 0;
                                                //$afn_inbound_working_quantity = ($inventory->getInventoryDetails()->getInboundWorkingQuantity()) ? $inventory->getInventoryDetails()->getInboundWorkingQuantity() : 0;
                                                //$afn_inbound_shipped_quantity = ($inventory->getInventoryDetails()->getInboundShippedQuantity()) ? $inventory->getInventoryDetails()->getInboundShippedQuantity() : 0;
                                                //$afn_inbound_receiving_quantity = ($inventory->getInventoryDetails()->getInboundReceivingQuantity()) ? $inventory->getInventoryDetails()->getInboundReceivingQuantity() : 0;
                                                //$afn_researching_quantity = ($inventory->getInventoryDetails()->getResearchingQuantity()->getTotalResearchingQuantity()) ? $inventory->getInventoryDetails()->getResearchingQuantity()->getTotalResearchingQuantity() : 0;
                                                //$afn_total_quantity = ($inventory->getTotalQuantity()) ? $inventory->getTotalQuantity() : 0;
                                                $stockAvailability = ($fulfillableQuantity) ? 1 : 0;
                                                $updateStock['stock_availability'] = $stockAvailability;
                                                $updateStock['stock_quantity'] = $fulfillableQuantity;
                                                $updateStock['updated_at'] = time();
                                                $dbConnection->createCommand()->update('product_report_data', $updateStock, ['seller_sku' => $sku, 'asin1' => $asin, 'marketplace_id' => $marketplaceId])->execute();
                                                $message = "Update Stock Quantity: " . $sku .' - '. $asin . " is updated | ";
                                                $this->climateObj->climate()->green($message);
                                                sleep(1);
                                            }
                                        }
                                    } catch (\Exception $ignored) {

                                    }
                                    sleep(5);
                                }
                            }
                        }
                    }
                    $dbConnection->close();
                }
            } catch (\Exception $e) {
                $this->logHelperObj->userSystemLog($user, 'Sync stock', 'Product Report', $e->getCode(), $e);
            }

        }
    }

    public function actionSyncProductPrice($id = null)
    {
        $userData = $this->getUserData($id);
        foreach ($userData as $user) {
            try {
                if ($user->db_name) {
                    $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                    $dbConnection->open();

                    $userCredentials = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type AND app_type=:app_type', [':status' => 1, ':credential_type' => \app\models\UserCredentials::SP_API_TPYE, ':app_type' => 'Marketplace'])->queryAll();
                    if(!empty($userCredentials)) {
                        foreach ($userCredentials as $credential) {
                            $credentialDetails = Json::decode($credential['credential_details'], true);
                            $config = $this->spApiHelperObj->setSpCredential($credentialDetails);
                            $marketplaceId = $credential['marketplace_id'];
                            $productReport = $dbConnection->createCommand('SELECT asin1 FROM product_report_data WHERE marketplace_id = :marketplace_id', [':marketplace_id' => $marketplaceId])->queryAll();
                            if (!empty($productReport)) {
                                $chunkArray = array_chunk($productReport, 19);
                                foreach ($chunkArray as $index => $productData) {
                                    $asinArray = [];
                                    try {
                                        $asinArray = ['B0CKHG8V9C'];//ArrayHelper::getColumn($productData, 'asin1');
                                        $spApiProductData = $this->spApiHelperObj->getProductPrice($config, $asinArray, 'Asin', $marketplaceId);
                                        print_r($spApiProductData);die;
                                        if(empty($spApiProductData['errors']) && !empty($spApiProductData)) {
                                            foreach ($spApiProductData as $row) {
                                                $asin = ($row->getAsin()) ? $row->getAsin() : null;
                                                if(!empty($row->getProduct()->getOffers()[0]) && !empty($row->getProduct()->getOffers()[0]->getBuyingPrice()->getListingPrice()->getAmount())) {
                                                    $price = $row->getProduct()->getOffers()[0]->getBuyingPrice()->getListingPrice()->getAmount();
                                                    $message = "Product Price: " . $asin. " - ".$price. " is updated | ";
                                                    $this->climateObj->climate()->green($message);
                                                }
                                            }
                                        }
                                    } catch (\Exception $ignored) {
                                        print_r($ignored->getMessage());
                                    }
                                }
                            }
                        }
                    }
                    $dbConnection->close();
                }
            } catch (\Exception $e) {
                print_r($e->getMessage());die;
                $this->logHelperObj->userSystemLog($user, 'Sync Price', 'Product Report', $e->getCode(), $e);
            }

        }
    }

}