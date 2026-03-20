<?php

use yii\db\Migration;

/**
 * Class m220715_055100_add_advertising_columns_in_user_table
 */
class m220715_055100_add_advertising_columns_in_user_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->addColumn('{{%users}}', 'amazon_advertising_client_id', $this->string()->after('user_status'));
        $this->addColumn('{{%users}}', 'amazon_advertising_client_secret', $this->string()->after('amazon_advertising_client_id'));
        $this->addColumn('{{%users}}', 'amazon_advertising_return_url', $this->string()->after('amazon_advertising_client_secret'));
        $this->addColumn('{{%users}}', 'amazon_advertising_response', $this->getDb()->getSchema()->createColumnSchemaBuilder('longtext')->after('amazon_advertising_return_url'));
        $this->addColumn('{{%users}}', 'amazon_advertising_access_token', $this->text()->after('amazon_advertising_response'));
        $this->addColumn('{{%users}}', 'amazon_advertising_refresh_token', $this->text()->after('amazon_advertising_access_token'));
        $this->addColumn('{{%users}}', 'amazon_advertising_token_type', $this->string()->after('amazon_advertising_refresh_token'));
        $this->addColumn('{{%users}}', 'amazon_advertising_access_token_expiry', $this->string()->after('amazon_advertising_refresh_token'));

    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropColumn('{{%users}}', 'amazon_advertising_client_id');
        $this->dropColumn('{{%users}}', 'amazon_advertising_client_secret');
        $this->dropColumn('{{%users}}', 'amazon_advertising_return_url');
        $this->dropColumn('{{%users}}', 'amazon_advertising_response');
        $this->dropColumn('{{%users}}', 'amazon_advertising_access_token');
        $this->dropColumn('{{%users}}', 'amazon_advertising_refresh_token');
        $this->dropColumn('{{%users}}', 'amazon_advertising_token_type');
        $this->dropColumn('{{%users}}', 'amazon_advertising_access_token_expiry');

        return false;
    }

    /*
    // Use up()/down() to run migration code without a transaction.
    public function up()
    {

    }

    public function down()
    {
        echo "m220715_055100_add_advertising_columns_in_user_table cannot be reverted.\n";

        return false;
    }
    */
}
