<?php

namespace app\modules\targeting\models;

use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "all_targeting_list".
 *
 * @property int $id
 * @property int|null $brand_id
 * @property string|null $report_date
 * @property string|null $keyword_id
 * @property string|null $keyword
 * @property string|null $ad_keyword_status
 * @property string|null $campaign_name
 * @property string|null $campaign_id
 * @property string|null $campaign_type
 * @property string|null $campaign_status
 * @property int|null $impressions
 * @property int|null $clicks
 * @property float|null $cost_per_click
 * @property float|null $click_through_rate
 * @property float|null $cost
 * @property float|null $purchases1d
 * @property float|null $purchases7d
 * @property float|null $purchases14d
 * @property float|null $purchases30d
 * @property float|null $sales1d
 * @property float|null $sales7d
 * @property float|null $sales14d
 * @property float|null $sales30d
 * @property string|null $portfolio_id
 * @property float|null $keyword_bid
 * @property string|null $ad_group_name
 * @property string|null $ad_group_id
 * @property string|null $keyword_type
 * @property string|null $match_type
 * @property string|null $targeting
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $region
 * @property string|null $profile_id
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class AllTargetingList extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'all_targeting_list';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['brand_id', 'impressions', 'clicks', 'created_at', 'updated_at'], 'integer'],
            [['report_date'], 'safe'],
            [['cost_per_click', 'click_through_rate', 'cost', 'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d', 'sales1d', 'sales7d', 'sales14d', 'sales30d', 'keyword_bid'], 'number'],
            [['keyword_id', 'keyword', 'campaign_name', 'campaign_id', 'portfolio_id', 'ad_group_name', 'ad_group_id', 'profile_id'], 'string', 'max' => 255],
            [['ad_keyword_status', 'keyword_type', 'match_type', 'targeting', 'marketplace_id', 'marketplace', 'region'], 'string', 'max' => 100],
            [['campaign_type', 'campaign_status'], 'string', 'max' => 50],
            [['ACoS', 'RoAS', 'RoAS_per', 'SPC', 'CPC', 'CPM', 'SPM', 'CTR'], 'safe'],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'brand_id' => 'Brand ID',
            'report_date' => 'Report Date',
            'keyword_id' => 'Keyword ID',
            'keyword' => 'Keyword',
            'ad_keyword_status' => 'Ad Keyword Status',
            'campaign_name' => 'Campaign Name',
            'campaign_id' => 'Campaign ID',
            'campaign_type' => 'Campaign Type',
            'campaign_status' => 'Campaign Status',
            'impressions' => 'Impressions',
            'clicks' => 'Clicks',
            'cost_per_click' => 'Cost Per Click',
            'click_through_rate' => 'Click Through Rate',
            'cost' => 'Cost',
            'purchases1d' => 'Purchases1d',
            'purchases7d' => 'Purchases7d',
            'purchases14d' => 'Purchases14d',
            'purchases30d' => 'Purchases30d',
            'sales1d' => 'Sales1d',
            'sales7d' => 'Sales7d',
            'sales14d' => 'Sales14d',
            'sales30d' => 'Sales30d',
            'portfolio_id' => 'Portfolio ID',
            'keyword_bid' => 'Keyword Bid',
            'ad_group_name' => 'Ad Group Name',
            'ad_group_id' => 'Ad Group ID',
            'keyword_type' => 'Keyword Type',
            'match_type' => 'Match Type',
            'targeting' => 'Targeting',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'region' => 'Region',
            'profile_id' => 'Profile ID',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
