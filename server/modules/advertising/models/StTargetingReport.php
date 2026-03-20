<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "st_targeting_report".
 * @property int $id
 * @property int|null $system_event_process_id
 * @property int|null $brand_id
 * @property string|null $report_date
 * @property int|null $add_to_cart
 * @property int|null $add_to_cart_clicks
 * @property int|null $add_to_cart_views
 * @property int|null $branded_searches
 * @property int|null $branded_searches_clicks
 * @property int|null $branded_searches_views
 * @property float|null $click_through_rate
 * @property float|null $add_to_cart_rate
 * @property float|null $branded_search_rate
 * @property int|null $clicks
 * @property int|null $detail_page_views
 * @property int|null $detail_page_views_clicks
 * @property int|null $detail_page_views_views
 * @property int|null $impressions
 * @property int|null $impressions_views
 * @property float|null $cost
 * @property float|null $cost_per_thousand_impressions
 * @property int|null $new_to_brand_detail_page_views_clicks
 * @property int|null $new_to_brand_detail_page_views
 * @property int|null $new_to_brand_detail_page_view_views
 * @property int|null $new_to_brand_purchases
 * @property int|null $new_to_brand_purchases_clicks
 * @property int|null $new_to_brand_purchases_views
 * @property float|null $new_to_brand_sales
 * @property float|null $new_to_brand_sales_clicks
 * @property float|null $new_to_brand_sales_views
 * @property int|null $purchases
 * @property int|null $purchases_clicks
 * @property int|null $purchases_views
 * @property float|null $sales
 * @property float|null $sales_clicks
 * @property float|null $sales_views
 * @property int|null $units_sold
 * @property int|null $units_sold_clicks
 * @property int|null $units_sold_views
 * @property int|null $video_complete_views
 * @property int|null $video_first_quartile_views
 * @property float|null $video_midpoint_views
 * @property int|null $video_third_quartile_views
 * @property int|null $video_unmutes
 * @property float|null $view_ability_rate
 * @property float|null $view_click_through_rate
 * @property float|null $roas
 * @property string|null $keyword
 * @property float|null $keyword_bid
 * @property string|null $keyword_id
 * @property string|null $keyword_type
 * @property string|null $match_type
 * @property string|null $targeting_text
 * @property string|null $ad_keyword_status
 * @property string|null $sip_targeting_type
 * @property string|null $sip_medium
 * @property string|null $sip_destination
 * @property string|null $sip_destination_url
 * @property string|null $sip_placement
 * @property string|null $campaign_id
 * @property string|null $campaign_name
 * @property string|null $campaign_status
 * @property float|null $campaign_budget_amount
 * @property string|null $campaign_budget_type
 * @property string|null $campaign_budget_currency_code
 * @property int|null $portfolio_id
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $profile_id
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class StTargetingReport extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'st_targeting_report';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['system_event_process_id', 'brand_id', 'add_to_cart', 'add_to_cart_clicks', 'add_to_cart_views', 'branded_searches', 'branded_searches_clicks', 'branded_searches_views', 'clicks', 'detail_page_views', 'detail_page_views_clicks', 'detail_page_views_views', 'impressions', 'new_to_brand_detail_page_views_clicks', 'new_to_brand_detail_page_views', 'new_to_brand_detail_page_view_views', 'new_to_brand_purchases', 'new_to_brand_purchases_clicks', 'new_to_brand_purchases_views', 'portfolio_id', 'purchases', 'purchases_clicks', 'purchases_views', 'units_sold', 'units_sold_clicks', 'units_sold_views', 'video_complete_views', 'video_first_quartile_views', 'video_third_quartile_views', 'created_at', 'updated_at'], 'integer'],
            [['report_date'], 'safe'],
            [['click_through_rate', 'cost', 'cost_per_thousand_impressions', 'keyword_bid', 'new_to_brand_sales', 'new_to_brand_sales_clicks', 'new_to_brand_sales_views', 'roas', 'sales', 'sales_clicks', 'sales_views', 'video_midpoint_views', 'campaign_budget_amount'], 'number'],
            [['keyword', 'keyword_id', 'campaign_id', 'campaign_name', 'targeting_text', 'profile_id', 'sip_destination_url'], 'string', 'max' => 255],
            [['keyword_type', 'match_type', 'sip_targeting_type', 'sip_medium', 'sip_destination', 'sip_placement', 'ad_keyword_status', 'campaign_status', 'campaign_budget_type', 'campaign_budget_currency_code', 'marketplace_id', 'marketplace'], 'string', 'max' => 100],
            [['campaign_budget_currency_code', 'campaign_budget_type', 'campaign_status'], 'string', 'max' => 50],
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
            'add_to_cart' => 'Add To Cart',
            'add_to_cart_clicks' => 'Add To Cart Clicks',
            'add_to_cart_views' => 'Add To Cart Views',
            'branded_searches' => 'Branded Searches',
            'branded_searches_clicks' => 'Branded Searches Clicks',
            'branded_searches_views' => 'Branded Searches Views',
            'clicks' => 'Clicks',
            'click_through_rate' => 'Click Through Rate',
            'cost' => 'Cost',
            'cost_per_thousand_impressions' => 'Cost per 1000 Impressions',
            'detail_page_views' => 'Detail Page Views',
            'detail_page_views_clicks' => 'Detail Page Views Clicks',
            'detail_page_views_views' => 'Detail Page Views Views',
            'impressions' => 'Impressions',
            'keyword' => 'Keyword',
            'keyword_bid' => 'Keyword Bid',
            'keyword_id' => 'Keyword ID',
            'keyword_type' => 'Keyword Type',
            'match_type' => 'Match Type',
            'new_to_brand_detail_page_views_clicks' => 'NTB Detail Page Views Clicks',
            'new_to_brand_detail_page_views' => 'NTB Detail Page Views',
            'new_to_brand_detail_page_view_views' => 'NTB Detail Page View Views',
            'new_to_brand_purchases' => 'NTB Purchases',
            'new_to_brand_purchases_clicks' => 'NTB Purchases Clicks',
            'new_to_brand_purchases_views' => 'NTB Purchases Views',
            'new_to_brand_sales' => 'NTB Sales',
            'new_to_brand_sales_clicks' => 'NTB Sales Clicks',
            'new_to_brand_sales_views' => 'NTB Sales Views',
            'portfolio_id' => 'Portfolio ID',
            'purchases' => 'Purchases',
            'purchases_clicks' => 'Purchases Clicks',
            'purchases_views' => 'Purchases Views',
            'roas' => 'ROAS',
            'sales' => 'Sales',
            'sales_clicks' => 'Sales Clicks',
            'sales_views' => 'Sales Views',
            'targeting_text' => 'Targeting Text',
            'sip_targeting_type' => 'SIP Targeting Type',
            'sip_medium' => 'SIP Medium',
            'sip_destination' => 'SIP Destination',
            'sip_destination_url' => 'SIP Destination URL',
            'sip_placement' => 'SIP Placement',
            'units_sold' => 'Units Sold',
            'units_sold_clicks' => 'Units Sold Clicks',
            'units_sold_views' => 'Units Sold Views',
            'video_complete_views' => 'Video Complete Views',
            'video_first_quartile_views' => 'Video First Quartile Views',
            'video_midpoint_views' => 'Video Midpoint Views',
            'video_third_quartile_views' => 'Video Third Quartile Views',
            'ad_keyword_status' => 'Ad Keyword Status',
            'campaign_id' => 'Campaign ID',
            'campaign_name' => 'Campaign Name',
            'campaign_status' => 'Campaign Status',
            'campaign_budget_amount' => 'Campaign Budget Amount',
            'campaign_budget_type' => 'Campaign Budget Type',
            'campaign_budget_currency_code' => 'Campaign Budget Currency Code',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'profile_id' => 'Profile ID',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
