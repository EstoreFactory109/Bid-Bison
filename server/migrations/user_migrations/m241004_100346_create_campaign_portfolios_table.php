<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%campaign_portfolios}}`.
 */
class m241004_100346_create_campaign_portfolios_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%campaign_portfolios}}', [
            'id' => $this->primaryKey(),
            'portfolio_id' => $this->string()->null()->defaultValue(null),
            'name' => $this->string()->null()->defaultValue(null),
            'state' => $this->string(20)->null()->defaultValue(null),
            'in_budget' => $this->integer(3)->null()->defaultValue(0),
            'amount' => $this->float()->null()->defaultValue(0),
            'start_date' => $this->date()->null()->defaultValue(null),
            'end_date' => $this->date()->null()->defaultValue(null),
            'currency_code' => $this->string(20)->null()->defaultValue(null),
            'policy' => $this->string(50)->null()->defaultValue(null),
            'marketplace_name' => $this->string(50)->null()->defaultValue(null),
            'marketplace_id' => $this->string(50)->null()->defaultValue(null),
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
        $this->dropTable('{{%campaign_portfolios}}');
    }
}
