<?php

namespace app\modules\report\models;

use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "order_report_data".
 *
 * @property int $id
 * @property int|null $system_event_process_id
 * @property int|null $brand_id
 * @property string|null $amazon_order_id
 * @property string|null $merchant_order_id
 * @property string|null $purchase_date
 * @property string|null $purchase_date_n
 * @property string|null $last_updated_date
 * @property string|null $order_status
 * @property string|null $item_status
 * @property string|null $fulfillment_channel
 * @property string|null $sales_channel
 * @property string|null $order_channel
 * @property string|null $url
 * @property string|null $ship_service_level
 * @property string|null $product_name
 * @property string|null $sku
 * @property string|null $asin
 * @property int|null $quantity
 * @property string|null $currency
 * @property float|null $item_cog
 * @property float|null $item_vat
 * @property float|null $item_price
 * @property float|null $item_tax
 * @property string|null $vat_type
 * @property float|null $shipping_price
 * @property float|null $shipping_tax
 * @property float|null $gift_wrap_price
 * @property float|null $gift_wrap_tax
 * @property float|null $item_promotion_discount
 * @property float|null $ship_promotion_discount
 * @property string|null $ship_city
 * @property string|null $ship_state
 * @property string|null $ship_postal_code
 * @property string|null $ship_country
 * @property string|null $promotion_ids
 * @property string|null $is_business_order
 * @property string|null $purchase_order_number
 * @property string|null $price_designation
 * @property string|null $region
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property int|null $created_at
 * @property int|null $updated_at
 * @property int|null $status
 */
class OrderReportData extends \yii\db\ActiveRecord
{
    use DbConnection;
    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'order_report_data';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['system_event_process_id', 'brand_id', 'quantity', 'created_at', 'updated_at', 'status'], 'integer'],
            [['purchase_date_n'], 'safe'],
            [['item_cog', 'item_vat', 'item_price', 'item_tax', 'shipping_price', 'shipping_tax', 'gift_wrap_price', 'gift_wrap_tax', 'item_promotion_discount', 'ship_promotion_discount'], 'number'],
            [['amazon_order_id', 'merchant_order_id', 'sku', 'vat_type', 'purchase_order_number', 'price_designation', 'region', 'marketplace_id', 'marketplace'], 'string', 'max' => 100],
            [['purchase_date', 'last_updated_date', 'order_status', 'item_status', 'fulfillment_channel', 'sales_channel', 'order_channel', 'ship_service_level', 'asin', 'ship_city', 'ship_state'], 'string', 'max' => 50],
            [['url', 'product_name', 'promotion_ids'], 'string', 'max' => 255],
            [['currency'], 'string', 'max' => 15],
            [['ship_postal_code', 'ship_country', 'is_business_order'], 'string', 'max' => 20],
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
            'amazon_order_id' => 'Amazon Order ID',
            'merchant_order_id' => 'Merchant Order ID',
            'purchase_date' => 'Purchase Date',
            'purchase_date_n' => 'Purchase Date N',
            'last_updated_date' => 'Last Updated Date',
            'order_status' => 'Order Status',
            'item_status' => 'Item Status',
            'fulfillment_channel' => 'Fulfillment Channel',
            'sales_channel' => 'Sales Channel',
            'order_channel' => 'Order Channel',
            'url' => 'Url',
            'ship_service_level' => 'Ship Service Level',
            'product_name' => 'Product Name',
            'sku' => 'Sku',
            'asin' => 'Asin',
            'quantity' => 'Quantity',
            'currency' => 'Currency',
            'item_cog' => 'Item Cog',
            'item_vat' => 'Item Vat',
            'item_price' => 'Item Price',
            'item_tax' => 'Item Tax',
            'vat_type' => 'Vat Type',
            'shipping_price' => 'Shipping Price',
            'shipping_tax' => 'Shipping Tax',
            'gift_wrap_price' => 'Gift Wrap Price',
            'gift_wrap_tax' => 'Gift Wrap Tax',
            'item_promotion_discount' => 'Item Promotion Discount',
            'ship_promotion_discount' => 'Ship Promotion Discount',
            'ship_city' => 'Ship City',
            'ship_state' => 'Ship State',
            'ship_postal_code' => 'Ship Postal Code',
            'ship_country' => 'Ship Country',
            'promotion_ids' => 'Promotion Ids',
            'is_business_order' => 'Is Business Order',
            'purchase_order_number' => 'Purchase Order Number',
            'price_designation' => 'Price Designation',
            'region' => 'Region',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
            'status' => 'Status',
        ];
    }
}
