<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%rule_management}}`.
 */
class m240624_121021_create_rule_management_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%rule_management}}', [
            'id' => $this->primaryKey(),
            'master_rule_id' =>$this->integer(11),
            'rule_name' => $this->string(200),
            'rule_type' => $this->string(100),
            'filtered_by' => $this->text()->null()->defaultValue(null),
            'campaign_list' => $this->text(),
            'asin_included' => $this->text(),
            'criteria' => $this->text(),
            'bid_change_type' => $this->string(50),
            'bid_value' => $this->float(),
            'bid_value_type' => $this->string(50),
            'min_bid' => $this->float(),
            'max_bid' => $this->float(),
            'max_afford_bid' => $this->float(),
            'frequency' => $this->text(),
            'move_from_negative_targeting' => $this->string(100),
            'move_to_negative_targeting_type' => $this->string(100),
            'move_to_negative_targeting_name' => $this->string(100),
            'move_to_negative_targeting_ids' => $this->text(),
            'time_periods' => $this->text(),
            'exclude_campaigns' => $this->text(),
            'budget_rule_type' => $this->string(100),
            'budget_date_range' => $this->text(),
            'budget_recommended_events' => $this->text(),
            'recurrence' => $this->text(),
            'performance_metric' => $this->text(),
            'increase_by_percentage' => $this->float(),
            'increased_budget_amount' => $this->float(),
            'rule_status' => $this->string(50),
            'next_execution_time' => $this->bigInteger(20),
            'previous_execution_time' => $this->bigInteger(20),
            'marketplace_name' => $this->string(50),
            'marketplace_id' => $this->string(30),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'deleted_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'status' => $this->integer(10)->defaultValue(0),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%rule_management}}');
    }
}
