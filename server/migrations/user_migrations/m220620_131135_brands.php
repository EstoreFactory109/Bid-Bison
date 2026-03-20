<?php

use yii\db\Schema;
use yii\db\Migration;

class m220620_131135_brands extends Migration
{



    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%brands}}',
            [
                'id'=> $this->primaryKey(11),
                'name'=> $this->string(100)->notNull(),
                'slug'=> $this->string(100)->null()->defaultValue(null),
                'marketplace'=> $this->string(100)->null()->defaultValue(null),
                'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
                'region'=> $this->string(100)->null()->defaultValue(null),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'created_by'=> $this->integer(11)->null()->defaultValue(null),
                'updated_by'=> $this->integer(11)->null()->defaultValue(null),
                'status'=> $this->integer(11)->null()->defaultValue(0),
            ],$tableOptions
        );
        $this->createIndex('name','{{%brands}}',['name'],false);
        $this->createIndex('slug','{{%brands}}',['slug'],false);

    }

    public function safeDown()
    {
        $this->dropIndex('name', '{{%brands}}');
        $this->dropIndex('slug', '{{%brands}}');
        $this->dropTable('{{%brands}}');
    }
}
