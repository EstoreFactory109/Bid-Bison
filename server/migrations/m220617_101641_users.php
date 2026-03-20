<?php

use yii\db\Schema;
use yii\db\Migration;

class m220617_101641_users extends Migration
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
            '{{%users}}',
            [
                'id'=> $this->primaryKey(11),
                'rds_credential_id'=> $this->integer(11)->null()->defaultValue(null),
                'server_credential_id'=> $this->integer(11)->null()->defaultValue(null),
                'parent'=> $this->integer(11)->null()->defaultValue(0),
                'name'=> $this->string(255)->null()->defaultValue(null),
                'seller_name'=> $this->string(255)->null()->defaultValue(null),
                'user_type'=> $this->integer(11)->notNull(),
                'email'=> $this->string(255)->notNull(),
                'password'=> $this->string(255)->notNull(),
                'photo'=> $this->string(255)->null()->defaultValue(null),
                'db_name'=> $this->string(255)->null()->defaultValue(null),
                'contact_no'=> $this->string(50)->null()->defaultValue(null),
                'country_code' => $this->string(10)->null()->defaultValue(null),
                'first_name'=> $this->string(255)->null()->defaultValue(null),
                'last_name'=> $this->string(255)->null()->defaultValue(null),
                'country' => $this->string(50)->null()->defaultValue(null),
                'state' => $this->string(50)->null()->defaultValue(null),
                'city' => $this->string(50)->null()->defaultValue(null),
                'zip_code' => $this->string(50)->null()->defaultValue(null),
                'address'=> $this->string(255)->null()->defaultValue(null),
                'company_registration_number'=> $this->string(255)->null()->defaultValue(null),
                'company_name'=> $this->string(255)->null()->defaultValue(null),
                'status'=> $this->integer(11)->null()->defaultValue(0),
                'pending_reports'=> $this->integer(11)->null()->defaultValue(0),
                'user_status'=> $this->integer(11)->null()->defaultValue(0)->comment('for python code use'),
                'default_marketplace' => $this->string(25)->null()->defaultValue(null),
                'campaign_filter' => $this->text()->null()->defaultValue(null),
                'verification_code' => $this->integer(11)->null()->defaultValue(null),
                'email_verify'=> $this->integer(11)->null()->defaultValue(0),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'deleted_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'deleted_by'=> $this->integer(11)->null()->defaultValue(null),
            ],$tableOptions
        );
        $this->createIndex('idx-users-rds_credential_id','{{%users}}',['rds_credential_id'],false);
        $this->createIndex('idx-users-server_credential_id','{{%users}}',['server_credential_id'],false);

    }

    public function safeDown()
    {
        $this->dropIndex('idx-users-rds_credential_id', '{{%users}}');
        $this->dropIndex('idx-users-server_credential_id', '{{%users}}');
        $this->dropTable('{{%users}}');
    }
}
