<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "sp_search_term_report".
 *
 * @property int $id
 * @property int|null $system_event_process_id
 * @property int|null $brand_id
 * @property string|null $report_date
 * @property int|null $impressions
 * @property int|null $clicks
 * @property float|null $cost_per_click
 * @property float|null $click_through_rate
 * @property float|null $cost
 * @property float|null $purchases1d
 * @property float|null $purchases7d
 * @property float|null $purchases14d
 * @property float|null $purchases30d
 * @property float|null $purchases_same_sku1d
 * @property float|null $purchases_same_sku7d
 * @property float|null $purchases_same_sku14d
 * @property float|null $purchases_same_sku30d
 * @property float|null $units_sold_clicks1d
 * @property float|null $units_sold_clicks7d
 * @property float|null $units_sold_clicks14d
 * @property float|null $units_sold_clicks30d
 * @property float|null $sales1d
 * @property float|null $sales7d
 * @property float|null $sales14d
 * @property float|null $sales30d
 * @property float|null $attributed_sales_same_sku1d
 * @property float|null $attributed_sales_same_sku7d
 * @property float|null $attributed_sales_same_sku14d
 * @property float|null $attributed_sales_same_sku30d
 * @property float|null $units_sold_same_sku1d
 * @property float|null $units_sold_same_sku7d
 * @property float|null $units_sold_same_sku14d
 * @property float|null $units_sold_same_sku30d
 * @property float|null $kindle_edition_normalized_pages_read14d
 * @property float|null $kindle_edition_normalized_pages_royalties_14d
 * @property float|null $sales_other_sku7d
 * @property float|null $units_sold_other_sku7d
 * @property float|null $acos_clicks7d
 * @property float|null $acos_clicks14d
 * @property float|null $roas_clicks7d
 * @property float|null $roas_clicks14d
 * @property string|null $keyword_id
 * @property string|null $keyword
 * @property string|null $campaign_budget_currency_code
 * @property string|null $portfolio_id
 * @property string|null $campaign_name
 * @property string|null $search_term
 * @property string|null $campaign_id
 * @property string|null $campaign_status
 * @property float|null $campaign_budget_amount
 * @property string|null $campaign_budget_type
 * @property float|null $keyword_bid
 * @property string|null $ad_group_name
 * @property string|null $ad_group_id
 * @property string|null $keyword_type
 * @property string|null $match_type
 * @property string|null $targeting
 * @property string|null $ad_keyword_status
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $profile_id
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class SpSearchTermReport extends \yii\db\ActiveRecord
{
    use DbConnection;
    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'sp_search_term_report';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['system_event_process_id', 'brand_id', 'impressions', 'clicks', 'created_at', 'updated_at'], 'integer'],
            [['report_date'], 'safe'],
            [['cost_per_click', 'click_through_rate', 'cost', 'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d', 'purchases_same_sku1d', 'purchases_same_sku7d', 'purchases_same_sku14d', 'purchases_same_sku30d', 'units_sold_clicks1d', 'units_sold_clicks7d', 'units_sold_clicks14d', 'units_sold_clicks30d', 'sales1d', 'sales7d', 'sales14d', 'sales30d', 'attributed_sales_same_sku1d', 'attributed_sales_same_sku7d', 'attributed_sales_same_sku14d', 'attributed_sales_same_sku30d', 'units_sold_same_sku1d', 'units_sold_same_sku7d', 'units_sold_same_sku14d', 'units_sold_same_sku30d', 'kindle_edition_normalized_pages_read14d', 'kindle_edition_normalized_pages_royalties_14d', 'sales_other_sku7d', 'units_sold_other_sku7d', 'acos_clicks7d', 'acos_clicks14d', 'roas_clicks7d', 'roas_clicks14d', 'campaign_budget_amount', 'keyword_bid'], 'number'],
            [['keyword_id', 'keyword', 'portfolio_id', 'campaign_name', 'search_term', 'campaign_id', 'ad_group_name', 'ad_group_id', 'ad_keyword_status', 'profile_id'], 'string', 'max' => 255],
            [['campaign_budget_currency_code', 'campaign_status', 'campaign_budget_type'], 'string', 'max' => 50],
            [['keyword_type', 'match_type', 'targeting', 'marketplace_id', 'marketplace'], 'string', 'max' => 100],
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
            'impressions' => 'Impressions',
            'clicks' => 'Clicks',
            'cost_per_click' => 'Cost Per Click',
            'click_through_rate' => 'Click Through Rate',
            'cost' => 'Cost',
            'purchases1d' => 'Purchases1d',
            'purchases7d' => 'Purchases7d',
            'purchases14d' => 'Purchases14d',
            'purchases30d' => 'Purchases30d',
            'purchases_same_sku1d' => 'Purchases Same Sku1d',
            'purchases_same_sku7d' => 'Purchases Same Sku7d',
            'purchases_same_sku14d' => 'Purchases Same Sku14d',
            'purchases_same_sku30d' => 'Purchases Same Sku30d',
            'units_sold_clicks1d' => 'Units Sold Clicks1d',
            'units_sold_clicks7d' => 'Units Sold Clicks7d',
            'units_sold_clicks14d' => 'Units Sold Clicks14d',
            'units_sold_clicks30d' => 'Units Sold Clicks30d',
            'sales1d' => 'Sales1d',
            'sales7d' => 'Sales7d',
            'sales14d' => 'Sales14d',
            'sales30d' => 'Sales30d',
            'attributed_sales_same_sku1d' => 'Attributed Sales Same Sku1d',
            'attributed_sales_same_sku7d' => 'Attributed Sales Same Sku7d',
            'attributed_sales_same_sku14d' => 'Attributed Sales Same Sku14d',
            'attributed_sales_same_sku30d' => 'Attributed Sales Same Sku30d',
            'units_sold_same_sku1d' => 'Units Sold Same Sku1d',
            'units_sold_same_sku7d' => 'Units Sold Same Sku7d',
            'units_sold_same_sku14d' => 'Units Sold Same Sku14d',
            'units_sold_same_sku30d' => 'Units Sold Same Sku30d',
            'kindle_edition_normalized_pages_read14d' => 'Kindle Edition Normalized Pages Read14d',
            'kindle_edition_normalized_pages_royalties_14d' => 'Kindle Edition Normalized Pages Royalties 14d',
            'sales_other_sku7d' => 'Sales Other Sku7d',
            'units_sold_other_sku7d' => 'Units Sold Other Sku7d',
            'acos_clicks7d' => 'Acos Clicks7d',
            'acos_clicks14d' => 'Acos Clicks14d',
            'roas_clicks7d' => 'Roas Clicks7d',
            'roas_clicks14d' => 'Roas Clicks14d',
            'keyword_id' => 'Keyword ID',
            'keyword' => 'Keyword',
            'campaign_budget_currency_code' => 'Campaign Budget Currency Code',
            'portfolio_id' => 'Portfolio ID',
            'campaign_name' => 'Campaign Name',
            'search_term' => 'Search Term',
            'campaign_id' => 'Campaign ID',
            'campaign_status' => 'Campaign Status',
            'campaign_budget_amount' => 'Campaign Budget Amount',
            'campaign_budget_type' => 'Campaign Budget Type',
            'keyword_bid' => 'Keyword Bid',
            'ad_group_name' => 'Ad Group Name',
            'ad_group_id' => 'Ad Group ID',
            'keyword_type' => 'Keyword Type',
            'match_type' => 'Match Type',
            'targeting' => 'Targeting',
            'ad_keyword_status' => 'Ad Keyword Status',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'profile_id' => 'Profile ID',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
