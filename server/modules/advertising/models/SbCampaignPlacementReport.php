<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "sb_campaign_placement_report".
 *
 * @property int $id
 * @property int|null $system_event_process_id
 * @property int|null $brand_id
 * @property string|null $report_date
 * @property int|null $add_to_cart
 * @property int|null $add_to_cart_clicks
 * @property float|null $add_to_cart_rate
 * @property int|null $branded_searches
 * @property int|null $branded_searches_clicks
 * @property float|null $campaign_budget_amount
 * @property string|null $campaign_budget_currency_code
 * @property string|null $campaign_budget_type
 * @property string|null $campaign_id
 * @property string|null $campaign_name
 * @property string|null $campaign_status
 * @property string|null $placement_classification
 * @property int|null $clicks
 * @property float|null $cost
 * @property string|null $cost_type
 * @property int|null $detail_page_views
 * @property int|null $detail_page_views_clicks
 * @property float|null $e_cp_add_to_cart
 * @property int|null $impressions
 * @property float|null $new_to_brand_detail_page_view_rate
 * @property int|null $new_to_brand_detail_page_views
 * @property int|null $new_to_brand_detail_page_views_clicks
 * @property float|null $new_to_brand_ecp_detail_page_view
 * @property int|null $new_to_brand_purchases
 * @property int|null $new_to_brand_purchases_clicks
 * @property float|null $new_to_brand_purchases_percentage
 * @property float|null $new_to_brand_purchases_rate
 * @property float|null $new_to_brand_sales
 * @property float|null $new_to_brand_sales_clicks
 * @property float|null $new_to_brand_sales_percentage
 * @property int|null $new_to_brand_units_sold
 * @property int|null $new_to_brand_units_sold_clicks
 * @property float|null $new_to_brand_units_sold_percentage
 * @property int|null $purchases
 * @property int|null $purchases_clicks
 * @property int|null $purchases_promoted
 * @property float|null $sales
 * @property float|null $sales_clicks
 * @property float|null $sales_promoted
 * @property int|null $units_sold
 * @property int|null $units_sold_clicks
 * @property float|null $video5_second_view_rate
 * @property int|null $video5_second_views
 * @property int|null $video_complete_views
 * @property int|null $video_first_quartile_views
 * @property int|null $video_midpoint_views
 * @property int|null $video_third_quartile_views
 * @property int|null $video_unmutes
 * @property float|null $viewability_rate
 * @property int|null $viewable_impressions
 * @property float|null $view_click_through_rate
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $profile_id
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class SbCampaignPlacementReport extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'sb_campaign_placement_report';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['system_event_process_id', 'brand_id', 'add_to_cart', 'add_to_cart_clicks', 'branded_searches', 'branded_searches_clicks', 'clicks', 'detail_page_views', 'detail_page_views_clicks', 'impressions', 'new_to_brand_detail_page_views', 'new_to_brand_detail_page_views_clicks', 'new_to_brand_purchases', 'new_to_brand_purchases_clicks', 'new_to_brand_units_sold', 'new_to_brand_units_sold_clicks', 'purchases', 'purchases_clicks', 'purchases_promoted', 'units_sold', 'units_sold_clicks', 'video5_second_views', 'video_complete_views', 'video_first_quartile_views', 'video_midpoint_views', 'video_third_quartile_views', 'video_unmutes', 'viewable_impressions', 'created_at', 'updated_at'], 'integer'],
            [['report_date'], 'safe'],
            [['add_to_cart_rate', 'campaign_budget_amount', 'cost', 'e_cp_add_to_cart', 'new_to_brand_detail_page_view_rate', 'new_to_brand_ecp_detail_page_view', 'new_to_brand_purchases_percentage', 'new_to_brand_purchases_rate', 'new_to_brand_sales', 'new_to_brand_sales_clicks', 'new_to_brand_sales_percentage', 'new_to_brand_units_sold_percentage', 'sales', 'sales_clicks', 'sales_promoted', 'video5_second_view_rate', 'viewability_rate', 'view_click_through_rate'], 'number'],
            [['campaign_budget_currency_code', 'campaign_budget_type', 'campaign_status', 'cost_type'], 'string', 'max' => 50],
            [['campaign_id', 'campaign_name', 'placement_classification', 'profile_id'], 'string', 'max' => 255],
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
            'add_to_cart_rate' => 'Add To Cart Rate',
            'branded_searches' => 'Branded Searches',
            'branded_searches_clicks' => 'Branded Searches Clicks',
            'campaign_budget_amount' => 'Campaign Budget Amount',
            'campaign_budget_currency_code' => 'Campaign Budget Currency Code',
            'campaign_budget_type' => 'Campaign Budget Type',
            'campaign_id' => 'Campaign ID',
            'campaign_name' => 'Campaign Name',
            'campaign_status' => 'Campaign Status',
            'placement_classification' => 'Placement Classification',
            'clicks' => 'Clicks',
            'cost' => 'Cost',
            'cost_type' => 'Cost Type',
            'detail_page_views' => 'Detail Page Views',
            'detail_page_views_clicks' => 'Detail Page Views Clicks',
            'e_cp_add_to_cart' => 'E Cp Add To Cart',
            'impressions' => 'Impressions',
            'new_to_brand_detail_page_view_rate' => 'New To Brand Detail Page View Rate',
            'new_to_brand_detail_page_views' => 'New To Brand Detail Page Views',
            'new_to_brand_detail_page_views_clicks' => 'New To Brand Detail Page Views Clicks',
            'new_to_brand_ecp_detail_page_view' => 'New To Brand Ecp Detail Page View',
            'new_to_brand_purchases' => 'New To Brand Purchases',
            'new_to_brand_purchases_clicks' => 'New To Brand Purchases Clicks',
            'new_to_brand_purchases_percentage' => 'New To Brand Purchases Percentage',
            'new_to_brand_purchases_rate' => 'New To Brand Purchases Rate',
            'new_to_brand_sales' => 'New To Brand Sales',
            'new_to_brand_sales_clicks' => 'New To Brand Sales Clicks',
            'new_to_brand_sales_percentage' => 'New To Brand Sales Percentage',
            'new_to_brand_units_sold' => 'New To Brand Units Sold',
            'new_to_brand_units_sold_clicks' => 'New To Brand Units Sold Clicks',
            'new_to_brand_units_sold_percentage' => 'New To Brand Units Sold Percentage',
            'purchases' => 'Purchases',
            'purchases_clicks' => 'Purchases Clicks',
            'purchases_promoted' => 'Purchases Promoted',
            'sales' => 'Sales',
            'sales_clicks' => 'Sales Clicks',
            'sales_promoted' => 'Sales Promoted',
            'units_sold' => 'Units Sold',
            'units_sold_clicks' => 'Units Sold Clicks',
            'video5_second_view_rate' => 'Video5 Second View Rate',
            'video5_second_views' => 'Video5 Second Views',
            'video_complete_views' => 'Video Complete Views',
            'video_first_quartile_views' => 'Video First Quartile Views',
            'video_midpoint_views' => 'Video Midpoint Views',
            'video_third_quartile_views' => 'Video Third Quartile Views',
            'video_unmutes' => 'Video Unmutes',
            'viewability_rate' => 'Viewability Rate',
            'viewable_impressions' => 'Viewable Impressions',
            'view_click_through_rate' => 'View Click Through Rate',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'profile_id' => 'Profile ID',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
