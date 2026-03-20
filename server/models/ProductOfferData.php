<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "product_offer_data".
 *
 * @property int $id
 * @property string|null $sku
 * @property string|null $asin
 * @property string|null $seller_id
 * @property float|null $buy_box_price
 * @property string|null $buy_box_status
 * @property string|null $reflected_date
 * @property string|null $update_date
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $region
 * @property int|null $created_at
 * @property int|null $updated_at
 * @property int|null $status
 */
class ProductOfferData extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'product_offer_data';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['buy_box_price'], 'number'],
            [['reflected_date', 'update_date'], 'safe'],
            [['created_at', 'updated_at', 'status'], 'integer'],
            [['sku', 'asin', 'seller_id', 'marketplace_id', 'marketplace', 'region'], 'string', 'max' => 100],
            [['buy_box_status'], 'string', 'max' => 50],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'sku' => 'Sku',
            'asin' => 'Asin',
            'seller_id' => 'Seller ID',
            'buy_box_price' => 'Buy Box Price',
            'buy_box_status' => 'Buy Box Status',
            'reflected_date' => 'Reflected Date',
            'update_date' => 'Update Date',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'region' => 'Region',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
            'status' => 'Status',
        ];
    }
}
