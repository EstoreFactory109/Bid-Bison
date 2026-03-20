<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%sb_purchased_product_report}}`.
 */
class m221226_065024_create_sb_purchased_product_report_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%sb_purchased_product_report}}', [
            'id' => $this->primaryKey(),
            'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
            'brand_id'=> $this->integer(11)->null()->defaultValue(null),
            'report_date'=> $this->date()->null()->defaultValue(null),
            'campaign_id' => $this->string()->null()->defaultValue(null),
            'campaign_name' => $this->string()->null()->defaultValue(null),
            'ad_group_id' => $this->string(255)->null()->defaultValue(null),
            'ad_group_name' => $this->string(255)->null()->defaultValue(null),
            'campaign_budget_currency_code' => $this->string(50)->null()->defaultValue(null),
            'campaign_price_type_code' => $this->string(50)->null()->defaultValue(null),
            'attribution_type' => $this->string()->null()->defaultValue(null),
            'purchased_asin' => $this->string()->null()->defaultValue(null),
            'orders_clicks_14d' => $this->float()->null()->defaultValue("0"),
            'product_name' => $this->string()->null()->defaultValue(null),
            'product_category' => $this->string()->null()->defaultValue(null),
            'sales_14d' => $this->float()->null()->defaultValue("0"),
            'sales_clicks_14d' => $this->float()->null()->defaultValue("0"),
            'orders_14d' => $this->float()->null()->defaultValue("0"),
            'units_sold_14d' => $this->float()->null()->defaultValue("0"),
            'new_to_brand_sales_14d' => $this->float()->null()->defaultValue("0"),
            'new_to_brand_purchases_14d' => $this->float()->null()->defaultValue("0"),
            'new_to_brand_units_sold_14d' => $this->float()->null()->defaultValue("0"),
            'new_to_brand_sales_percentage_14d' => $this->float()->null()->defaultValue("0"),
            'new_to_brand_purchases_percentage_14d' => $this->float()->null()->defaultValue("0"),
            'new_to_brand_units_sold_percentage_14d' => $this->float()->null()->defaultValue("0"),
            'units_sold_clicks_14d' => $this->float()->null()->defaultValue("0"),
            'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
            'marketplace'=> $this->string(100)->null()->defaultValue(null),
            'region'=> $this->string(100)->null()->defaultValue(null),
            'profile_id'=> $this->string(255)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
        ]);
        $this->createIndex('idx-sb_purchased_product-brand_id','{{%sb_purchased_product_report}}',['brand_id'],false);
        $this->createIndex('idx-sb_purchased_product-report_date','{{%sb_purchased_product_report}}',['report_date'],false);
        $this->createIndex('idx-sb_purchased_product-campaign_name','{{%sb_purchased_product_report}}',['campaign_name'],false);
        $this->createIndex('idx-sb_purchased_product-purchased_asin','{{%sb_purchased_product_report}}',['purchased_asin'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-sb_purchased_product-brand_id', '{{%sb_purchased_product_report}}');
        $this->dropIndex('idx-sb_purchased_product-report_date', '{{%sb_purchased_product_report}}');
        $this->dropIndex('idx-sb_purchased_product-campaign_name', '{{%sb_purchased_product_report}}');
        $this->dropIndex('idx-sb_purchased_product-purchased_asin', '{{%sb_purchased_product_report}}');
        $this->dropTable('{{%sb_purchased_product_report}}');
    }
}
