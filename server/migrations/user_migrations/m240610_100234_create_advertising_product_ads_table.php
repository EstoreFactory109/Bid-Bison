<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%advertising_product_ads}}`.
 */
class m240610_100234_create_advertising_product_ads_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%advertising_product_ads}}', [
            'id' => $this->primaryKey(),
            'advertising_type' => $this->string(50)->null()->defaultValue(null),
            'campaign_id' => $this->string(100)->null()->defaultValue(null),
            'ad_group_id' => $this->string(100)->null()->defaultValue(null),
            'product_ad_id' => $this->string(100)->null()->defaultValue(null),
            'product_ads_state' => $this->string(50)->null()->defaultValue(null)->comment('e.g. ENABLED, PAUSED'),
            'sku' => $this->string(150)->null()->defaultValue(null),
            'asin' => $this->string(50)->null()->defaultValue(null),
            'product_title' => $this->text()->null()->defaultValue(null),
            'marketplace_name' => $this->string(50)->null()->defaultValue(null),
            'ad_group_table_id' => $this->bigInteger()->null()->defaultValue(null),
            'campaigns_table_id' => $this->bigInteger()->null()->defaultValue(null),
            'marketplace_id' => $this->string(50)->null()->defaultValue(null),
            'status' => $this->integer()->null()->defaultValue(0),
            'created_at' => $this->bigInteger()->null()->defaultValue(null),
            'updated_at' => $this->bigInteger()->null()->defaultValue(null),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%advertising_product_ads}}');
    }
}
