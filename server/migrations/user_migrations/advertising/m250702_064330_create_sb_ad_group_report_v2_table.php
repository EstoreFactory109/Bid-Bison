<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%sb_ad_group_report_v2}}`.
 */
class m250702_064330_create_sb_ad_group_report_v2_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%sb_ad_group_report_v2}}', [
            'id' => $this->primaryKey(),
            'system_event_process_id' => $this->integer()->null(),
            'report_date' => $this->date()->null(),
            'campaign_id' => $this->bigInteger()->null(),
            'campaign_name' => $this->string(255)->null(),
            'campaign_budget_type' => $this->string(50)->null(),
            'campaign_status' => $this->string(50)->null(),
            'campaign_budget' => $this->float()->defaultValue(0),
            'ad_group_id' => $this->bigInteger()->null(),
            'ad_group_name' => $this->string(255)->null(),
            'attributed_orders_new_to_brand_percentage_14d' => $this->float()->defaultValue(0),
            'attributed_detail_page_views_clicks_14d' => $this->float()->defaultValue(0),
            'attributed_order_rate_new_to_brand_14d' => $this->float()->defaultValue(0),
            'attributed_conversions_14d' => $this->float()->defaultValue(0),
            'attributed_sales_new_to_brand_percentage_14d' => $this->float()->defaultValue(0),
            'attributed_units_ordered_new_to_brand_percentage_14d' => $this->float()->defaultValue(0),
            'attributed_sales_new_to_brand_14d' => $this->float()->defaultValue(0),
            'cost' => $this->float()->defaultValue(0),
            'attributed_sales_14d_same_sku' => $this->float()->defaultValue(0),
            'impressions' => $this->integer()->defaultValue(0),
            'attributed_branded_searches_14d' => $this->float()->defaultValue(0),
            'dpv_14d' => $this->integer()->defaultValue(0),
            'units_sold_14d' => $this->integer()->defaultValue(0),
            'attributed_conversions_14d_same_sku' => $this->float()->defaultValue(0),
            'clicks' => $this->integer()->defaultValue(0),
            'attributed_orders_new_to_brand_14d' => $this->float()->defaultValue(0),
            'attributed_units_ordered_new_to_brand_14d' => $this->float()->defaultValue(0),
            'attributed_sales_14d' => $this->float()->defaultValue(0),
            'video_5_second_views' => $this->integer()->defaultValue(0),
            'video_unmutes' => $this->integer()->defaultValue(0),
            'currency' => $this->string(50)->null(),
            'video_third_quartile_views' => $this->integer()->defaultValue(0),
            'vctr' => $this->float()->defaultValue(0),
            'viewable_impressions' => $this->integer()->defaultValue(0),
            'vtr' => $this->float()->defaultValue(0),
            'video_complete_views' => $this->integer()->defaultValue(0),
            'video_midpoint_views' => $this->integer()->defaultValue(0),
            'video_5_second_view_rate' => $this->float()->defaultValue(0),
            'video_first_quartile_views' => $this->integer()->defaultValue(0),
            'marketplace_id' => $this->string(100)->null(),
            'marketplace' => $this->string(100)->null(),
            'region' => $this->string(100)->null(),
            'profile_id' => $this->string(255)->null(),
            'created_at' => $this->bigInteger()->null(),
            'updated_at' => $this->bigInteger()->null(),
        ]);

        // Optional indexes
        $this->createIndex('idx-sb_ad_group_report_v2-campaign_id', '{{%sb_ad_group_report_v2}}', 'campaign_id');
        $this->createIndex('idx-sb_ad_group_report_v2-ad_group_id', '{{%sb_ad_group_report_v2}}', 'ad_group_id');
        $this->createIndex('idx-sb_ad_group_report_v2-report_date', '{{%sb_ad_group_report_v2}}', 'report_date');
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-sb_ad_group_report_v2-campaign_id', '{{%sb_ad_group_report_v2}}');
        $this->dropIndex('idx-sb_ad_group_report_v2-ad_group_id', '{{%sb_ad_group_report_v2}}');
        $this->dropIndex('idx-sb_ad_group_report_v2-report_date', '{{%sb_ad_group_report_v2}}');
        $this->dropTable('{{%sb_ad_group_report_v2}}');
    }
}
