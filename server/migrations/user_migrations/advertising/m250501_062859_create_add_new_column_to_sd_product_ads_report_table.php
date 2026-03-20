<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%add_new_column_to_sd_product_ads_report}}`.
 */
class m250501_062859_create_add_new_column_to_sd_product_ads_report_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->addColumn('sd_product_ads_report', 'ad_group_id', $this->string(255)->null()->defaultValue(0)->after('campaign_id'));
        $this->addColumn('sd_product_ads_report', 'ad_group_name', $this->string(255)->null()->defaultValue(0)->after('ad_group_id'));
        $this->addColumn('sd_product_ads_report', 'promoted_sku', $this->string(100)->null()->defaultValue(0)->after('ad_id'));
        $this->addColumn('sd_product_ads_report', 'promoted_asin', $this->string(100)->null()->defaultValue(0)->after('promoted_sku'));
        $this->addColumn('sd_product_ads_report', 'add_to_cart', $this->integer(11)->null()->defaultValue(0)->after('cost'));
        $this->addColumn('sd_product_ads_report', 'add_to_cart_clicks', $this->integer(11)->null()->defaultValue(0)->after('add_to_cart'));
        $this->addColumn('sd_product_ads_report', 'add_to_cart_rate', $this->float()->null()->defaultValue(0)->after('add_to_cart_clicks'));
        $this->addColumn('sd_product_ads_report', 'add_to_cart_views', $this->integer(11)->null()->defaultValue(0)->after('add_to_cart_rate'));
        $this->addColumn('sd_product_ads_report', 'bid_optimization', $this->integer()->null()->defaultValue(0)->after('add_to_cart_views'));
        $this->addColumn('sd_product_ads_report', 'branded_searches', $this->integer(11)->null()->defaultValue(0)->after('bid_optimization'));
        $this->addColumn('sd_product_ads_report', 'branded_searches_clicks', $this->integer(11)->null()->defaultValue(0)->after('branded_searches'));
        $this->addColumn('sd_product_ads_report', 'branded_searches_views', $this->integer(11)->null()->defaultValue(0)->after('branded_searches_clicks'));
        $this->addColumn('sd_product_ads_report', 'branded_search_rate', $this->float()->null()->defaultValue(0)->after('branded_searches_views'));
        $this->addColumn('sd_product_ads_report', 'campaign_budget_currency_code', $this->string(50)->null()->defaultValue(null)->after('branded_search_rate'));
        $this->addColumn('sd_product_ads_report', 'cumulative_reach', $this->string()->null()->defaultValue(null)->after('campaign_budget_currency_code'));
        $this->addColumn('sd_product_ads_report', 'detail_page_views', $this->integer(11)->null()->defaultValue(0)->after('cumulative_reach'));
        $this->addColumn('sd_product_ads_report', 'detail_page_views_clicks', $this->integer(11)->null()->defaultValue(0)->after('detail_page_views'));
        $this->addColumn('sd_product_ads_report', 'ecp_add_to_cart', $this->float()->null()->defaultValue(0)->after('detail_page_views_clicks'));
        $this->addColumn('sd_product_ads_report', 'ecp_brand_search', $this->string()->null()->defaultValue(null)->after('ecp_add_to_cart'));
        $this->addColumn('sd_product_ads_report', 'impressions_frequency_average', $this->float()->null()->defaultValue(0)->after('ecp_brand_search'));
        $this->addColumn('sd_product_ads_report', 'impressions_views', $this->integer(11)->null()->defaultValue(0)->after('impressions_frequency_average'));
        $this->addColumn('sd_product_ads_report', 'lead_form_opens', $this->string()->null()->defaultValue(null)->after('impressions_views'));
        $this->addColumn('sd_product_ads_report', 'leads', $this->string()->null()->defaultValue(null)->after('lead_form_opens'));
        $this->addColumn('sd_product_ads_report', 'link_outs', $this->string()->null()->defaultValue(null)->after('leads'));
        $this->addColumn('sd_product_ads_report', 'new_to_brand_detail_page_view_clicks', $this->integer()->null()->defaultValue(0)->after('link_outs'));
        $this->addColumn('sd_product_ads_report', 'new_to_brand_detail_page_view_rate', $this->float()->null()->defaultValue(0)->after('new_to_brand_detail_page_view_clicks'));
        $this->addColumn('sd_product_ads_report', 'new_to_brand_detail_page_views', $this->integer()->null()->defaultValue(0)->after('new_to_brand_detail_page_view_rate'));
        $this->addColumn('sd_product_ads_report', 'new_to_brand_detail_page_view_views', $this->integer()->null()->defaultValue(0)->after('new_to_brand_detail_page_views'));
        $this->addColumn('sd_product_ads_report', 'new_to_brand_ecp_detail_page_view', $this->integer()->null()->defaultValue(0)->after('new_to_brand_detail_page_view_views'));
        $this->addColumn('sd_product_ads_report', 'new_to_brand_purchases', $this->integer()->null()->defaultValue(0)->after('new_to_brand_ecp_detail_page_view'));
        $this->addColumn('sd_product_ads_report', 'new_to_brand_purchases_clicks', $this->integer()->null()->defaultValue(0)->after('new_to_brand_purchases'));
        $this->addColumn('sd_product_ads_report', 'new_to_brand_sales', $this->float()->null()->defaultValue(0)->after('new_to_brand_purchases_clicks'));
        $this->addColumn('sd_product_ads_report', 'new_to_brand_sales_clicks', $this->float()->null()->defaultValue(0)->after('new_to_brand_sales'));
        $this->addColumn('sd_product_ads_report', 'new_to_brand_units_sold', $this->integer()->null()->defaultValue(0)->after('new_to_brand_sales_clicks'));
        $this->addColumn('sd_product_ads_report', 'new_to_brand_units_sold_clicks', $this->integer()->null()->defaultValue(0)->after('new_to_brand_units_sold'));
        $this->addColumn('sd_product_ads_report', 'purchases', $this->float()->null()->defaultValue(0)->after('new_to_brand_units_sold_clicks'));
        $this->addColumn('sd_product_ads_report', 'purchases_clicks', $this->float()->null()->defaultValue(0)->after('purchases'));
        $this->addColumn('sd_product_ads_report', 'purchases_promoted_clicks', $this->float()->null()->defaultValue(0)->after('purchases_clicks'));
        $this->addColumn('sd_product_ads_report', 'sales', $this->float()->null()->defaultValue(0)->after('purchases_promoted_clicks'));
        $this->addColumn('sd_product_ads_report', 'sales_clicks', $this->float()->null()->defaultValue(0)->after('sales'));
        $this->addColumn('sd_product_ads_report', 'sales_promoted_clicks', $this->float()->null()->defaultValue(0)->after('sales_clicks'));
        $this->addColumn('sd_product_ads_report', 'units_sold', $this->integer()->null()->defaultValue(0)->after('sales_promoted_clicks'));
        $this->addColumn('sd_product_ads_report', 'units_sold_clicks', $this->integer()->null()->defaultValue(0)->after('units_sold'));
        $this->addColumn('sd_product_ads_report', 'video_complete_views', $this->integer()->null()->defaultValue(0)->after('units_sold_clicks'));
        $this->addColumn('sd_product_ads_report', 'video_first_quartile_views', $this->integer()->null()->defaultValue(0)->after('video_complete_views'));
        $this->addColumn('sd_product_ads_report', 'video_midpoint_views', $this->integer()->null()->defaultValue(0)->after('video_first_quartile_views'));
        $this->addColumn('sd_product_ads_report', 'video_third_quartile_views', $this->integer()->null()->defaultValue(0)->after('video_midpoint_views'));
        $this->addColumn('sd_product_ads_report', 'video_unmutes', $this->integer()->null()->defaultValue(0)->after('video_third_quartile_views'));
        $this->addColumn('sd_product_ads_report', 'viewability_rate', $this->float()->null()->defaultValue(0)->after('video_unmutes'));
        $this->addColumn('sd_product_ads_report', 'view_click_through_rate', $this->float()->null()->defaultValue(0)->after('viewability_rate'));
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropColumn('sd_product_ads_report', 'ad_group_id');
        $this->dropColumn('sd_product_ads_report', 'ad_group_name');
        $this->dropColumn('sd_product_ads_report', 'promoted_sku');
        $this->dropColumn('sd_product_ads_report', 'promoted_asin');
        $this->dropColumn('sd_product_ads_report', 'add_to_cart');
        $this->dropColumn('sd_product_ads_report', 'add_to_cart_clicks');
        $this->dropColumn('sd_product_ads_report', 'add_to_cart_rate');
        $this->dropColumn('sd_product_ads_report', 'add_to_cart_views');
        $this->dropColumn('sd_product_ads_report', 'bid_optimization');
        $this->dropColumn('sd_product_ads_report', 'branded_searches');
        $this->dropColumn('sd_product_ads_report', 'branded_searches_clicks');
        $this->dropColumn('sd_product_ads_report', 'branded_searches_views');
        $this->dropColumn('sd_product_ads_report', 'branded_search_rate');
        $this->dropColumn('sd_product_ads_report', 'campaign_budget_currency_code');
        $this->dropColumn('sd_product_ads_report', 'cumulative_reach');
        $this->dropColumn('sd_product_ads_report', 'detail_page_views');
        $this->dropColumn('sd_product_ads_report', 'detail_page_views_clicks');
        $this->dropColumn('sd_product_ads_report', 'ecp_add_to_cart');
        $this->dropColumn('sd_product_ads_report', 'ecp_brand_search');
        $this->dropColumn('sd_product_ads_report', 'impressions_frequency_average');
        $this->dropColumn('sd_product_ads_report', 'impressions_views');
        $this->dropColumn('sd_product_ads_report', 'lead_form_opens');
        $this->dropColumn('sd_product_ads_report', 'leads');
        $this->dropColumn('sd_product_ads_report', 'link_outs');
        $this->dropColumn('sd_product_ads_report', 'new_to_brand_detail_page_view_clicks');
        $this->dropColumn('sd_product_ads_report', 'new_to_brand_detail_page_view_rate');
        $this->dropColumn('sd_product_ads_report', 'new_to_brand_detail_page_views');
        $this->dropColumn('sd_product_ads_report', 'new_to_brand_detail_page_view_views');
        $this->dropColumn('sd_product_ads_report', 'new_to_brand_ecp_detail_page_view');
        $this->dropColumn('sd_product_ads_report', 'new_to_brand_purchases');
        $this->dropColumn('sd_product_ads_report', 'new_to_brand_purchases_clicks');
        $this->dropColumn('sd_product_ads_report', 'new_to_brand_sales');
        $this->dropColumn('sd_product_ads_report', 'new_to_brand_sales_clicks');
        $this->dropColumn('sd_product_ads_report', 'new_to_brand_units_sold');
        $this->dropColumn('sd_product_ads_report', 'new_to_brand_units_sold_clicks');
        $this->dropColumn('sd_product_ads_report', 'purchases');
        $this->dropColumn('sd_product_ads_report', 'purchases_clicks');
        $this->dropColumn('sd_product_ads_report', 'purchases_promoted_clicks');
        $this->dropColumn('sd_product_ads_report', 'sales');
        $this->dropColumn('sd_product_ads_report', 'sales_clicks');
        $this->dropColumn('sd_product_ads_report', 'sales_promoted_clicks');
        $this->dropColumn('sd_product_ads_report', 'units_sold');
        $this->dropColumn('sd_product_ads_report', 'units_sold_clicks');
        $this->dropColumn('sd_product_ads_report', 'video_complete_views');
        $this->dropColumn('sd_product_ads_report', 'video_first_quartile_views');
        $this->dropColumn('sd_product_ads_report', 'video_midpoint_views');
        $this->dropColumn('sd_product_ads_report', 'video_third_quartile_views');
        $this->dropColumn('sd_product_ads_report', 'video_unmutes');
        $this->dropColumn('sd_product_ads_report', 'viewability_rate');
        $this->dropColumn('sd_product_ads_report', 'view_click_through_rate');
    }
}
