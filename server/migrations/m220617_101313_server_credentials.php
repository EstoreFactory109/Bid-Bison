<?php

use yii\db\Schema;
use yii\db\Migration;

class m220617_101313_server_credentials extends Migration
{

   public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%server_credentials}}',
            [
                'id'=> $this->primaryKey(11),
                'name'=> $this->string(255)->notNull(),
                'ip_address'=> $this->string(255)->null()->defaultValue(null),
                'public_ip_address'=> $this->string(255)->null()->defaultValue(null),
                'instance_type'=> $this->string(255)->null()->defaultValue(null),
                'platform'=> $this->string(255)->null()->defaultValue(null),
                'is_default'=> $this->tinyInteger(1)->null()->defaultValue(0),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'deleted_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'deleted_by'=> $this->integer(11)->null()->defaultValue(null),
            ],$tableOptions
        );

    }

    public function safeDown()
    {
        $this->dropTable('{{%server_credentials}}');
    }
}
