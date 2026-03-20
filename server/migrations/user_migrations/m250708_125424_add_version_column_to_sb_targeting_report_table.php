<?php

use yii\db\Migration;

/**
 * Handles adding columns to table `{{%sb_targeting_report}}`.
 */
class m250708_125424_add_version_column_to_sb_targeting_report_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
          $this->addColumn('{{%sb_targeting_report}}', 'version', $this->string(50)->null()->defaultValue(null)->after('system_event_process_id'));
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropColumn('{{%sb_targeting_report}}', 'version');
    }
}
