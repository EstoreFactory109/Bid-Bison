<?php

use yii\db\Schema;
use yii\db\Migration;

class m220620_131626_system_event_processes extends Migration
{



    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%system_event_processes}}',
            [
                'id'=> $this->primaryKey(11),
                'user_data_scheduler_id'=> $this->integer(11)->null()->defaultValue(null),
                'event_date'=> $this->date()->null()->defaultValue(null),
                'event_name'=> $this->string(255)->null()->defaultValue(null),
                'event_type'=> $this->string(255)->null()->defaultValue(null),
                'event_status'=> $this->string(255)->null()->defaultValue(null),
                'event_details'=> $this->text()->null()->defaultValue(null),
                'priority'=> $this->integer(11)->null()->defaultValue(null),
                'retry_count'=> $this->integer(11)->null()->defaultValue(0),
                'is_dependent'=> $this->integer(11)->null()->defaultValue(null),
                'execution_time'=> $this->string(50)->null()->defaultValue(null),
                'request_time'=> $this->bigInteger(20)->null()->defaultValue(null),
                'download_time'=> $this->bigInteger(20)->null()->defaultValue(null),
                'is_day_parting' => $this->integer(11)->null()->defaultValue(0),
                'marketplace_type' => $this->string(50)->null()->defaultValue(null),
                'marketplace'=> $this->string(100)->null()->defaultValue(null),
                'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
                'region'=> $this->string(100)->null()->defaultValue(null),
                'profile_id'=> $this->string(255)->null()->defaultValue(null),
                'status'=> $this->integer(11)->null()->defaultValue(0),
                'note'=> $this->text()->null()->defaultValue(null),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            ],$tableOptions
        );
        $this->createIndex('idx-system_event_processes-event_date','{{%system_event_processes}}',['event_date'],false);
        $this->createIndex('idx-system_event_processes-event_type','{{%system_event_processes}}',['event_type'],false);
        $this->createIndex('idx-system_event_processes-event_name','{{%system_event_processes}}',['event_name'],false);

    }

    public function safeDown()
    {
        $this->dropIndex('idx-system_event_processes-event_date', '{{%system_event_processes}}');
        $this->dropIndex('idx-system_event_processes-event_type', '{{%system_event_processes}}');
        $this->dropIndex('idx-system_event_processes-event_name', '{{%system_event_processes}}');
        $this->dropTable('{{%system_event_processes}}');
    }
}
