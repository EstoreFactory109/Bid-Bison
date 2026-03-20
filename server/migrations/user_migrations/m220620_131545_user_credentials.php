<?php

use yii\db\Schema;
use yii\db\Migration;

class m220620_131545_user_credentials extends Migration
{



    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%user_credentials}}',
            [
                'id'=> $this->primaryKey(11),
                'app_id'=> $this->integer(11)->null()->defaultValue(null),
                'app_type'=> $this->string(100)->null()->defaultValue(null),
                'credential_type'=> $this->string(100)->null()->defaultValue(null),
                'seller_id' => $this->string(100)->null()->defaultValue(null),
                'seller_name' => $this->string(255)->null()->defaultValue(null),
                'seller_type' => $this->string(50)->null()->defaultValue(null),
                'credential_details'=> $this->text()->null()->defaultValue(null),
                'marketplace'=> $this->string(100)->null()->defaultValue(null),
                'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
                'region'=> $this->string(100)->null()->defaultValue(null),
                'status'=> $this->integer(11)->null()->defaultValue(0),
                'is_cogs_consider'=> $this->integer(11)->null()->defaultValue(0),
                'profile_id'=> $this->string(255)->null()->defaultValue(null),
                'last_used_datetime'=> $this->bigInteger(20)->null()->defaultValue(null),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'deleted_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'deleted_by'=> $this->integer(11)->null()->defaultValue(null),
            ],$tableOptions
        );

    }

    public function safeDown()
    {
        $this->dropTable('{{%user_credentials}}');
    }
}
