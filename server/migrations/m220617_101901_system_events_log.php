<?php

use yii\db\Schema;
use yii\db\Migration;

class m220617_101901_system_events_log extends Migration
{

    public function init()
    {
        $this->db = 'db';
        parent::init();
    }

    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%system_events_log}}',
            [
                'id'=> $this->primaryKey(11),
                'user_id'=> $this->integer(11)->null()->defaultValue(null),
                'seller_name'=> $this->string(255)->null()->defaultValue(null),
                'email'=> $this->string(255)->null()->defaultValue(null),
                'event_name'=> $this->string(255)->null()->defaultValue(null),
                'event_type'=> $this->string(255)->null()->defaultValue(null),
                'error_code'=> $this->string(50)->null()->defaultValue(null),
                'error_message'=> $this->string(255)->null()->defaultValue(null),
                'error_data'=> $this->text()->null()->defaultValue(null),
                'ip_address'=> $this->string(20)->null()->defaultValue(null),
                'url'=> $this->string(255)->null()->defaultValue(null),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            ],$tableOptions
        );
        $this->createIndex('idx-system_events_log-user_id','{{%system_events_log}}',['user_id'],false);

    }

    public function safeDown()
    {
        $this->dropIndex('idx-system_events_log-user_id', '{{%system_events_log}}');
        $this->dropTable('{{%system_events_log}}');
    }
}
