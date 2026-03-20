<?php

use yii\db\Migration;

class m250825_094713_seed_admin_scheduler extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->insert('admin_scheduler', array(
            'event_process_type' => 'FINANCES_API',
            'event_type' => 'Financial API',
            'event_name' => 'Financial API',
            'event_label' => 'Financial API',
            'previous_days' => '90',
            'previous_status' => 'PENDING',
            'update_daily_days' => '7',
            'update_daily_status' => 'PENDING',
            'daily_frequency' => '0',
            'frequency_status' => 'DONE',
            'daily_frequency_slots' => '',
            'sync_process' => 'add',
            'is_dependent' => '0',
            'marketplace' => null,
            'marketplace_id' => null,
            'status' => '1',
            'created_at' => time(),
            'updated_at' => time(),
        ));
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown() {}
}
