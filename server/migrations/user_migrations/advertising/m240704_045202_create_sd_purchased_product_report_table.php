<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%sd_purchased_product_report}}`.
 */
class m240704_045202_create_sd_purchased_product_report_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%sd_purchased_product_report}}', [
            'id' => $this->primaryKey(),
            'system_event_process_id' => $this->integer()->null()->defaultValue(null),
            'brand_id' => $this->integer()->null()->defaultValue(null),
            'report_date' => $this->date()->null()->defaultValue(null),
            'ad_group_name' => $this->string()->null()->defaultValue(null),
            'ad_group_id' => $this->string()->null()->defaultValue(null),
            'asin_brand_halo' => $this->integer()->null()->defaultValue(null),
            'campaign_budget_currency_code' => $this->string(50)->null()->defaultValue(null),
            'campaign_name' => $this->string()->null()->defaultValue(null),
            'campaign_id' => $this->string()->null()->defaultValue(null),
            'conversions_brand_halo' => $this->integer()->null()->defaultValue(null),
            'conversions_brand_halo_clicks' => $this->integer()->null()->defaultValue(null),
            'promoted_asin' => $this->string()->null()->defaultValue(null),
            'promoted_sku' => $this->string()->null()->defaultValue(null),
            'sales_brand_halo' => $this->integer()->null()->defaultValue(null),
            'sales_brand_halo_clicks' => $this->integer()->null()->defaultValue(null),
            'units_sold_brand_halo' => $this->integer()->null()->defaultValue(null),
            'units_sold_brand_halo_clicks' => $this->integer()->null()->defaultValue(null),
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
        $this->dropTable('{{%sd_purchased_product_report}}');
    }
}
