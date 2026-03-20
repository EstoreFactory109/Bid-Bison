<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%campaigns_list}}`.
 */
class m240617_060353_create_campaigns_list_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%campaigns_list}}', [
            'id' => $this->primaryKey(),
            'system_event_process_id' => $this->integer()->null()->defaultValue(null),
            'campaign_id' => $this->string(255)->null()->defaultValue(null),
            'ad_product' => $this->string(100)->null()->defaultValue(null),
            'portfolio_id' => $this->string(255)->null()->defaultValue(null),
            'name' => $this->string(255)->null()->defaultValue(null),
            'start_date' => $this->date()->null()->defaultValue(null),
            'end_date' => $this->date()->null()->defaultValue(null),
            'last_updated_date_time' => $this->string(100)->null()->defaultValue(null),
            'creation_date_time' => $this->string(100)->null()->defaultValue(null),
            'state' => $this->string(100)->null()->defaultValue(null),
            'delivery_status' => $this->string(100)->null()->defaultValue(null),
            'delivery_reasons' => $this->text()->null()->defaultValue(null),
            'brand_entity_id' => $this->string(255)->null()->defaultValue(null),
            'optimization' => $this->text()->null()->defaultValue(null),
            'budget_caps' => $this->text()->null()->defaultValue(null),
            'targeting_settings' => $this->string(100)->null()->defaultValue(null),
            'cost_type' => $this->string(100)->null()->defaultValue(null),
            'tags' => $this->text()->null()->defaultValue(null),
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
        $this->dropTable('{{%campaigns_list}}');
    }
}
