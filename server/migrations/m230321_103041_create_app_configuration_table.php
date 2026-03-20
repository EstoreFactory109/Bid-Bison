<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%app_configuration}}`.
 */
class m230321_103041_create_app_configuration_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable('{{%app_configuration}}', [
            'id' => $this->primaryKey(),
            'app_type' => $this->string()->null()->defaultValue(null),
            'app_developer_id' => $this->string()->null()->defaultValue(null),
            'lwa_application_id' => $this->string()->null()->defaultValue(null),
            'lwa_client_id' => $this->string()->null()->defaultValue(null),
            'lwa_client_secret' => $this->string()->null()->defaultValue(null),
            'lwa_return_url' => $this->string()->null()->defaultValue(null),
            'lwa_arn' => $this->string()->null()->defaultValue(null),
            'aws_access_key' => $this->string()->null()->defaultValue(null),
            'aws_secret_key' => $this->string()->null()->defaultValue(null),
            'aws_iam_access_key' => $this->string()->null()->defaultValue(null),
            'aws_iam_secret_key' => $this->string()->null()->defaultValue(null),
            'aws_region' => $this->string()->null()->defaultValue(null),
            'advertising_client_id' => $this->string()->null()->defaultValue(null),
            'advertising_client_secret' => $this->string()->null()->defaultValue(null),
            'advertising_return_url' => $this->string()->null()->defaultValue(null),
            'created_at' => $this->bigInteger()->null()->defaultValue(null),
            'updated_at' => $this->bigInteger()->null()->defaultValue(null)
        ], $tableOptions);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%app_configuration}}');
    }
}
