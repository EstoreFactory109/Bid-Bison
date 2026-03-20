<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%user_timezone}}`.
 */
class m241024_102032_create_user_timezone_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%user_timezone}}', [
            'id' => $this->primaryKey(),
            'user_id'=> $this->integer(11)->null()->defaultValue(null),
            'time_zone' => $this->string()->null()->defaultValue(null),
            'marketplace_id' => $this->string(100)->null()->defaultValue(null),
            'marketplace' => $this->string(100)->null()->defaultValue(null),
            'region'=> $this->string(100)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger()->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger()->null()->defaultValue(null),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%user_timezone}}');
    }
}
