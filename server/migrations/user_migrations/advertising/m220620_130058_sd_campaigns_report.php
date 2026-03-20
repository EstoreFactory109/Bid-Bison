<?php

use yii\db\Schema;
use yii\db\Migration;

class m220620_130058_sd_campaigns_report extends Migration
{



    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%sd_campaigns_report}}',
            [
                'id'=> $this->primaryKey(11),
                'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
                'brand_id'=> $this->integer(11)->null()->defaultValue(null),
                'report_date'=> $this->date()->null()->defaultValue(null),
                'add_to_cart' => $this->integer(11)->null()->defaultValue(0),
                'add_to_cart_clicks' => $this->integer(11)->null()->defaultValue(0),
                'add_to_cart_rate' => $this->float()->null()->defaultValue(0),
                'add_to_cart_views' => $this->string()->null()->defaultValue(null),
                'branded_searches' => $this->integer(11)->null()->defaultValue(0),
                'branded_searches_clicks' => $this->integer(11)->null()->defaultValue(0),
                'branded_searches_views' => $this->string()->null()->defaultValue(null),
                'branded_search_rate' => $this->float()->null()->defaultValue(0),
                'campaign_budget_amount' => $this->float()->null()->defaultValue(0),
                'campaign_budget_currency_code' => $this->string(50)->null()->defaultValue(null),
                'campaign_id' => $this->string()->null()->defaultValue(null),
                'campaign_name' => $this->string()->null()->defaultValue(null),
                'campaign_status' => $this->string(50)->null()->defaultValue(null),
                'clicks' => $this->integer(11)->null()->defaultValue(0),
                'cost' => $this->float()->null()->defaultValue(0),
                'cost_type' => $this->string(50)->null()->defaultValue(null),
                'detail_page_views' => $this->integer(11)->null()->defaultValue(0),
                'detail_page_views_clicks' => $this->integer(11)->null()->defaultValue(0),
                'e_cp_add_to_cart' => $this->float()->null()->defaultValue(0),
                'e_cp_brand_search' => $this->string()->null()->defaultValue(null),
                'cumulative_reach' => $this->string()->null()->defaultValue(null),
                'impressions' => $this->integer(11)->null()->defaultValue(0),
                'impressions_views' => $this->string()->null()->defaultValue(null),
                'lead_form_opens' => $this->string()->null()->defaultValue(null),
                'leads' => $this->string()->null()->defaultValue(null),
                'link_outs' => $this->string()->null()->defaultValue(null),
                'new_to_brand_purchases' => $this->float()->null()->defaultValue(0),
                'new_to_brand_purchases_clicks' => $this->integer()->null()->defaultValue(0),
                'new_to_brand_sales_clicks' => $this->float()->null()->defaultValue(0),
                'new_to_brand_units_sold' => $this->integer()->null()->defaultValue(0),
                'new_to_brand_units_sold_clicks' => $this->integer()->null()->defaultValue(0),
                'purchases' => $this->integer()->null()->defaultValue(0),
                'purchases_clicks' => $this->integer()->null()->defaultValue(0),
                'purchases_promoted_clicks' => $this->integer()->null()->defaultValue(0),
                'sales' => $this->float()->null()->defaultValue(0),
                'sales_clicks' => $this->float()->null()->defaultValue(0),
                'sales_promoted_clicks' => $this->float()->null()->defaultValue(0),
                'units_sold' => $this->integer(11)->null()->defaultValue(0),
                'units_sold_clicks' => $this->integer(11)->null()->defaultValue(0),
                'impressions_frequency_average' => $this->float()->null()->defaultValue(0),
                'new_to_brand_detail_page_view_clicks' => $this->integer(11)->null()->defaultValue(0),
                'new_to_brand_detail_page_view_rate' => $this->float()->null()->defaultValue(0),
                'new_to_brand_detail_page_views' => $this->integer(11)->null()->defaultValue(0),
                'new_to_brand_detail_page_view_views' => $this->integer(11)->null()->defaultValue(0),
                'new_to_brand_ecp_detail_page_view' => $this->integer(11)->null()->defaultValue(0),
                'new_to_brand_sales' => $this->float()->null()->defaultValue(0),
                'video_complete_views' => $this->integer(11)->null()->defaultValue(0),
                'video_first_quartile_views' => $this->integer(11)->null()->defaultValue(0),
                'video_midpoint_views' => $this->integer(11)->null()->defaultValue(0),
                'video_third_quartile_views' => $this->integer(11)->null()->defaultValue(0),
                'video_unmutes' => $this->integer(11)->null()->defaultValue(0),
                'viewability_rate' => $this->float()->null()->defaultValue(0),
                'view_click_through_rate' => $this->float()->null()->defaultValue(0),
                'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
                'marketplace'=> $this->string(100)->null()->defaultValue(null),
                'region'=> $this->string(100)->null()->defaultValue(null),
                'profile_id'=> $this->string(255)->null()->defaultValue(null),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            ],$tableOptions
        );
        $this->createIndex('idx-sd_campaigns_report-brand_id','{{%sd_campaigns_report}}',['brand_id'],false);
        $this->createIndex('idx-sd_campaigns_report-report_date','{{%sd_campaigns_report}}',['report_date'],false);
        $this->createIndex('idx-sd_campaigns_report-campaign_name','{{%sd_campaigns_report}}',['campaign_name'],false);
        $this->createIndex('idx-sd_campaigns_report-campaign_id','{{%sd_campaigns_report}}',['campaign_id'],false);

    }

    public function safeDown()
    {
        $this->dropIndex('idx-sd_campaigns_report-brand_id', '{{%sd_campaigns_report}}');
        $this->dropIndex('idx-sd_campaigns_report-report_date', '{{%sd_campaigns_report}}');
        $this->dropIndex('idx-sd_campaigns_report-campaign_name', '{{%sd_campaigns_report}}');
        $this->dropIndex('idx-sd_campaigns_report-campaign_id', '{{%sd_campaigns_report}}');
        $this->dropTable('{{%sd_campaigns_report}}');
    }
}
