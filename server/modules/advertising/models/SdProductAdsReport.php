<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "sd_product_ads_report".
 *
 * @property int $id
 * @property int|null $system_event_process_id
 * @property int|null $brand_id
 * @property string|null $report_date
 * @property string|null $tactic_name
 * @property string|null $tactic_type
 * @property string|null $campaign_name
 * @property string|null $campaign_id
 * @property string|null $group_id
 * @property string|null $group_name
 * @property string|null $ad_id
 * @property string|null $currency
 * @property string|null $sku
 * @property string|null $asin
 * @property int|null $impressions
 * @property int|null $clicks
 * @property float|null $cost
 * @property float|null $attributed_conversions1d
 * @property float|null $attributed_conversions7d
 * @property float|null $attributed_conversions14d
 * @property float|null $attributed_conversions30d
 * @property float|null $attributed_conversions_1d_same_sku
 * @property float|null $attributed_conversions_7d_same_sku
 * @property float|null $attributed_conversions_14d_same_sku
 * @property float|null $attributed_conversions_30d_same_sku
 * @property float|null $attributed_units_ordered1d
 * @property float|null $attributed_units_ordered7d
 * @property float|null $attributed_units_ordered14d
 * @property float|null $attributed_units_ordered30d
 * @property float|null $attributed_sales1d
 * @property float|null $attributed_sales7d
 * @property float|null $attributed_sales14d
 * @property float|null $attributed_sales30d
 * @property float|null $attributed_sales_1d_same_sku
 * @property float|null $attributed_sales_7d_same_sku
 * @property float|null $attributed_sales_14d_same_sku
 * @property float|null $attributed_sales_30d_same_sku
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $region
 * @property string|null $profile_id
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class SdProductAdsReport extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'sd_product_ads_report';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['system_event_process_id', 'brand_id', 'impressions', 'clicks', 'created_at', 'updated_at'], 'integer'],
            [['report_date'], 'safe'],
            [['cost', 'attributed_conversions1d', 'attributed_conversions7d', 'attributed_conversions14d', 'attributed_conversions30d', 'attributed_conversions_1d_same_sku', 'attributed_conversions_7d_same_sku', 'attributed_conversions_14d_same_sku', 'attributed_conversions_30d_same_sku', 'attributed_units_ordered1d', 'attributed_units_ordered7d', 'attributed_units_ordered14d', 'attributed_units_ordered30d', 'attributed_sales1d', 'attributed_sales7d', 'attributed_sales14d', 'attributed_sales30d', 'attributed_sales_1d_same_sku', 'attributed_sales_7d_same_sku', 'attributed_sales_14d_same_sku', 'attributed_sales_30d_same_sku'], 'number'],
            [['tactic_name', 'tactic_type', 'sku', 'asin', 'marketplace_id', 'marketplace', 'region'], 'string', 'max' => 100],
            [['campaign_name', 'campaign_id', 'group_id', 'group_name', 'ad_id', 'profile_id'], 'string', 'max' => 255],
            [['currency'], 'string', 'max' => 50],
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
            'report_date' => 'Report Date',
            'tactic_name' => 'Tactic Name',
            'tactic_type' => 'Tactic Type',
            'campaign_name' => 'Campaign Name',
            'campaign_id' => 'Campaign ID',
            'group_id' => 'Group ID',
            'group_name' => 'Group Name',
            'ad_id' => 'Ad ID',
            'currency' => 'Currency',
            'sku' => 'Sku',
            'asin' => 'Asin',
            'impressions' => 'Impressions',
            'clicks' => 'Clicks',
            'cost' => 'Cost',
            'attributed_conversions1d' => 'Attributed Conversions1d',
            'attributed_conversions7d' => 'Attributed Conversions7d',
            'attributed_conversions14d' => 'Attributed Conversions14d',
            'attributed_conversions30d' => 'Attributed Conversions30d',
            'attributed_conversions_1d_same_sku' => 'Attributed Conversions 1d Same Sku',
            'attributed_conversions_7d_same_sku' => 'Attributed Conversions 7d Same Sku',
            'attributed_conversions_14d_same_sku' => 'Attributed Conversions 14d Same Sku',
            'attributed_conversions_30d_same_sku' => 'Attributed Conversions 30d Same Sku',
            'attributed_units_ordered1d' => 'Attributed Units Ordered1d',
            'attributed_units_ordered7d' => 'Attributed Units Ordered7d',
            'attributed_units_ordered14d' => 'Attributed Units Ordered14d',
            'attributed_units_ordered30d' => 'Attributed Units Ordered30d',
            'attributed_sales1d' => 'Attributed Sales1d',
            'attributed_sales7d' => 'Attributed Sales7d',
            'attributed_sales14d' => 'Attributed Sales14d',
            'attributed_sales30d' => 'Attributed Sales30d',
            'attributed_sales_1d_same_sku' => 'Attributed Sales 1d Same Sku',
            'attributed_sales_7d_same_sku' => 'Attributed Sales 7d Same Sku',
            'attributed_sales_14d_same_sku' => 'Attributed Sales 14d Same Sku',
            'attributed_sales_30d_same_sku' => 'Attributed Sales 30d Same Sku',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'region' => 'Region',
            'profile_id' => 'Profile ID',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
