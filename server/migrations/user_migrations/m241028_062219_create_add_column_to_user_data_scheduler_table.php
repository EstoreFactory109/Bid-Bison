<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%add_column_to_user_data_scheduler}}`.
 */
class m241028_062219_create_add_column_to_user_data_scheduler_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->addColumn('{{%user_data_scheduler}}', 'groupby_days', $this->integer(11)->null()->defaultValue(0)->after('update_daily_status'));
        $this->addColumn('{{%user_data_scheduler}}', 'current_day_hr_frequency', $this->integer(11)->null()->defaultValue(0)->after('groupby_days'));
        $this->addColumn('{{%user_data_scheduler}}', 'current_day_delay_hr_frequency', $this->integer(11)->null()->defaultValue(0)->after('current_day_hr_frequency'));
        $this->addColumn('{{%user_data_scheduler}}', 'last_execution_time', $this->string(255)->null()->defaultValue(null)->after('current_day_delay_hr_frequency'));
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropColumn('{{%user_data_scheduler}}', 'groupby_days');
        $this->dropColumn('{{%user_data_scheduler}}', 'current_day_hr_frequency');
        $this->dropColumn('{{%user_data_scheduler}}', 'current_day_delay_hr_frequency');
        $this->dropColumn('{{%user_data_scheduler}}', 'last_execution_time');
    }
}
