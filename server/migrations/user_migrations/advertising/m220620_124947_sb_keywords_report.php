<?php

use yii\db\Schema;
use yii\db\Migration;

class m220620_124947_sb_keywords_report extends Migration
{



    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%sb_keywords_report}}',
            [
                'id'=> $this->primaryKey(11),
                'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
                'brand_id'=> $this->integer(11)->null()->defaultValue(null),
                'report_date'=> $this->date()->null()->defaultValue(null),
                'campaign_name'=> $this->string(255)->null()->defaultValue(null),
                'campaign_id'=> $this->string(255)->null()->defaultValue(null),
                'campaign_status'=> $this->string(50)->null()->defaultValue(null),
                'campaign_budget'=> $this->float()->null()->defaultValue("0"),
                'campaign_budget_type'=> $this->string(100)->null()->defaultValue(null),
                'group_id'=> $this->string(255)->null()->defaultValue(null),
                'group_name'=> $this->string(255)->null()->defaultValue(null),
                'keyword_id'=> $this->string(255)->null()->defaultValue(null),
                'keyword_text'=> $this->string(255)->null()->defaultValue(null),
                'keyword_status'=> $this->string(100)->null()->defaultValue(null),
                'keyword_bid'=> $this->float()->null()->defaultValue("0"),
                'match_type'=> $this->string(100)->null()->defaultValue(null),
                'impressions'=> $this->integer(11)->null()->defaultValue(null),
                'clicks'=> $this->integer(11)->null()->defaultValue(null),
                'cost'=> $this->float()->null()->defaultValue("0"),
                'search_term_impression_rank'=> $this->integer(11)->null()->defaultValue(0),
                'targeting_expression'=> $this->string(255)->null()->defaultValue(null),
                'targeting_text'=> $this->string(255)->null()->defaultValue(null),
                'targeting_type'=> $this->string(100)->null()->defaultValue(null),
                'attributed_detail_page_views_clicks_14d'=> $this->integer(11)->null()->defaultValue(0),
                'attributed_sales_14d'=> $this->float()->null()->defaultValue("0"),
                'attributed_sales_14d_same_sku'=> $this->float()->null()->defaultValue("0"),
                'attributed_conversions_14d'=> $this->integer(11)->null()->defaultValue(0),
                'attributed_conversions_14d_same_sku'=> $this->integer(11)->null()->defaultValue(0),
                'attributed_orders_new_to_brand_14d'=> $this->float()->null()->defaultValue("0"),
                'attributed_orders_new_to_brand_percentage_14d'=> $this->float()->null()->defaultValue("0"),
                'attributed_order_rate_new_to_brand_14d'=> $this->float()->null()->defaultValue("0"),
                'attributed_sales_new_to_brand_14d'=> $this->float()->null()->defaultValue("0"),
                'attributed_sales_new_to_brand_percentage_14d'=> $this->float()->null()->defaultValue("0"),
                'attributed_units_ordered_new_to_brand_14d'=> $this->integer(11)->null()->defaultValue(0),
                'attributed_units_ordered_new_to_brand_percentage_14d'=> $this->integer(11)->null()->defaultValue(0),
                'units_sold_14d'=> $this->integer(11)->null()->defaultValue(0),
                'dpv_14d'=> $this->integer(11)->null()->defaultValue(0),
                'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
                'marketplace'=> $this->string(100)->null()->defaultValue(null),
                'region'=> $this->string(100)->null()->defaultValue(null),
                'profile_id'=> $this->string(255)->null()->defaultValue(null),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            ],$tableOptions
        );

    }

    public function safeDown()
    {
        $this->dropTable('{{%sb_keywords_report}}');
    }
}
