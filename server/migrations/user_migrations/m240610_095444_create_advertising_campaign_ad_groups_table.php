<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%advertising_campaign_ad_groups}}`.
 */
class m240610_095444_create_advertising_campaign_ad_groups_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%advertising_campaign_ad_groups}}', [
            'id' => $this->primaryKey(),
            'advertising_type' => $this->string(50)->null()->defaultValue(null),
            'campaign_id' => $this->string(100)->null()->defaultValue(null),
            'ad_group_name' => $this->string(150)->null()->defaultValue(null),
            'ad_group_id' => $this->string(100)->null()->defaultValue(null),
            'ad_group_state' => $this->string(50)->null()->defaultValue(null)->comment('e.g. ENABLED, PAUSED'),
            'default_bid' => $this->float()->null()->defaultValue(0),
            'targeting_type' => $this->string(50)->null()->defaultValue(null)->comment('e.g. AUTO, MANUAL, OTHER'),
            'marketplace_name' => $this->string(50)->null()->defaultValue(null),
            'campaigns_table_id' => $this->bigInteger()->null()->defaultValue(null),
            'marketplace_id' => $this->string(50)->null()->defaultValue(null),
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
        $this->dropTable('{{%advertising_campaign_ad_groups}}');
    }
}
