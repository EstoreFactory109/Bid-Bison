<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "st_campaigns_report".
 *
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
 * @property int|null $clicks
 * @property float|null $click_through_rate
 * @property float|null $cost
 * @property float|null $cost_per_thousand_impressions
 * @property int|null $detail_page_views
 * @property int|null $detail_page_views_clicks
 * @property int|null $detail_page_views_views
 * @property int|null $impressions
 * @property int|null $new_to_brand_detail_page_views_clicks
 * @property int|null $new_to_brand_detail_page_views
 * @property int|null $new_to_brand_detail_page_view_views
 * @property int|null $new_to_brand_purchases
 * @property int|null $new_to_brand_purchases_clicks
 * @property int|null $new_to_brand_purchases_views
 * @property float|null $new_to_brand_sales
 * @property float|null $new_to_brand_sales_clicks
 * @property float|null $new_to_brand_sales_views
 * @property int|null $portfolio_id
 * @property int|null $purchases
 * @property int|null $purchases_clicks
 * @property int|null $purchases_views
 * @property float|null $roas
 * @property float|null $sales
 * @property float|null $sales_clicks
 * @property float|null $sales_views
 * @property int|null $units_sold
 * @property int|null $units_sold_clicks
 * @property int|null $units_sold_views
 * @property int|null $video_complete_views
 * @property int|null $video_first_quartile_views
 * @property int|null $video_midpoint_views
 * @property int|null $video_third_quartile_views
 * @property string|null $campaign_id
 * @property string|null $campaign_name
 * @property string|null $campaign_status
 * @property float|null $campaign_budget_amount
 * @property string|null $campaign_budget_type
 * @property string|null $campaign_budget_currency_code
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $profile_id
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class StCampaignsReport extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'st_campaigns_report';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['system_event_process_id', 'brand_id', 'add_to_cart', 'add_to_cart_clicks', 'add_to_cart_views', 'branded_searches', 'branded_searches_clicks', 'branded_searches_views', 'clicks', 'detail_page_views', 'detail_page_views_clicks', 'detail_page_views_views', 'impressions', 'new_to_brand_detail_page_views_clicks', 'new_to_brand_detail_page_views', 'new_to_brand_detail_page_view_views', 'new_to_brand_purchases', 'new_to_brand_purchases_clicks', 'new_to_brand_purchases_views', 'portfolio_id', 'purchases', 'purchases_clicks', 'purchases_views', 'units_sold', 'units_sold_clicks', 'units_sold_views', 'video_complete_views', 'video_first_quartile_views', 'video_midpoint_views', 'video_third_quartile_views', 'created_at', 'updated_at'], 'integer'],
            [['report_date'], 'safe'],
            [['click_through_rate', 'cost', 'cost_per_thousand_impressions', 'new_to_brand_sales', 'new_to_brand_sales_clicks', 'new_to_brand_sales_views', 'roas', 'sales', 'sales_clicks', 'sales_views', 'campaign_budget_amount'], 'number'],
            [['campaign_id', 'campaign_name', 'profile_id'], 'string', 'max' => 255],
            [['campaign_status', 'campaign_budget_type', 'campaign_budget_currency_code'], 'string', 'max' => 50],
            [['marketplace_id', 'marketplace'], 'string', 'max' => 100],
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
            'cost_per_thousand_impressions' => 'Cost Per Thousand Impressions',
            'detail_page_views' => 'Detail Page Views',
            'detail_page_views_clicks' => 'Detail Page Views Clicks',
            'detail_page_views_views' => 'Detail Page Views Views',
            'impressions' => 'Impressions',
            'new_to_brand_detail_page_views_clicks' => 'New To Brand Detail Page Views Clicks',
            'new_to_brand_detail_page_views' => 'New To Brand Detail Page Views',
            'new_to_brand_detail_page_view_views' => 'New To Brand Detail Page View Views',
            'new_to_brand_purchases' => 'New To Brand Purchases',
            'new_to_brand_purchases_clicks' => 'New To Brand Purchases Clicks',
            'new_to_brand_purchases_views' => 'New To Brand Purchases Views',
            'new_to_brand_sales' => 'New To Brand Sales',
            'new_to_brand_sales_clicks' => 'New To Brand Sales Clicks',
            'new_to_brand_sales_views' => 'New To Brand Sales Views',
            'portfolio_id' => 'Portfolio ID',
            'purchases' => 'Purchases',
            'purchases_clicks' => 'Purchases Clicks',
            'purchases_views' => 'Purchases Views',
            'roas' => 'Roas',
            'sales' => 'Sales',
            'sales_clicks' => 'Sales Clicks',
            'sales_views' => 'Sales Views',
            'units_sold' => 'Units Sold',
            'units_sold_clicks' => 'Units Sold Clicks',
            'units_sold_views' => 'Units Sold Views',
            'video_complete_views' => 'Video Complete Views',
            'video_first_quartile_views' => 'Video First Quartile Views',
            'video_midpoint_views' => 'Video Midpoint Views',
            'video_third_quartile_views' => 'Video Third Quartile Views',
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
