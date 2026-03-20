<?php

use yii\db\Migration;

class m250808_041657_add_change_type_to_adv_rule_execution_logs extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
         $this->addColumn('adv_rule_execution_logs', 'change_type', $this->string()->null());
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
       $this->dropColumn('adv_rule_execution_logs', 'change_type');
    }

    /*
    // Use up()/down() to run migration code without a transaction.
    public function up()
    {

    }

    public function down()
    {
        echo "m250808_041657_add_change_type_to_adv_rule_execution_logs cannot be reverted.\n";

        return false;
    }
    */
}
