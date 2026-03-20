<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%sales_channels}}`.
 */
class m250825_121050_create_sales_channels_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%sales_channels}}', [
            'id' => $this->primaryKey(),
            'name' => $this->string(100)->null(),
            'currency_code' => $this->string(10)->null(),
            'currency_symbol' => $this->string(10)->null(),
            'region' => $this->string(50)->null(),
            'created_at' => $this->bigInteger()->null(),
            'updated_at' => $this->bigInteger()->null(),
            'status' => $this->smallInteger()->defaultValue(0),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%sales_channels}}');
    }
}
