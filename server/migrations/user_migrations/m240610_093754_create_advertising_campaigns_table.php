<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%advertising_campaigns}}`.
 */
class m240610_093754_create_advertising_campaigns_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%advertising_campaigns}}', [
            'id' => $this->primaryKey(),
            'advertising_type' => $this->string(50)->null()->defaultValue(null),
            'campaign_name' => $this->string(150)->null()->defaultValue(null),
            'campaign_id' => $this->string(100)->null()->defaultValue(null),
            'start_date' => $this->date()->null()->defaultValue(null),
            'end_date' => $this->date()->null()->defaultValue(null),
            'targeting_type' => $this->string(50)->null()->defaultValue(null)->comment('e.g. AUTO, MANUAL, OTHER'),
            'budget_type' => $this->string(30)->null()->defaultValue(null),
            'budget_amount' => $this->float()->null()->defaultValue(0),
            'daily_limit' => $this->float()->null()->defaultValue(0),
            'budget_currency' => $this->string(20)->null()->defaultValue(null),
            'top_of_search_placement' => $this->float()->null()->defaultValue(0),
            'product_pages_placement' => $this->float()->null()->defaultValue(0),
            'rest_of_search_placement' => $this->float()->null()->defaultValue(0),
            'bidding_strategy_type' => $this->string(100)->null()->defaultValue(null),
            'campaign_state' => $this->string(20)->null()->defaultValue(null),
            'portfolio_id' => $this->string(100)->null()->defaultValue(null),
            'brand_entity_id' => $this->string(100)->null()->defaultValue(null),
            'goal' => $this->string(100)->null()->defaultValue(null),
            'cost_type' => $this->string(100)->null()->defaultValue(null),
            'smart_default' => $this->string(100)->null()->defaultValue(null),
            'bidding' => $this->text()->null()->defaultValue(null),
            'marketplace_name' => $this->string(50)->null()->defaultValue(null),
            'marketplace_id' => $this->string(50)->null()->defaultValue(null),
            'is_fully_created' => $this->integer()->null()->defaultValue(0),
            'note' => $this->text()->null()->defaultValue(null),
            'status' => $this->integer()->null()->defaultValue(0),
            'created_at' => $this->bigInteger()->null()->defaultValue(null),
            'updated_at' => $this->bigInteger()->null()->defaultValue(null),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%advertising_campaigns}}');
    }
}
