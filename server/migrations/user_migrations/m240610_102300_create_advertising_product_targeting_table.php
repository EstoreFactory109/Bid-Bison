<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%advertising_product_targeting}}`.
 */
class m240610_102300_create_advertising_product_targeting_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%advertising_product_targeting}}', [
            'id' => $this->primaryKey(),
            'advertising_type' => $this->string(50)->null()->defaultValue(null),
            'campaign_id' => $this->string(100)->null()->defaultValue(null),
            'ad_group_id' => $this->string(100)->null()->defaultValue(null),
            'target_id' => $this->string(100)->null()->defaultValue(null),
            'resolved_expression_type' => $this->string(100)->null()->defaultValue(null),
            'resolved_expression_value' => $this->string(100)->null()->defaultValue(null),
            'product_targeting_state' => $this->string(50)->null()->defaultValue(null)->comment('e.g. ENABLED, PAUSED'),
            'targeting_expression_type' => $this->string(100)->null()->defaultValue(null),
            'targeting_expression_value' => $this->string(100)->null()->defaultValue(null),
            'bid' => $this->float()->null()->defaultValue(0),
            'targeting_type' => $this->string(50)->null()->defaultValue(null)->comment('e.g. AUTO, MANUAL, OTHER'),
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
        $this->dropTable('{{%advertising_product_targeting}}');
    }
}
