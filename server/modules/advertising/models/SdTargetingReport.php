<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "sd_targeting_report".
 *
 * @property int $id
 * @property int|null $system_event_process_id
 * @property int|null $brand_id
 * @property string|null $report_date
 * @property int|null $add_to_cart
 * @property int|null $add_to_cart_clicks
 * @property float|null $add_to_cart_rate
 * @property int|null $add_to_cart_views
 * @property string|null $ad_group_id
 * @property string|null $ad_group_name
 * @property int|null $branded_searches
 * @property int|null $branded_searches_clicks
 * @property int|null $branded_searches_views
 * @property float|null $branded_search_rate
 * @property string|null $campaign_budget_currency_code
 * @property string|null $campaign_id
 * @property string|null $campaign_name
 * @property int|null $clicks
 * @property float|null $cost
 * @property int|null $detail_page_views
 * @property int|null $detail_page_views_clicks
 * @property float|null $e_cp_add_to_cart
 * @property float|null $e_cp_brand_search
 * @property int|null $impressions
 * @property int|null $impressions_views
 * @property int|null $lead_form_opens
 * @property int|null $leads
 * @property int|null $link_outs
 * @property int|null $new_to_brand_purchases
 * @property int|null $new_to_brand_purchases_clicks
 * @property int|null $new_to_brand_sales
 * @property float|null $new_to_brand_sales_clicks
 * @property int|null $new_to_brand_units_sold
 * @property int|null $new_to_brand_units_sold_clicks
 * @property int|null $purchases
 * @property int|null $purchases_clicks
 * @property int|null $purchases_promoted_clicks
 * @property float|null $sales
 * @property float|null $sales_clicks
 * @property float|null $sales_promoted_clicks
 * @property string|null $targeting_expression
 * @property string|null $targeting_id
 * @property string|null $targeting_text
 * @property int|null $units_sold
 * @property int|null $units_sold_clicks
 * @property int|null $video_complete_views
 * @property string|null $ad_keyword_status
 * @property int|null $new_to_brand_detail_page_view_clicks
 * @property float|null $new_to_brand_detail_page_view_rate
 * @property int|null $new_to_brand_detail_page_views
 * @property int|null $new_to_brand_detail_page_view_views
 * @property int|null $new_to_brand_ecp_detail_page_view
 * @property int|null $video_first_quartile_views
 * @property float|null $video_midpoint_views
 * @property int|null $video_third_quartile_views
 * @property int|null $video_unmutes
 * @property float|null $view_ability_rate
 * @property float|null $view_click_through_rate
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $profile_id
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class SdTargetingReport extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'sd_targeting_report';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['system_event_process_id', 'brand_id', 'add_to_cart', 'add_to_cart_clicks', 'add_to_cart_views', 'branded_searches', 'branded_searches_clicks', 'branded_searches_views', 'clicks', 'detail_page_views', 'detail_page_views_clicks', 'impressions', 'impressions_views', 'lead_form_opens', 'leads', 'link_outs', 'new_to_brand_purchases', 'new_to_brand_purchases_clicks', 'new_to_brand_sales', 'new_to_brand_units_sold', 'new_to_brand_units_sold_clicks', 'purchases', 'purchases_clicks', 'purchases_promoted_clicks', 'units_sold', 'units_sold_clicks', 'video_complete_views', 'new_to_brand_detail_page_view_clicks', 'new_to_brand_detail_page_views', 'new_to_brand_detail_page_view_views', 'new_to_brand_ecp_detail_page_view', 'video_first_quartile_views', 'video_third_quartile_views', 'video_unmutes', 'created_at', 'updated_at'], 'integer'],
            [['report_date'], 'safe'],
            [['add_to_cart_rate', 'branded_search_rate', 'cost', 'e_cp_add_to_cart', 'e_cp_brand_search', 'new_to_brand_sales_clicks', 'sales', 'sales_clicks', 'sales_promoted_clicks', 'new_to_brand_detail_page_view_rate', 'video_midpoint_views', 'view_ability_rate', 'view_click_through_rate'], 'number'],
            [['ad_group_id', 'ad_group_name', 'campaign_id', 'campaign_name', 'targeting_expression', 'targeting_id', 'targeting_text', 'profile_id'], 'string', 'max' => 255],
            [['campaign_budget_currency_code'], 'string', 'max' => 50],
            [['ad_keyword_status', 'marketplace_id', 'marketplace'], 'string', 'max' => 100],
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
            'add_to_cart_views' => 'Add To Cart Views',
            'ad_group_id' => 'Ad Group ID',
            'ad_group_name' => 'Ad Group Name',
            'branded_searches' => 'Branded Searches',
            'branded_searches_clicks' => 'Branded Searches Clicks',
            'branded_searches_views' => 'Branded Searches Views',
            'branded_search_rate' => 'Branded Search Rate',
            'campaign_budget_currency_code' => 'Campaign Budget Currency Code',
            'campaign_id' => 'Campaign ID',
            'campaign_name' => 'Campaign Name',
            'clicks' => 'Clicks',
            'cost' => 'Cost',
            'detail_page_views' => 'Detail Page Views',
            'detail_page_views_clicks' => 'Detail Page Views Clicks',
            'e_cp_add_to_cart' => 'E Cp Add To Cart',
            'e_cp_brand_search' => 'E Cp Brand Search',
            'impressions' => 'Impressions',
            'impressions_views' => 'Impressions Views',
            'lead_form_opens' => 'Lead Form Opens',
            'leads' => 'Leads',
            'link_outs' => 'Link Outs',
            'new_to_brand_purchases' => 'New To Brand Purchases',
            'new_to_brand_purchases_clicks' => 'New To Brand Purchases Clicks',
            'new_to_brand_sales' => 'New To Brand Sales',
            'new_to_brand_sales_clicks' => 'New To Brand Sales Clicks',
            'new_to_brand_units_sold' => 'New To Brand Units Sold',
            'new_to_brand_units_sold_clicks' => 'New To Brand Units Sold Clicks',
            'purchases' => 'Purchases',
            'purchases_clicks' => 'Purchases Clicks',
            'purchases_promoted_clicks' => 'Purchases Promoted Clicks',
            'sales' => 'Sales',
            'sales_clicks' => 'Sales Clicks',
            'sales_promoted_clicks' => 'Sales Promoted Clicks',
            'targeting_expression' => 'Targeting Expression',
            'targeting_id' => 'Targeting ID',
            'targeting_text' => 'Targeting Text',
            'units_sold' => 'Units Sold',
            'units_sold_clicks' => 'Units Sold Clicks',
            'video_complete_views' => 'Video Complete Views',
            'ad_keyword_status' => 'Ad Keyword Status',
            'new_to_brand_detail_page_view_clicks' => 'New To Brand Detail Page View Clicks',
            'new_to_brand_detail_page_view_rate' => 'New To Brand Detail Page View Rate',
            'new_to_brand_detail_page_views' => 'New To Brand Detail Page Views',
            'new_to_brand_detail_page_view_views' => 'New To Brand Detail Page View Views',
            'new_to_brand_ecp_detail_page_view' => 'New To Brand Ecp Detail Page View',
            'video_first_quartile_views' => 'Video First Quartile Views',
            'video_midpoint_views' => 'Video Midpoint Views',
            'video_third_quartile_views' => 'Video Third Quartile Views',
            'video_unmutes' => 'Video Unmutes',
            'view_ability_rate' => 'View Ability Rate',
            'view_click_through_rate' => 'View Click Through Rate',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'profile_id' => 'Profile ID',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
