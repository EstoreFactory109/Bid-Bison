<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%sb_search_term_report}}`.
 */
class m240821_131754_create_sb_search_term_report_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%sb_search_term_report}}', [
            'id' => $this->primaryKey(),
            'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
            'brand_id'=> $this->integer(11)->null()->defaultValue(null),
            'report_date'=> $this->date()->null()->defaultValue(null),
            'ad_group_name'=> $this->string(255)->null()->defaultValue(null),
            'ad_group_id'=> $this->string(255)->null()->defaultValue(null),
            'campaign_budget_amount'=> $this->float()->null()->defaultValue("0"),
            'campaign_budget_currency_code'=> $this->string(50)->null()->defaultValue(null),
            'campaign_budget_type'=> $this->string(50)->null()->defaultValue(null),
            'campaign_id'=> $this->string(255)->null()->defaultValue(null),
            'campaign_name'=> $this->string(255)->null()->defaultValue(null),
            'campaign_status'=> $this->string(50)->null()->defaultValue(null),
            'clicks'=> $this->integer(11)->null()->defaultValue(null),
            'cost'=> $this->float()->null()->defaultValue("0"),
            'cost_type' => $this->string(50)->null()->defaultValue(null),
            'impressions'=> $this->integer(11)->null()->defaultValue(null),
            'keyword_bid'=> $this->float()->null()->defaultValue("0"),
            'keyword_id'=> $this->string(255)->null()->defaultValue(null),
            'keyword'=> $this->string(255)->null()->defaultValue(null),
            'match_type'=> $this->string(100)->null()->defaultValue(null),
            'ad_keyword_status'=> $this->string(255)->null()->defaultValue(null),
            'purchases' => $this->integer()->null()->defaultValue(0),
            'purchases_clicks' => $this->integer(11)->null()->defaultValue(0),
            'sales' => $this->float()->null()->defaultValue(0),
            'sales_clicks' => $this->float()->null()->defaultValue(0),
            'search_term'=> $this->string(255)->null()->defaultValue(null),
            'units_sold' => $this->integer(11)->null()->defaultValue(0),
            'video5_second_view_rate' => $this->float()->null()->defaultValue(0),
            'video5_second_views' => $this->integer(11)->null()->defaultValue(0),
            'video_complete_views' => $this->integer(11)->null()->defaultValue(0),
            'video_first_quartile_views' => $this->integer(11)->null()->defaultValue(0),
            'video_midpoint_views' => $this->integer(11)->null()->defaultValue(0),
            'video_third_quartile_views' => $this->integer(11)->null()->defaultValue(0),
            'video_unmutes' => $this->integer(11)->null()->defaultValue(0),
            'view_ability_rate' => $this->float()->null()->defaultValue(0),
            'viewable_impressions' => $this->integer(11)->null()->defaultValue(null),
            'view_click_through_rate' => $this->float()->null()->defaultValue(0),
            'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
            'marketplace'=> $this->string(100)->null()->defaultValue(null),
            'region'=> $this->string(100)->null()->defaultValue(null),
            'profile_id'=> $this->string(255)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
        ]);
        $this->createIndex('idx-sb_search_term_report-brand_id','{{%sb_search_term_report}}',['brand_id'],false);
        $this->createIndex('idx-sb_search_term_report-report_date','{{%sb_search_term_report}}',['report_date'],false);
        $this->createIndex('idx-sb_search_term_report-campaign_name','{{%sb_search_term_report}}',['campaign_name'],false);
        $this->createIndex('idx-sb_search_term_report-campaign_id','{{%sb_search_term_report}}',['campaign_id'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-sb_search_term_report-brand_id', '{{%sb_search_term_report}}');
        $this->dropIndex('idx-sb_search_term_report-report_date', '{{%sb_search_term_report}}');
        $this->dropIndex('idx-sb_search_term_report-campaign_name', '{{%sb_search_term_report}}');
        $this->dropIndex('idx-sb_search_term_report-campaign_id', '{{%sb_search_term_report}}');
        $this->dropTable('{{%sb_search_term_report}}');
    }
}
