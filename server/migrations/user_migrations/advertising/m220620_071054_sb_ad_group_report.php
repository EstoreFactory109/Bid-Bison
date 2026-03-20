<?php

use yii\db\Schema;
use yii\db\Migration;

class m220620_071054_sb_ad_group_report extends Migration
{



    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%sb_ad_group_report}}',
            [
                'id'=> $this->primaryKey(11),
                'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
                'brand_id'=> $this->integer(11)->null()->defaultValue(null),
                'report_date'=> $this->date()->null()->defaultValue(null),
                'add_to_cart' => $this->integer(11)->null()->defaultValue(0),
                'add_to_cart_clicks' => $this->integer(11)->null()->defaultValue(0),
                'add_to_cart_rate' => $this->float()->null()->defaultValue(0),
                'ad_group_name'=> $this->string(255)->null()->defaultValue(null),
                'ad_group_id'=> $this->string(255)->null()->defaultValue(null),
                'ad_status'=> $this->string(50)->null()->defaultValue(null),
                'branded_searches' => $this->integer(11)->null()->defaultValue(0),
                'branded_searches_clicks' => $this->integer(11)->null()->defaultValue(0),
                'campaign_budget_amount'=> $this->float()->null()->defaultValue("0"),
                'campaign_budget_currency_code' => $this->string(50)->null()->defaultValue(null),
                'campaign_budget_type'=> $this->string(50)->null()->defaultValue(null),
                'campaign_id' => $this->string()->null()->defaultValue(null),
                'campaign_name' => $this->string()->null()->defaultValue(null),
                'campaign_status'=> $this->string(50)->null()->defaultValue(null),
                'clicks'=> $this->integer(11)->null()->defaultValue(null),
                'cost'=> $this->float()->null()->defaultValue("0"),
                'cost_type' => $this->string(100)->null()->defaultValue(null),
                'detail_page_views' => $this->integer(11)->null()->defaultValue(0),
                'detail_page_views_clicks' => $this->integer(11)->null()->defaultValue(0),
                'e_cp_add_to_cart' => $this->float()->null()->defaultValue(0),
                'impressions' => $this->integer(11)->null()->defaultValue(0),
                'new_to_brand_detail_page_view_rate' => $this->float()->null()->defaultValue(0),
                'new_to_brand_detail_page_views' => $this->integer()->null()->defaultValue(0),
                'new_to_brand_detail_page_views_clicks' => $this->integer(11)->null()->defaultValue(0),
                'new_to_brand_ecp_detail_page_view' => $this->integer()->null()->defaultValue(0),
                'new_to_brand_purchases' => $this->float()->null()->defaultValue(0),
                'new_to_brand_purchases_clicks' => $this->integer()->null()->defaultValue(0),
                'new_to_brand_purchases_percentage' => $this->float()->null()->defaultValue(0),
                'new_to_brand_purchases_rate' => $this->float()->null()->defaultValue(0),
                'new_to_brand_sales' => $this->float()->null()->defaultValue(0),
                'new_to_brand_sales_clicks' => $this->float()->null()->defaultValue(0),
                'new_to_brand_sales_percentage' => $this->float()->null()->defaultValue(0),
                'new_to_brand_Units_sold' => $this->integer()->null()->defaultValue(0),
                'new_to_brand_Units_sold_clicks' => $this->integer()->null()->defaultValue(0),
                'new_to_brand_Units_sold_percentage' => $this->float()->null()->defaultValue(0),
                'purchases' => $this->integer()->null()->defaultValue(0),
                'purchases_clicks' => $this->integer()->null()->defaultValue(0),
                'purchases_promoted' => $this->integer(11)->null()->defaultValue(0),
                'sales' => $this->float()->null()->defaultValue(0),
                'sales_clicks' => $this->float()->null()->defaultValue(0),
                'sales_promoted' => $this->float()->null()->defaultValue(0),
                'units_sold' => $this->integer(11)->null()->defaultValue(0),
                'units_sold_clicks' => $this->integer(11)->null()->defaultValue(0),
                'video5_second_view_rate' => $this->float()->null()->defaultValue(0),
                'video5_second_views' => $this->integer(11)->null()->defaultValue(0),
                'video_complete_views' => $this->integer(11)->null()->defaultValue(0),
                'video_first_quartile_views' => $this->integer(11)->null()->defaultValue(0),
                'video_midpoint_views' => $this->integer(11)->null()->defaultValue(0),
                'video_third_quartile_views' => $this->integer(11)->null()->defaultValue(0),
                'video_unmutes' => $this->integer(11)->null()->defaultValue(0),
                'viewability_rate' => $this->float()->null()->defaultValue(0),
                'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
                'marketplace'=> $this->string(100)->null()->defaultValue(null),
                'region'=> $this->string(100)->null()->defaultValue(null),
                'profile_id'=> $this->string(255)->null()->defaultValue(null),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            ],$tableOptions
        );
        $this->createIndex('idx-sb_ad_group_report-brand_id','{{%sb_ad_group_report}}',['brand_id'],false);
        $this->createIndex('idx-sb_ad_group_report-report_date','{{%sb_ad_group_report}}',['report_date'],false);
        $this->createIndex('idx-sb_ad_group_report-campaign_name','{{%sb_ad_group_report}}',['campaign_name'],false);
        $this->createIndex('idx-sb_ad_group_report-campaign_id','{{%sb_ad_group_report}}',['campaign_id'],false);

    }

    public function safeDown()
    {
        $this->dropIndex('idx-sb_ad_group_report-brand_id', '{{%sb_ad_group_report}}');
        $this->dropIndex('idx-sb_ad_group_report-report_date', '{{%sb_ad_group_report}}');
        $this->dropIndex('idx-sb_ad_group_report-campaign_name', '{{%sb_ad_group_report}}');
        $this->dropIndex('idx-sb_ad_group_report-campaign_id', '{{%sb_ad_group_report}}');
        $this->dropTable('{{%sb_ad_group_report}}');
    }
}
