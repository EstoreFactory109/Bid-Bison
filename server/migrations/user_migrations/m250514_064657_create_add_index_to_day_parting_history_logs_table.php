<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%add_index_to_day_parting_history_logs}}`.
 */
class m250514_064657_create_add_index_to_day_parting_history_logs_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createIndex('idx-date','{{%day_parting_history_logs}}',['date'],false);
        $this->createIndex('idx-day_parting_id','{{%day_parting_history_logs}}',['day_parting_id'],false);
        $this->createIndex('idx-time','{{%day_parting_history_logs}}',['time'],false);
        $this->createIndex('idx-campaign_name','{{%day_parting_history_logs}}',['campaign_name'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-date', '{{%day_parting_history_logs}}');
        $this->dropIndex('idx-day_parting_id', '{{%day_parting_history_logs}}');
        $this->dropIndex('idx-time', '{{%day_parting_history_logs}}');
        $this->dropIndex('idx-campaign_name', '{{%day_parting_history_logs}}');
    }
}
