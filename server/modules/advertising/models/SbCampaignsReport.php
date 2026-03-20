<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "sb_campaigns_report".
 *
 * @property int $id
 * @property int|null $system_event_process_id
 * @property int|null $brand_id
 * @property string|null $report_date
 * @property string|null $campaign_name
 * @property string|null $campaign_id
 * @property string|null $campaign_status
 * @property float|null $campaign_budget
 * @property string|null $campaign_budget_type
 * @property string|null $campaign_rule_based_budget
 * @property string|null $applicable_budget_ruleId
 * @property string|null $applicable_budget_rule_name
 * @property int|null $impressions
 * @property int|null $clicks
 * @property float|null $cost
 * @property int|null $attributed_detail_page_views_clicks_14d
 * @property float|null $attributed_sales_14d
 * @property float|null $attributed_sales_14d_same_sku
 * @property int|null $attributed_conversions_14d
 * @property int|null $attributed_conversions_14d_same_sku
 * @property float|null $attributed_orders_new_to_brand_14d
 * @property float|null $attributed_orders_new_to_brand_percentage_14d
 * @property float|null $attributed_order_rate_new_to_brand_14d
 * @property float|null $attributed_sales_new_to_brand_14d
 * @property float|null $attributed_sales_new_to_brand_percentage_14d
 * @property int|null $attributed_units_ordered_new_to_brand_14d
 * @property int|null $attributed_units_ordered_new_to_brand_percentage_14d
 * @property int|null $units_sold_14d
 * @property int|null $dpv_14d
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $profile_id
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class SbCampaignsReport extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'sb_campaigns_report';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['system_event_process_id', 'brand_id', 'impressions', 'clicks', 'attributed_detail_page_views_clicks_14d', 'attributed_conversions_14d', 'attributed_conversions_14d_same_sku', 'attributed_units_ordered_new_to_brand_14d', 'attributed_units_ordered_new_to_brand_percentage_14d', 'units_sold_14d', 'dpv_14d', 'created_at', 'updated_at'], 'integer'],
            [['report_date'], 'safe'],
            [['campaign_budget', 'cost', 'attributed_sales_14d', 'attributed_sales_14d_same_sku', 'attributed_orders_new_to_brand_14d', 'attributed_orders_new_to_brand_percentage_14d', 'attributed_order_rate_new_to_brand_14d', 'attributed_sales_new_to_brand_14d', 'attributed_sales_new_to_brand_percentage_14d'], 'number'],
            [['campaign_name', 'campaign_id', 'campaign_rule_based_budget', 'applicable_budget_ruleId', 'applicable_budget_rule_name', 'profile_id'], 'string', 'max' => 255],
            [['campaign_status'], 'string', 'max' => 50],
            [['campaign_budget_type', 'marketplace_id', 'marketplace'], 'string', 'max' => 100],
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
            'campaign_name' => 'Campaign Name',
            'campaign_id' => 'Campaign ID',
            'campaign_status' => 'Campaign Status',
            'campaign_budget' => 'Campaign Budget',
            'campaign_budget_type' => 'Campaign Budget Type',
            'campaign_rule_based_budget' => 'Campaign Rule Based Budget',
            'applicable_budget_ruleId' => 'Applicable Budget Rule ID',
            'applicable_budget_rule_name' => 'Applicable Budget Rule Name',
            'impressions' => 'Impressions',
            'clicks' => 'Clicks',
            'cost' => 'Cost',
            'attributed_detail_page_views_clicks_14d' => 'Attributed Detail Page Views Clicks 14d',
            'attributed_sales_14d' => 'Attributed Sales 14d',
            'attributed_sales_14d_same_sku' => 'Attributed Sales 14d Same Sku',
            'attributed_conversions_14d' => 'Attributed Conversions 14d',
            'attributed_conversions_14d_same_sku' => 'Attributed Conversions 14d Same Sku',
            'attributed_orders_new_to_brand_14d' => 'Attributed Orders New To Brand 14d',
            'attributed_orders_new_to_brand_percentage_14d' => 'Attributed Orders New To Brand Percentage 14d',
            'attributed_order_rate_new_to_brand_14d' => 'Attributed Order Rate New To Brand 14d',
            'attributed_sales_new_to_brand_14d' => 'Attributed Sales New To Brand 14d',
            'attributed_sales_new_to_brand_percentage_14d' => 'Attributed Sales New To Brand Percentage 14d',
            'attributed_units_ordered_new_to_brand_14d' => 'Attributed Units Ordered New To Brand 14d',
            'attributed_units_ordered_new_to_brand_percentage_14d' => 'Attributed Units Ordered New To Brand Percentage 14d',
            'units_sold_14d' => 'Units Sold 14d',
            'dpv_14d' => 'Dpv 14d',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'profile_id' => 'Profile ID',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
