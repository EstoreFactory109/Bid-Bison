<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%st_targeting_report}}`.
 */
class m240115_135401_create_st_targeting_report_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%st_targeting_report}}', [
            'id' => $this->primaryKey(),
            'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
            'brand_id'=> $this->integer(11)->null()->defaultValue(null),
            'report_date'=> $this->date()->null()->defaultValue(null),
            'add_to_cart' => $this->integer(11)->null()->defaultValue(0),
            'add_to_cart_clicks' => $this->integer(11)->null()->defaultValue(0),
            "add_to_cart_views" => $this->integer(11)->null()->defaultValue(0),
            "branded_searches" => $this->integer(11)->null()->defaultValue(0),
            "branded_searches_clicks" => $this->integer(11)->null()->defaultValue(0),
            "branded_searches_views" => $this->integer(11)->null()->defaultValue(0),
            "clicks" => $this->integer(11)->null()->defaultValue(0),
            "click_through_rate" => $this->float()->null()->defaultValue(0),
            'cost' => $this->float()->null()->defaultValue(0),
            "cost_per_thousand_impressions"=> $this->float()->null()->defaultValue(0),
            "detail_page_views" => $this->integer(11)->null()->defaultValue(0),
            "detail_page_views_clicks" => $this->integer(11)->null()->defaultValue(0),
            "detail_page_views_views" => $this->integer(11)->null()->defaultValue(0),
            "impressions" => $this->integer(11)->null()->defaultValue(0),
            'keyword'=> $this->string(255)->null()->defaultValue(null),
            'keyword_bid'=> $this->float()->null()->defaultValue("0"),
            'keyword_id'=> $this->string(255)->null()->defaultValue(null),
            'keyword_type'=> $this->string(100)->null()->defaultValue(null),
            'match_type'=> $this->string(100)->null()->defaultValue(null),
            "new_to_brand_detail_page_views_clicks" => $this->integer(11)->null()->defaultValue(0),
            "new_to_brand_detail_page_views" => $this->integer(11)->null()->defaultValue(0),
            "new_to_brand_detail_page_view_views"=> $this->integer(11)->null()->defaultValue(0),
            "new_to_brand_purchases" => $this->integer(11)->null()->defaultValue(0),
            "new_to_brand_purchases_clicks" => $this->integer(11)->null()->defaultValue(0),
            "new_to_brand_purchases_views"=> $this->integer(11)->null()->defaultValue(0),
            "new_to_brand_sales" => $this->float()->null()->defaultValue(0),
            "new_to_brand_sales_clicks" => $this->float()->null()->defaultValue(0),
            "new_to_brand_sales_views" => $this->float()->null()->defaultValue(0),
            "portfolio_id"=> $this->integer(11)->null()->defaultValue(0),
            "purchases" => $this->integer(11)->null()->defaultValue(0),
            "purchases_clicks" => $this->integer(11)->null()->defaultValue(0),
            "purchases_views" =>$this->integer(11)->null()->defaultValue(0),
            "roas" => $this->float()->null()->defaultValue(0),
            "sales" => $this->float()->null()->defaultValue(0),
            "sales_clicks" => $this->float()->null()->defaultValue(0),
            "sales_views" => $this->float()->null()->defaultValue(0),
            'targeting_text' => $this->string(255)->null()->defaultValue(null),
            'sip_targeting_type'=> $this->string(100)->null()->defaultValue(null),
            'sip_medium'=> $this->string(100)->null()->defaultValue(null),
            'sip_destination'=> $this->string(100)->null()->defaultValue(null),
            'sip_destination_url'=> $this->string(255)->null()->defaultValue(null),
            'sip_placement'=> $this->string(100)->null()->defaultValue(null),
            "units_sold" => $this->integer(11)->null()->defaultValue(0),
            "units_sold_clicks" => $this->integer(11)->null()->defaultValue(0),
            "units_sold_views" => $this->integer(11)->null()->defaultValue(0),
            "video_complete_views" => $this->integer(11)->null()->defaultValue(0),
            "video_first_quartile_views" => $this->integer(11)->null()->defaultValue(0),
            "video_midpoint_views" => $this->integer(11)->null()->defaultValue(0),
            "video_third_quartile_views" => $this->integer(11)->null()->defaultValue(0),
            'ad_keyword_status'=> $this->string(100)->null()->defaultValue(null),
            'campaign_id' => $this->string(255)->null()->defaultValue(null),
            'campaign_name' => $this->string(255)->null()->defaultValue(null),
            'campaign_status' => $this->string(50)->null()->defaultValue(null),
            'campaign_budget_amount' => $this->float()->null()->defaultValue(0),
            'campaign_budget_type' => $this->string(50)->null()->defaultValue(null),
            'campaign_budget_currency_code' => $this->string(50)->null()->defaultValue(null),
            'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
            'marketplace'=> $this->string(100)->null()->defaultValue(null),
            'profile_id'=> $this->string(255)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%st_targeting_report}}');
    }
}
