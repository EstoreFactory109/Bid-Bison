<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%sp_advertised_product_report}}`.
 */
class m221226_064817_create_sp_advertised_product_report_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%sp_advertised_product_report}}', [
            'id' => $this->primaryKey(),
            'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
            'brand_id'=> $this->integer(11)->null()->defaultValue(null),
            'report_date'=> $this->date()->null()->defaultValue(null),
            'impressions'=> $this->integer(11)->null()->defaultValue(null),
            'clicks'=> $this->integer(11)->null()->defaultValue(null),
            'cost_per_click'=> $this->float()->null()->defaultValue("0"),
            'click_through_rate'=> $this->float()->null()->defaultValue("0"),
            'cost'=> $this->float()->null()->defaultValue("0"),
            'spend'=> $this->float()->null()->defaultValue("0"),
            'purchases1d'=> $this->float()->null()->defaultValue("0"),
            'purchases7d'=> $this->float()->null()->defaultValue("0"),
            'purchases14d'=> $this->float()->null()->defaultValue("0"),
            'purchases30d'=> $this->float()->null()->defaultValue("0"),
            'purchases_same_sku1d'=> $this->float()->null()->defaultValue("0"),
            'purchases_same_sku7d'=> $this->float()->null()->defaultValue("0"),
            'purchases_same_sku14d'=> $this->float()->null()->defaultValue("0"),
            'purchases_same_sku30d'=> $this->float()->null()->defaultValue("0"),
            'units_sold_clicks1d'=> $this->float()->null()->defaultValue("0"),
            'units_sold_clicks7d'=> $this->float()->null()->defaultValue("0"),
            'units_sold_clicks14d'=> $this->float()->null()->defaultValue("0"),
            'units_sold_clicks30d'=> $this->float()->null()->defaultValue("0"),
            'sales1d'=> $this->float()->null()->defaultValue("0"),
            'sales7d'=> $this->float()->null()->defaultValue("0"),
            'sales14d'=> $this->float()->null()->defaultValue("0"),
            'sales30d'=> $this->float()->null()->defaultValue("0"),
            'attributed_sales_same_sku1d'=> $this->float()->null()->defaultValue("0"),
            'attributed_sales_same_sku7d'=> $this->float()->null()->defaultValue("0"),
            'attributed_sales_same_sku14d'=> $this->float()->null()->defaultValue("0"),
            'attributed_sales_same_sku30d'=> $this->float()->null()->defaultValue("0"),
            'units_sold_same_sku1d'=> $this->float()->null()->defaultValue("0"),
            'units_sold_same_sku7d'=> $this->float()->null()->defaultValue("0"),
            'units_sold_same_sku14d'=> $this->float()->null()->defaultValue("0"),
            'units_sold_same_sku30d'=> $this->float()->null()->defaultValue("0"),
            'kindle_edition_normalized_pages_read14d'=> $this->float()->null()->defaultValue("0"),
            'kindle_edition_normalized_pages_royalties_14d'=> $this->float()->null()->defaultValue("0"),
            'sales_other_sku7d'=> $this->float()->null()->defaultValue("0"),
            'units_sold_other_sku7d'=> $this->float()->null()->defaultValue("0"),
            'acos_clicks7d'=> $this->float()->null()->defaultValue("0"),
            'acos_clicks14d'=> $this->float()->null()->defaultValue("0"),
            'roas_clicks7d'=> $this->float()->null()->defaultValue("0"),
            'roas_clicks14d'=> $this->float()->null()->defaultValue("0"),
            'campaign_budget_currency_code'=> $this->string(50)->null()->defaultValue(null),
            'portfolio_id'=> $this->string(255)->null()->defaultValue(null),
            'campaign_name'=> $this->string(255)->null()->defaultValue(null),
            'campaign_id'=> $this->string(255)->null()->defaultValue(null),
            'campaign_status'=> $this->string(50)->null()->defaultValue(null),
            'campaign_budget_amount'=> $this->float()->null()->defaultValue("0"),
            'campaign_budget_type'=> $this->string(50)->null()->defaultValue(null),
            'ad_group_name'=> $this->string(255)->null()->defaultValue(null),
            'ad_group_id'=> $this->string(255)->null()->defaultValue(null),
            'ad_id'=> $this->string(255)->null()->defaultValue(null),
            'advertised_asin'=> $this->string(255)->null()->defaultValue(null),
            'advertised_sku'=> $this->string(255)->null()->defaultValue(null),
            'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
            'marketplace'=> $this->string(100)->null()->defaultValue(null),
            'region'=> $this->string(100)->null()->defaultValue(null),
            'profile_id'=> $this->string(255)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
        ]);
        $this->createIndex('idx-sp_advertised_product_report-brand_id','{{%sp_advertised_product_report}}',['brand_id'],false);
        $this->createIndex('idx-sp_advertised_product_report-report_date','{{%sp_advertised_product_report}}',['report_date'],false);
        $this->createIndex('idx-sp_advertised_product_report-campaign_name','{{%sp_advertised_product_report}}',['campaign_name'],false);
        $this->createIndex('idx-sp_advertised_product_report-campaign_id','{{%sp_advertised_product_report}}',['campaign_id'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-sp_advertised_product_report-brand_id', '{{%sp_advertised_product_report}}');
        $this->dropIndex('idx-sp_advertised_product_report-report_date', '{{%sp_advertised_product_report}}');
        $this->dropIndex('idx-sp_advertised_product_report-campaign_name', '{{%sp_advertised_product_report}}');
        $this->dropIndex('idx-sp_advertised_product_report-campaign_id', '{{%sp_advertised_product_report}}');
        $this->dropTable('{{%sp_advertised_product_report}}');
    }
}
