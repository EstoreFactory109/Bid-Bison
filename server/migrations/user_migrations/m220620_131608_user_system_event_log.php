<?php

use yii\db\Schema;
use yii\db\Migration;

class m220620_131608_user_system_event_log extends Migration
{



    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%user_system_event_log}}',
            [
                'id'=> $this->primaryKey(11),
                'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
                'event_name'=> $this->string(255)->null()->defaultValue(null),
                'event_type'=> $this->string(255)->null()->defaultValue(null),
                'error_code'=> $this->string(50)->null()->defaultValue(null),
                'error_message'=> $this->text()->null()->defaultValue(null),
                'error_data'=> $this->text()->null()->defaultValue(null),
                'ip_address'=> $this->string(20)->null()->defaultValue(null),
                'url'=> $this->string(255)->null()->defaultValue(null),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            ],$tableOptions
        );
        $this->createIndex('idx-user_system_event_log-system_event_process_id','{{%user_system_event_log}}',['system_event_process_id'],false);

    }

    public function safeDown()
    {
        $this->dropIndex('idx-user_system_event_log-system_event_process_id', '{{%user_system_event_log}}');
        $this->dropTable('{{%user_system_event_log}}');
    }
}
