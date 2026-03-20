<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%day_parting_history_logs}}`.
 */
class m240902_123739_create_day_parting_history_logs_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%day_parting_history_logs}}', [
            'id' => $this->primaryKey(),
            'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
            'date' => $this->date()->null()->defaultValue(null),
            'day_parting_id' => $this->integer(11)->null()->defaultValue(null),
            'advertising_type' => $this->string(30),
            'campaign_id' => $this->string(50),
            'campaign_name' => $this->string(255),
            'ad_group_id' => $this->string(50),
            'ad_group_name' => $this->string(255),
            'target_id' => $this->string(50),
            'target_text' => $this->string(200)->null()->defaultValue(null),
            'targeting_expression_type' => $this->string(50),
            'targeting_expression_value' => $this->string(50),
            'keyword_id' => $this->string(50),
            'keyword_text' => $this->string(200),
            'match_type' => $this->string(50)->comment("e.g. EXACT, PHRASE, BROAD, OTHER"),
            'old_bid' => $this->float(),
            'new_bid' => $this->float(),
            'remark' => $this->text(),
            'marketplace_id' => $this->string(50),
            'marketplace_name' => $this->string(50),
            'profile_id' => $this->string(30),
            'status' => $this->integer(11)->defaultValue(0),
            'created_at' => $this->bigInteger(20),
            'updated_at' => $this->bigInteger(20),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%day_parting_history_logs}}');
    }
}
