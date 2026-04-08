<?php

use yii\db\Migration;

class m260408_100000_add_migration_status_to_users_table extends Migration
{
    public function safeUp()
    {
        $this->addColumn('{{%users}}', 'migration_status', $this->smallInteger()->notNull()->defaultValue(1)->after('email_verify'));
    }

    public function safeDown()
    {
        $this->dropColumn('{{%users}}', 'migration_status');
    }
}
