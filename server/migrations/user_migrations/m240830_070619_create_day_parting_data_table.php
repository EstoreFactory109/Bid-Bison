<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%day_parting_data}}`.
 */
class m240830_070619_create_day_parting_data_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';
        $this->createTable('{{%day_parting_data}}', [
            'id' => $this->primaryKey(),
            'name' => $this->string(255)->null()->defaultValue(null),
            'campaign_type' => $this->string(100)->null()->defaultValue(null),
            'days_data' => $this->text()->null()->defaultValue(null),
            'timing_data' => $this->text()->null()->defaultValue(null),
            'marketplace_id' => $this->string(100)->null()->defaultValue(null),
            'marketplace' => $this->string(100)->null()->defaultValue(null),
            'region' => $this->string(100)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'status'=> $this->integer(11)->null()->defaultValue(0),
        ], $tableOptions);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%day_parting_data}}');
    }
}
