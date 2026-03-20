<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%sb_targeting_report}}`.
 */
class m240702_121833_create_sb_targeting_report_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%sb_targeting_report}}', [
            'id' => $this->primaryKey(),
            'system_event_process_id' => $this->integer()->null()->defaultValue(0),
            'brand_id' => $this->integer()->null()->defaultValue(0),
            'report_date' => $this->date()->null()->defaultValue(null),
            'add_to_cart' => $this->integer()->null()->defaultValue(0),
            'add_to_cart_clicks' => $this->integer()->null()->defaultValue(0),
            'add_to_cart_rate' => $this->float()->null()->defaultValue(0),
            'ad_group_id' => $this->string()->null()->defaultValue(null),
            'ad_group_name' => $this->string()->null()->defaultValue(null),
            'branded_searches' => $this->integer()->null()->defaultValue(0),
            'branded_searches_clicks' => $this->integer()->null()->defaultValue(0),
            'campaign_budget_amount' => $this->float()->null()->defaultValue(0),
            'campaign_budget_currency_code' => $this->string(50)->null()->defaultValue(null),
            'campaign_budget_type' => $this->string(50)->null()->defaultValue(null),
            'campaign_id' => $this->string()->null()->defaultValue(null),
            'campaign_name' => $this->string()->null()->defaultValue(null),
            'campaign_status' => $this->string(50)->null()->defaultValue(null),
            'clicks' => $this->integer()->null()->defaultValue(0),
            'units_sold' => $this->integer()->null()->defaultValue(0),
            'cost' => $this->float()->null()->defaultValue(0),
            'cost_type' => $this->string(50)->null()->defaultValue(null),
            'detail_page_views' => $this->integer()->null()->defaultValue(0),
            'detail_page_views_clicks' => $this->integer()->null()->defaultValue(0),
            'e_cp_add_to_cart' => $this->float()->null()->defaultValue(0),
            'impressions' => $this->integer()->null()->defaultValue(0),
            'keyword_bid' => $this->float()->null()->defaultValue(0),
            'keyword_id' => $this->string()->null()->defaultValue(null),
            'ad_keyword_status' => $this->string(100)->null()->defaultValue(null),
            'keyword_text' => $this->string()->null()->defaultValue(null),
            'keyword_type' => $this->string(100)->null()->defaultValue(null),
            'match_type' => $this->string(100)->null()->defaultValue(null),
            'new_to_brand_detail_page_view_rate' => $this->float()->null()->defaultValue(0),
            'new_to_brand_detail_page_views' => $this->integer()->null()->defaultValue(0),
            'new_to_brand_detail_page_views_clicks' => $this->integer()->null()->defaultValue(0),
            'new_to_brand_ecp_detail_page_view' => $this->float()->null()->defaultValue(0),
            'new_to_brand_purchases' => $this->integer()->null()->defaultValue(0),
            'new_to_brand_purchases_clicks' => $this->integer()->null()->defaultValue(0),
            'new_to_brand_purchases_percentage' => $this->float()->null()->defaultValue(0),
            'new_to_brand_purchases_rate' => $this->float()->null()->defaultValue(0),
            'new_to_brand_sales' => $this->float()->null()->defaultValue(0),
            'new_to_brand_sales_clicks' => $this->float()->null()->defaultValue(0),
            'new_to_brand_sales_percentage' => $this->float()->null()->defaultValue(0),
            'new_to_brand_units_sold' => $this->integer()->null()->defaultValue(0),
            'new_to_brand_units_sold_clicks' => $this->integer()->null()->defaultValue(0),
            'new_to_brand_units_sold_percentage' => $this->float()->null()->defaultValue(0),
            'purchases' => $this->integer()->null()->defaultValue(0),
            'purchases_clicks' => $this->integer()->null()->defaultValue(0),
            'purchases_promoted' => $this->integer()->null()->defaultValue(0),
            'sales' => $this->float()->null()->defaultValue(0),
            'sales_clicks' => $this->float()->null()->defaultValue(0),
            'sales_promoted' => $this->float()->null()->defaultValue(0),
            'targeting_expression' => $this->string()->null()->defaultValue(null),
            'targeting_id' => $this->string()->null()->defaultValue(null),
            'targeting_text' => $this->string()->null()->defaultValue(null),
            'targeting_type' => $this->string()->null()->defaultValue(null),
            'top_of_search_impression_share' => $this->float()->null()->defaultValue(0),
            'marketplace_id' => $this->string(100)->null()->defaultValue(null),
            'marketplace' => $this->string(100)->null()->defaultValue(null),
            'profile_id' => $this->string()->null()->defaultValue(null),
            'created_at' => $this->bigInteger()->null()->defaultValue(null),
            'updated_at' => $this->bigInteger()->null()->defaultValue(null),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%sb_targeting_report}}');
    }
}
