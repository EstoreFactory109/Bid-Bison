<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%campaign_update_log}}`.
 */
class m240614_091733_create_campaign_update_log_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%campaign_update_log}}', [
            'id' => $this->primaryKey(),
            'campaign_id' => $this->string(200)->null()->defaultValue(null),
            'campaign_name' => $this->string(255)->null()->defaultValue(null),
            'ad_group_id' => $this->string(50)->null()->defaultValue(null),
            'ad_group_name' => $this->string(100)->null()->defaultValue(null),
            'old_bid' => $this->string(100)->null()->defaultValue(null),
            'new_bid' => $this->string(100)->null()->defaultValue(null),
            'update_type' => $this->string(100)->null()->defaultValue(null),
            'advertising_type' => $this->string(100)->null()->defaultValue(null),
            'old_budget' => $this->float()->null()->defaultValue(0),
            'new_budget' => $this->float()->null()->defaultValue(0),
            'message' => $this->text()->null()->defaultValue(null),
            'remark' => $this->text()->null()->defaultValue(null),
            'marketplace' => $this->string(100)->null()->defaultValue(null),
            'marketplace_id' => $this->string(100)->null()->defaultValue(null),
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
        $this->dropTable('{{%campaign_update_log}}');
    }
}
