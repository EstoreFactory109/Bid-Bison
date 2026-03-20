<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%campaign_getting_rejected}}`.
 */
class m240926_045730_create_campaign_getting_rejected_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';
        $this->createTable('{{%campaign_getting_rejected}}', [
            'id' => $this->primaryKey(),
            'advertising_type' => $this->string(50)->null()->defaultValue(null),
            'campaign_id' => $this->string(50)->null()->defaultValue(null),
            'campaign_name' => $this->string(255)->null()->defaultValue(null),
            'ad_group_id' => $this->string(50)->null()->defaultValue(null),
            'serving_status' => $this->string(50)->null()->defaultValue(null),
            'state' => $this->string(50)->null()->defaultValue(null),
            'creation_date' => $this->bigInteger(20)->null()->defaultValue(null),
            'last_updated_date' => $this->bigInteger(20)->null()->defaultValue(null),
            'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
            'marketplace'=> $this->string(100)->null()->defaultValue(null),
            'region'=> $this->string(100)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'status'=> $this->integer(11)->null()->defaultValue(0),
        ], $tableOptions);
        $this->createIndex('idx-advertising_type','{{%campaign_getting_rejected}}',['advertising_type'],false);
        $this->createIndex('idx-campaign_id','{{%campaign_getting_rejected}}',['campaign_id'],false);
        $this->createIndex('idx-campaign_name','{{%campaign_getting_rejected}}',['campaign_name'],false);
        $this->createIndex('idx-ad_group_id','{{%campaign_getting_rejected}}',['ad_group_id'],false);
        $this->createIndex('idx-serving_status','{{%campaign_getting_rejected}}',['serving_status'],false);
        $this->createIndex('idx-marketplace_id','{{%campaign_getting_rejected}}',['marketplace_id'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-advertising_type', '{{%campaign_getting_rejected}}');
        $this->dropIndex('idx-campaign_id', '{{%campaign_getting_rejected}}');
        $this->dropIndex('idx-campaign_name', '{{%campaign_getting_rejected}}');
        $this->dropIndex('idx-ad_group_id', '{{%campaign_getting_rejected}}');
        $this->dropIndex('idx-serving_status', '{{%campaign_getting_rejected}}');
        $this->dropIndex('idx-marketplace_id', '{{%campaign_getting_rejected}}');
        $this->dropTable('{{%campaign_getting_rejected}}');
    }
}
