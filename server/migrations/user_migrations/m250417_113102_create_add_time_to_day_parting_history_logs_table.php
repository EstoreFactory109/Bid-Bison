<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%add_time_to_day_parting_history_logs}}`.
 */
class m250417_113102_create_add_time_to_day_parting_history_logs_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->addColumn('{{%day_parting_history_logs}}','time',$this->string(10)->defaultValue(null)->after('day_parting_id'));
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropColumn('{{%day_parting_history_logs}}', 'time');
    }
}
