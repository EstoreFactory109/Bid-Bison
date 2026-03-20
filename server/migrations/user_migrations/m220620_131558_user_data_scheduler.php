<?php

use yii\db\Schema;
use yii\db\Migration;

class m220620_131558_user_data_scheduler extends Migration
{



    public function safeUp()
    {
       $this->createTable('{{%user_data_scheduler}}', [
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
            'daily_frequency' => $this->integer(11)->null()->defaultValue(1),
            'frequency_status' => $this->string(50)->null(),
            'daily_frequency_slots' => $this->string(255)->null(),
            'sync_process' => $this->string(255)->null(),
            'is_dependent' => $this->integer(11)->null(),
            'marketplace' => $this->string(100)->null(),
            'marketplace_id' => $this->string(100)->null(),
            'region' => $this->string(100)->null(),
            'profile_id'=> $this->string(255)->null()->defaultValue(null),
            'status' => $this->integer(11)->defaultValue(1),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null)
        ]);
        $this->createIndex('idx-user_data_scheduler-event_type','{{%user_data_scheduler}}',['event_type'],false);
        $this->createIndex('idx-user_data_scheduler-event_name','{{%user_data_scheduler}}',['event_name'],false);

    }

    public function safeDown()
    {
        $this->dropIndex('idx-user_data_scheduler-event_type', '{{%user_data_scheduler}}');
        $this->dropIndex('idx-user_data_scheduler-event_name', '{{%user_data_scheduler}}');
        $this->dropTable('{{%user_data_scheduler}}');
    }
}
