<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%adv_performance_reduced}}`.
 */
class m240913_101419_create_adv_performance_reduced_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';
        $this->createTable('{{%adv_performance_reduced}}', [
            'id' => $this->primaryKey(),
            'date' => $this->date()->null()->defaultValue(null),
            'advertising_type' => $this->string(50)->null()->defaultValue(null),
            'previous_start_date' => $this->date()->null()->defaultValue(null),
            'previous_end_date' => $this->date()->null()->defaultValue(null),
            'previous_sales' => $this->float()->null()->defaultValue(0),
            'current_start_date' => $this->date()->null()->defaultValue(null),
            'current_end_date' => $this->date()->null()->defaultValue(null),
            'current_sales' => $this->float()->null()->defaultValue(0),
            'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
            'marketplace'=> $this->string(100)->null()->defaultValue(null),
            'region'=> $this->string(100)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'status'=> $this->integer(11)->null()->defaultValue(0),
        ], $tableOptions);
        $this->createIndex('idx-advertising_type','{{%adv_performance_reduced}}',['advertising_type'],false);
        $this->createIndex('idx-previous_sales','{{%adv_performance_reduced}}',['previous_sales'],false);
        $this->createIndex('idx-current_sales','{{%adv_performance_reduced}}',['current_sales'],false);
        $this->createIndex('idx-marketplace_id','{{%adv_performance_reduced}}',['marketplace_id'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-advertising_type', '{{%adv_performance_reduced}}');
        $this->dropIndex('idx-previous_sales', '{{%adv_performance_reduced}}');
        $this->dropIndex('idx-current_sales', '{{%adv_performance_reduced}}');
        $this->dropIndex('idx-marketplace_id', '{{%adv_performance_reduced}}');
        $this->dropTable('{{%adv_performance_reduced}}');
    }
}
