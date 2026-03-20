<?php

namespace app\modules\report\models;

use app\components\DbHelper;
use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "product_report_data".
 *
 * @property int $id
 * @property int|null $system_event_process_id
 * @property int|null $brand_id
 * @property int|null $vendor_id
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $item_name
 * @property string|null $item_description
 * @property string|null $status
 * @property string|null $listing_id
 * @property string|null $seller_sku
 * @property string|null $universal_sku
 * @property float|null $price
 * @property float|null $gst_slab
 * @property float|null $cogs
 * @property int|null $quantity
 * @property int|null $sales_rank
 * @property string|null $open_date
 * @property string|null $image_url
 * @property string|null $item_is_marketplace
 * @property int|null $product_id_type
 * @property string|null $zshop_shipping_fee
 * @property string|null $item_note
 * @property string|null $item_condition
 * @property string|null $zshop_category1
 * @property string|null $zshop_browse_path
 * @property string|null $zshop_storefront_feature
 * @property string|null $asin1
 * @property string|null $asin2
 * @property string|null $asin3
 * @property string|null $will_ship_internationally
 * @property string|null $expedited_shipping
 * @property string|null $zshop_boldface
 * @property string|null $product_id
 * @property string|null $bid_for_featured_placement
 * @property string|null $add_delete
 * @property string|null $pending_quantity
 * @property string|null $fulfillment_channel
 * @property string|null $merchant_shipping_group
 * @property float|null $product_width
 * @property float|null $product_length
 * @property float|null $product_height
 * @property float|null $product_unit_weight
 * @property float|null $package_weight
 * @property float|null $storage_fee
 * @property float|null $fba_fee
 * @property float|null $commission_fee
 * @property string|null $source
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class ProductReportData extends \yii\db\ActiveRecord
{
    use DbConnection;
    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'product_report_data';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['system_event_process_id', 'brand_id', 'vendor_id', 'quantity', 'sales_rank', 'product_id_type', 'created_at', 'updated_at'], 'integer'],
            [['item_name', 'item_description'], 'string'],
            [['price', 'gst_slab', 'cogs', 'product_width', 'product_length', 'product_height', 'product_unit_weight', 'package_weight', 'storage_fee', 'fba_fee', 'commission_fee'], 'number'],
            [['marketplace_id', 'marketplace', 'listing_id', 'seller_sku', 'universal_sku', 'open_date', 'asin1', 'asin2', 'asin3', 'product_id', 'fulfillment_channel', 'merchant_shipping_group', 'source'], 'string', 'max' => 100],
            [['status'], 'string', 'max' => 50],
            [['image_url', 'zshop_shipping_fee', 'item_note', 'item_condition', 'zshop_category1', 'zshop_browse_path', 'zshop_storefront_feature', 'will_ship_internationally', 'expedited_shipping', 'zshop_boldface', 'bid_for_featured_placement', 'add_delete', 'pending_quantity'], 'string', 'max' => 255],
            [['item_is_marketplace'], 'string', 'max' => 10],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'system_event_process_id' => 'System Event Process ID',
            'brand_id' => 'Brand ID',
            'vendor_id' => 'Vendor ID',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'item_name' => 'Item Name',
            'item_description' => 'Item Description',
            'status' => 'Status',
            'listing_id' => 'Listing ID',
            'seller_sku' => 'Seller Sku',
            'universal_sku' => 'Universal Sku',
            'price' => 'Price',
            'gst_slab' => 'Gst Slab',
            'cogs' => 'Cogs',
            'quantity' => 'Quantity',
            'sales_rank' => 'Sales Rank',
            'open_date' => 'Open Date',
            'image_url' => 'Image Url',
            'item_is_marketplace' => 'Item Is Marketplace',
            'product_id_type' => 'Product Id Type',
            'zshop_shipping_fee' => 'Zshop Shipping Fee',
            'item_note' => 'Item Note',
            'item_condition' => 'Item Condition',
            'zshop_category1' => 'Zshop Category 1',
            'zshop_browse_path' => 'Zshop Browse Path',
            'zshop_storefront_feature' => 'Zshop Storefront Feature',
            'asin1' => 'Asin 1',
            'asin2' => 'Asin 2',
            'asin3' => 'Asin 3',
            'will_ship_internationally' => 'Will Ship Internationally',
            'expedited_shipping' => 'Expedited Shipping',
            'zshop_boldface' => 'Zshop Boldface',
            'product_id' => 'Product ID',
            'bid_for_featured_placement' => 'Bid For Featured Placement',
            'add_delete' => 'Add Delete',
            'pending_quantity' => 'Pending Quantity',
            'fulfillment_channel' => 'Fulfillment Channel',
            'merchant_shipping_group' => 'Merchant Shipping Group',
            'product_width' => 'Product Width',
            'product_length' => 'Product Length',
            'product_height' => 'Product Height',
            'product_unit_weight' => 'Product Unit Weight',
            'package_weight' => 'Package Weight',
            'storage_fee' => 'Storage Fee',
            'fba_fee' => 'Fba Fee',
            'commission_fee' => 'Commission Fee',
            'source' => 'Source',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }

    /**
     * Get Recommendation Alerts
     */
    public function getRecommendationAlertsData($user, $marketplaceId = null)
    {
        $alertData = [];
        if(!empty($user->db_name)) {
            $dbHelperObj = (new DbHelper());
            $dbConnection = $dbHelperObj->getUserDBConnection($user);
            $dbConnection->open();

            $startDate = date('Y-m-d', strtotime('-6 days', time()));
            $endDate = date('Y-m-d');

            $alertData = $dbConnection->createCommand("SELECT 
            count(id) as total_product,
            count(CASE WHEN stock_availability = 0 THEN 1 END) as out_of_stock,
            count(CASE WHEN is_non_advertised = 1 THEN 1 END) as non_advertised,
            (SELECT COUNT(*) FROM (SELECT id FROM product_offer_data WHERE buy_box_status = 'False' ) AS subquery ) as buyBox_affected_products,
            (SELECT COUNT(*) FROM (SELECT asin1 FROM product_report_data WHERE marketplace_id = '{$marketplaceId}' GROUP BY asin1 HAVING COUNT(DISTINCT seller_sku) > 1) AS subquery ) AS diff_sku_of_same_asin,
            count(CASE WHEN ineligible_status != 'ELIGIBLE' THEN 1 END) as ineligible_ads,
            (SELECT COUNT(*) FROM (SELECT id FROM payment_billing_notifications ) AS subquery ) as payment_billing_notifications,
            (SELECT COUNT(*) FROM (SELECT id FROM acos_increasing_by_higher_margin WHERE current_acos > previous_acos AND date >= '{$startDate}' AND date <= '{$endDate}' AND marketplace_id = '{$marketplaceId}' ) AS subquery ) as acos_increasing_by_higher_margin,
            (SELECT COUNT(*) FROM (SELECT id FROM negative_seller_feedbacks ) AS subquery ) as negative_seller_feedbacks,
            (SELECT COUNT(*) FROM (SELECT id FROM adv_performance_reduced WHERE current_sales > previous_sales AND date >= '{$startDate}' AND date <= '{$endDate}' AND marketplace_id = '{$marketplaceId}' ) AS subquery ) as adv_performance_reduced,
            count(CASE WHEN status != 'Active' THEN 1 END) as product_issue_duration,
            (SELECT COUNT(*) FROM (SELECT id FROM product_report_data WHERE price != new_price AND marketplace_id = '{$marketplaceId}' ) AS subquery ) as sales_price_changes
            FROM `product_report_data` WHERE marketplace_id = '{$marketplaceId}' ")->queryOne();

            $dbConnection->close();
        }
        return $alertData;
    }


}
