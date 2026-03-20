<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%master_rule_data}}`.
 */
class m240625_084855_create_master_rule_data_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%master_rule_data}}', [
            'id' => $this->primaryKey(),
            'name' => $this->string(100),
            'description' => $this->text()->null()->defaultValue(null),
            'campaign_list' => $this->text(),
            'asin_included' => $this->text(),
            'rule_type' => $this->string(50),
            'rule_status' => $this->string(50),
            'rule_mode' => $this->string(30)->null()->defaultValue(null),
            'schedule_type' => $this->string(30)->null()->defaultValue(null),
            'schedule_day' => $this->integer()->null()->defaultValue(0),
            'schedule_day_name' => $this->string(10)->null()->defaultValue(null),
            'schedule_week_days' => $this->text()->null()->defaultValue(null),
            'schedule_week_day_index' => $this->integer()->null()->defaultValue(null),
            'next_execution_time' => $this->bigInteger(20),
            'previous_execution_time' => $this->bigInteger(20),
            'marketplace_name' => $this->string(50),
            'marketplace_id' => $this->string(30),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'deleted_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'status' => $this->integer(10)->defaultValue(0),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%master_rule_data}}');
    }
}
