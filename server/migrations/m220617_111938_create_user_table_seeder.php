<?php

use yii\db\Migration;

/**
 * Class m220617_111938_create_user_table_seeder
 */
class m220617_111938_create_user_table_seeder extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->insert('rds_credentials',array(
            'name'=> 'esf-user' ,
            'size'=> '',
            'hostname'=> DB_HOST,
            'username'=> DB_USERNAME,
            'password'=> DB_PASSWORD,
            'is_default'=> 1,
            'created_at'=> time(),
            'updated_at'=> time(),
        ));

        $this->insert('server_credentials',array(
            'name'=> 'ec2_server' ,
            'ip_address'=> '',
            'public_ip_address'=> '',
            'instance_type'=> 't2.small',
            'platform'=> 'ubuntu',
            'is_default'=> '1',
            'created_at'=> time(),
            'updated_at'=> time(),
        ));


        $this->insert('users',array(
            'rds_credential_id'=> 1 ,
            'server_credential_id'=> 1,
            'name'=> 'Admin',
            'seller_name'=> '',
            'user_type'=> '1',
            'email'=> 'admin@esf.com',
            'password'=> md5('admin@esf.com'),
            'status'=> 1,
            'created_at'=> time(),
            'updated_at'=> time(),
        ));
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        echo "m220617_111938_create_user_table_seeder cannot be reverted.\n";

        return false;
    }


}
