<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%sb_campaigns_list}}`.
 */
class m240606_111310_create_sb_campaigns_list_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%sb_campaigns_list}}', [
            'id' => $this->primaryKey(),
            'campaign_id' => $this->string(255)->null()->defaultValue(null),
            'campaign_name' => $this->string(255)->null()->defaultValue(null),
            'budget'=> $this->float()->null()->defaultValue("0"),
            'start_date' => $this->date()->null()->defaultValue(null),
            'bid_optimization' => $this->integer()->null()->defaultValue(0),
            'portfolio_id' => $this->string(255)->null()->defaultValue(null),
            'ad_format' => $this->string(100)->null()->defaultValue(null),
            'bid_adjustments' => $this->text()->null()->defaultValue(null),
            'budget_type' => $this->string(100)->null()->defaultValue(null),
            'state' => $this->string(100)->null()->defaultValue(null),
            'serving_status' => $this->string(100)->null()->defaultValue(null),
            'brand_entity_id' => $this->string(100)->null()->defaultValue(null),
            'creative' => $this->text()->null()->defaultValue(null),
            'landing_page' => $this->text()->null()->defaultValue(null),
            'supply_source' => $this->string(100)->null()->defaultValue(null),
            'marketplace_id' => $this->string(100)->null()->defaultValue(null),
            'marketplace' => $this->string(100)->null()->defaultValue(null),
            'profile_id' => $this->string(255)->null()->defaultValue(null),
            'created_at' => $this->bigInteger()->null()->defaultValue(null),
            'updated_at' => $this->bigInteger()->null()->defaultValue(null),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%sb_campaigns_list}}');
    }
}
