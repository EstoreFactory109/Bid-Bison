<?php

use yii\db\Schema;
use yii\db\Migration;

class m220617_101204_rds_credentials extends Migration
{

   public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%rds_credentials}}',
            [
                'id'=> $this->primaryKey(11),
                'name'=> $this->string(255)->notNull(),
                'size'=> $this->string(255)->null()->defaultValue(null),
                'hostname'=> $this->string(255)->notNull(),
                'username'=> $this->string(255)->notNull(),
                'password'=> $this->string(255)->notNull(),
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
        $this->dropTable('{{%rds_credentials}}');
    }
}
