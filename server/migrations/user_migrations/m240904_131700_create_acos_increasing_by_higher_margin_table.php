<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%acos_increasing_by_higher_margin}}`.
 */
class m240904_131700_create_acos_increasing_by_higher_margin_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';
        $this->createTable('{{%acos_increasing_by_higher_margin}}', [
            'id' => $this->primaryKey(),
            'date' => $this->date()->null()->defaultValue(null),
            'advertising_type' => $this->string(50)->null()->defaultValue(null),
            'previous_start_date' => $this->date()->null()->defaultValue(null),
            'previous_end_date' => $this->date()->null()->defaultValue(null),
            'previous_cost' => $this->float()->null()->defaultValue(0),
            'previous_sales' => $this->float()->null()->defaultValue(0),
            'previous_acos' => $this->float()->null()->defaultValue(0),
            'current_start_date' => $this->date()->null()->defaultValue(null),
            'current_end_date' => $this->date()->null()->defaultValue(null),
            'current_cost' => $this->float()->null()->defaultValue(0),
            'current_sales' => $this->float()->null()->defaultValue(0),
            'current_acos' => $this->float()->null()->defaultValue(0),
            'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
            'marketplace'=> $this->string(100)->null()->defaultValue(null),
            'region'=> $this->string(100)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'status'=> $this->integer(11)->null()->defaultValue(0),
        ], $tableOptions);
        $this->createIndex('idx-advertising_type','{{%acos_increasing_by_higher_margin}}',['advertising_type'],false);
        $this->createIndex('idx-previous_acos','{{%acos_increasing_by_higher_margin}}',['previous_acos'],false);
        $this->createIndex('idx-current_acos','{{%acos_increasing_by_higher_margin}}',['current_acos'],false);
        $this->createIndex('idx-marketplace_id','{{%acos_increasing_by_higher_margin}}',['marketplace_id'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-advertising_type', '{{%acos_increasing_by_higher_margin}}');
        $this->dropIndex('idx-previous_acos', '{{%acos_increasing_by_higher_margin}}');
        $this->dropIndex('idx-current_acos', '{{%acos_increasing_by_higher_margin}}');
        $this->dropIndex('idx-marketplace_id', '{{%acos_increasing_by_higher_margin}}');
        $this->dropTable('{{%acos_increasing_by_higher_margin}}');
    }
}
