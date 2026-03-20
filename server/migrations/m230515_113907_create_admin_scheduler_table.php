<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%admin_scheduler}}`.
 */
class m230515_113907_create_admin_scheduler_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%admin_scheduler}}', [
            'id' => $this->primaryKey(),
            'event_process_type' => $this->string(50)->null(),
            'event_type' => $this->string(255)->null(),
            'event_name' => $this->string(255)->null(),
            'event_label' => $this->string(255)->null(),
            'previous_days' => $this->integer(11)->null()->defaultValue(0),
            'previous_status' => $this->string(50)->null(),
            'update_daily_days' => $this->integer(11)->null()->defaultValue(0),
            'update_daily_status' => $this->string(50)->null(),
            'request_delay' => $this->integer(11)->null()->defaultValue(0)->comment('this column sets a delay for the report request'),
            'groupby_days' => $this->integer(11)->null()->defaultValue(0),
            'current_day_hr_frequency' => $this->integer(11)->null()->defaultValue(0),
            'current_day_delay_hr_frequency' => $this->integer(11)->null()->defaultValue(0),
            'last_execution_time' => $this->bigInteger(20)->null()->defaultValue(null),
            'daily_frequency' => $this->integer(11)->null()->defaultValue(1),
            'frequency_status' => $this->string(50)->null(),
            'daily_frequency_slots' => $this->string(255)->null(),
            'sync_process' => $this->string(255)->null(),
            'is_dependent' => $this->integer(11)->null(),
            'marketplace' => $this->string(100)->null(),
            'marketplace_id' => $this->string(100)->null(),
            'status' => $this->integer(11)->defaultValue(1),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null)
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%admin_scheduler}}');
    }
}
