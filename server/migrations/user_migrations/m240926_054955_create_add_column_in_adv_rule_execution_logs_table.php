<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%add_column_in_adv_rule_execution_logs}}`.
 */
class m240926_054955_create_add_column_in_adv_rule_execution_logs_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->addColumn('{{%adv_rule_execution_logs}}', 'rule_type', $this->string(50)->after('date'));
        $this->addColumn('{{%adv_rule_execution_logs}}', 'advertising_type', $this->string(30)->after('master_rule_id'));
        $this->addColumn('{{%adv_rule_execution_logs}}', 'targeting_expression_type', $this->string(30)->after('target_text'));
        $this->addColumn('{{%adv_rule_execution_logs}}', 'targeting_expression_value', $this->string(30)->after('targeting_expression_type'));
        $this->addColumn('{{%adv_rule_execution_logs}}', 'match_type', $this->string(30)->after('keyword_text'));
        $this->addColumn('{{%adv_rule_execution_logs}}', 'old_bid', $this->float()->after('match_type'));
        $this->addColumn('{{%adv_rule_execution_logs}}', 'new_bid', $this->float()->after('old_bid'));
        $this->addColumn('{{%adv_rule_execution_logs}}', 'old_budget', $this->float()->after('new_bid'));
        $this->addColumn('{{%adv_rule_execution_logs}}', 'new_budget', $this->float()->after('old_budget'));
        $this->addColumn('{{%adv_rule_execution_logs}}', 'display_change_text', $this->string(50)->after('new_budget'));
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropColumn('{{%adv_rule_execution_logs}}', 'rule_type');
        $this->dropColumn('{{%adv_rule_execution_logs}}', 'advertising_type');
        $this->dropColumn('{{%adv_rule_execution_logs}}', 'targeting_expression_type');
        $this->dropColumn('{{%adv_rule_execution_logs}}', 'targeting_expression_value');
        $this->dropColumn('{{%adv_rule_execution_logs}}', 'match_type');
        $this->dropColumn('{{%adv_rule_execution_logs}}', 'old_bid');
        $this->dropColumn('{{%adv_rule_execution_logs}}', 'new_bid');
        $this->dropColumn('{{%adv_rule_execution_logs}}', 'old_budget');
        $this->dropColumn('{{%adv_rule_execution_logs}}', 'new_budget');
        $this->dropColumn('{{%adv_rule_execution_logs}}', 'display_change_text');
    }
}
