<?php

use yii\db\Schema;
use yii\db\Migration;

class m220617_101642_Relations extends Migration
{

    public function init()
    {
       $this->db = 'db';
       parent::init();
    }

    public function safeUp()
    {
        $this->addForeignKey('fk_users_rds_credential_id',
            '{{%users}}','rds_credential_id',
            '{{%rds_credentials}}','id',
            'CASCADE','CASCADE'
         );
        $this->addForeignKey('fk_users_server_credential_id',
            '{{%users}}','server_credential_id',
            '{{%server_credentials}}','id',
            'CASCADE','CASCADE'
         );
    }

    public function safeDown()
    {
        $this->dropForeignKey('fk_users_rds_credential_id', '{{%users}}');
        $this->dropForeignKey('fk_users_server_credential_id', '{{%users}}');
    }
}
