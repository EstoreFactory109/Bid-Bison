<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "sbv_campaigns_report".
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
 * @property int|null $impressions
 * @property int|null $clicks
 * @property float|null $cost
 * @property float|null $attributed_sales_14d
 * @property float|null $attributed_sales_14d_same_sku
 * @property int|null $attributed_conversions_14d
 * @property int|null $attributed_conversions_14d_same_sku
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $profile_id
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class SbvCampaignsReport extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'sbv_campaigns_report';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['system_event_process_id', 'brand_id', 'impressions', 'clicks', 'attributed_conversions_14d', 'attributed_conversions_14d_same_sku', 'created_at', 'updated_at'], 'integer'],
            [['report_date'], 'safe'],
            [['campaign_budget', 'cost', 'attributed_sales_14d', 'attributed_sales_14d_same_sku'], 'number'],
            [['campaign_name', 'campaign_id', 'profile_id'], 'string', 'max' => 255],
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
            'impressions' => 'Impressions',
            'clicks' => 'Clicks',
            'cost' => 'Cost',
            'attributed_sales_14d' => 'Attributed Sales 14d',
            'attributed_sales_14d_same_sku' => 'Attributed Sales 14d Same Sku',
            'attributed_conversions_14d' => 'Attributed Conversions 14d',
            'attributed_conversions_14d_same_sku' => 'Attributed Conversions 14d Same Sku',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'profile_id' => 'Profile ID',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
