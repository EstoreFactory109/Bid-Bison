<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%adv_rule_execution_logs}}`.
 */
class m240626_072409_create_adv_rule_execution_logs_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%adv_rule_execution_logs}}', [
            'id' => $this->primaryKey(),
            'date' => $this->date(),
            'rule_name' => $this->string(50),
            'rule_id' => $this->integer(11),
            'master_rule_id' => $this->integer(11),
            'campaign_id' => $this->string(50),
            'campaign_name' => $this->string(255),
            'ad_group_id' => $this->string(50),
            'ad_group_name' => $this->string(255),
            'target_id' => $this->string(50),
            'target_text' => $this->string(200)->null()->defaultValue(null),
            'keyword_id' => $this->string(50),
            'keyword_text' => $this->string(200),
            'message' => $this->text(),
            'remark' => $this->text(),
            'marketplace_id' => $this->string(50),
            'marketplace_name' => $this->string(50),
            'profile_id' => $this->string(30),
            'created_at' => $this->bigInteger(20),
            'updated_at' => $this->bigInteger(20),
            'status' => $this->integer(11)->defaultValue(0),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%adv_rule_execution_logs}}');
    }
}
