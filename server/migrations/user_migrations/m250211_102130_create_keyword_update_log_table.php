<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%keyword_update_log}}`.
 */
class m250211_102130_create_keyword_update_log_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%keyword_update_log}}', [
            'id' => $this->primaryKey(),
            'advertising_type' => $this->string(100)->null()->defaultValue(null),
            'campaign_id' => $this->string(255)->null()->defaultValue(null),
            'ad_group_id' => $this->string(255)->null()->defaultValue(null),
            'keyword' => $this->string(255)->null()->defaultValue(null),
            'keyword_id' => $this->string(255)->null()->defaultValue(null),
            'keyword_bid' => $this->float()->null()->defaultValue(0),
            'keyword_status' => $this->string(255)->null()->defaultValue(null),
            'note'=> $this->text()->null()->defaultValue(null),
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
        $this->dropTable('{{%keyword_update_log}}');
    }
}
