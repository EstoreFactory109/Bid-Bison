<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "all_campaign_list".
 *
 * @property int $id
 * @property string|null $ad_type
 * @property string|null $campaign_id
 * @property string|null $portfolio_id
 * @property string|null $campaign_name
 * @property string|null $start_date
 * @property string|null $end_date
 * @property string|null $state
 * @property string|null $delivery_status
 * @property string|null $bid_strategy
 * @property string|null $placement_bid_adjustments
 * @property string|null $recurrence_time_period
 * @property string|null $budget_type
 * @property float|null $budget_amount
 * @property string|null $budget_currency
 * @property string|null $targeting_settings
 * @property string|null $creation_date_time
 * @property string|null $last_updated_date_time
 * @property string|null $marketplace
 * @property string|null $marketplace_id
 * @property string|null $profile_id
 * @property int|null $status
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class AllCampaignList extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'all_campaign_list';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['start_date', 'end_date'], 'safe'],
            [['placement_bid_adjustments'], 'string'],
            [['budget_amount', 'top_of_search_placement', 'product_pages_placement', 'rest_of_search_placement'], 'number'],
            [['status', 'created_at', 'updated_at'], 'integer'],
            [['ad_type', 'campaign_id', 'bid_strategy', 'marketplace', 'marketplace_id', 'profile_id', 'portfolio_id', 'bidding_strategy_type'], 'string', 'max' => 100],
            [['campaign_name'], 'string', 'max' => 150],
            [['state', 'delivery_status'], 'string', 'max' => 30],
            [['recurrence_time_period', 'budget_type', 'targeting_settings', 'creation_date_time', 'last_updated_date_time'], 'string', 'max' => 50],
            [['budget_currency'], 'string', 'max' => 20],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'ad_type' => 'Ad Type',
            'campaign_id' => 'Campaign ID',
            'portfolio_id' => 'Portfolio ID',
            'campaign_name' => 'Campaign Name',
            'start_date' => 'Start Date',
            'end_date' => 'End Date',
            'state' => 'State',
            'delivery_status' => 'Delivery Status',
            'bid_strategy' => 'Bid Strategy',
            'placement_bid_adjustments' => 'Placement Bid Adjustments',
            'recurrence_time_period' => 'Recurrence Time Period',
            'budget_type' => 'Budget Type',
            'budget_amount' => 'Budget Amount',
            'budget_currency' => 'Budget Currency',
            'targeting_settings' => 'Targeting Settings',
            'creation_date_time' => 'Creation Date Time',
            'last_updated_date_time' => 'Last Updated Date Time',
            'marketplace' => 'Marketplace',
            'marketplace_id' => 'Marketplace ID',
            'profile_id' => 'Profile ID',
            'status' => 'Status',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
