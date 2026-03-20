<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%recommendation_alerts_history}}`.
 */
class m250117_055809_create_recommendation_alerts_history_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%recommendation_alerts_history}}', [
            'id' => $this->primaryKey(),
            'history_date' => $this->date()->null()->defaultValue(null),
            'alert_type' => $this->string()->null()->defaultValue(null),
            'column_name' => $this->string()->null()->defaultValue(null),
            'previous_value' => $this->string()->null()->defaultValue(null),
            'new_value' => $this->string()->null()->defaultValue(null),
            'json_data' => $this->text()->null()->defaultValue(null),
            'marketplace_id' => $this->string(100)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'is_send' => $this->integer(11)->null()->defaultValue(0),
            'is_read' => $this->integer(11)->null()->defaultValue(0),
            'status'=> $this->integer(11)->null()->defaultValue(0),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%recommendation_alerts_history}}');
    }
}
