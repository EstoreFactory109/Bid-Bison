<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%all_campaign_list}}`.
 */
class m240626_072658_create_all_campaign_list_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%all_campaign_list}}', [
            'id' => $this->primaryKey(),
            'ad_type' => $this->string(100),
            'campaign_id' => $this->string(100),
            'portfolio_id' => $this->string(100),
            'campaign_name' => $this->string(150),
            'start_date' => $this->date(),
            'end_date' => $this->date(),
            'state' => $this->string(30),
            'delivery_status' => $this->string(30),
            'bid_strategy' => $this->string(100),
            'placement_bid_adjustments' => $this->text(),
            'recurrence_time_period' => $this->string(50),
            'budget_type' => $this->string(50),
            'budget_amount' => $this->float(),
            'budget_currency' => $this->string(20),
            'targeting_settings' => $this->string(50),
            'top_of_search_placement' => $this->float()->null()->defaultValue(0),
            'product_pages_placement' => $this->float()->null()->defaultValue(0),
            'rest_of_search_placement' => $this->float()->null()->defaultValue(0),
            'bidding_strategy_type' => $this->string(100)->null()->defaultValue(null),
            'creation_date_time' => $this->string(50),
            'last_updated_date_time' => $this->string(50),
            'marketplace' => $this->string(100)->null(),
            'marketplace_id' => $this->string(100)->null(),
            'profile_id' => $this->string(100),
            'action' => $this->string(100)->null()->defaultValue(null),
            'action_value' => $this->string(100)->null()->defaultValue(null),
            'action_extra_value' => $this->string(100)->null()->defaultValue(null),
            'status' => $this->integer(11)->defaultValue(1),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null)
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%all_campaign_list}}');
    }
}
