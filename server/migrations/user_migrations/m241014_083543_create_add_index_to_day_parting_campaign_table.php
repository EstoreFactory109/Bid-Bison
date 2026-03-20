<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%add_index_to_day_parting_campaign}}`.
 */
class m241014_083543_create_add_index_to_day_parting_campaign_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createIndex('idx-day_parting_campaign-day_parting_id','{{%day_parting_campaign}}',['day_parting_id'],false);
        $this->createIndex('idx-day_parting_campaign-campaign_id','{{%day_parting_campaign}}',['campaign_id'],false);
        $this->createIndex('idx-day_parting_campaign-marketplace_id','{{%day_parting_campaign}}',['marketplace_id'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-day_parting_campaign-day_parting_id', '{{%day_parting_campaign}}');
        $this->dropIndex('idx-day_parting_campaign-campaign_id', '{{%day_parting_campaign}}');
        $this->dropIndex('idx-day_parting_campaign-marketplace_id', '{{%day_parting_campaign}}');
    }
}
