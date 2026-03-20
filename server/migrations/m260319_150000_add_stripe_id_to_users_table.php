<?php

use yii\db\Migration;

class m260319_150000_add_stripe_id_to_users_table extends Migration
{
    public function safeUp()
    {
        $this->addColumn('{{%users}}', 'stripe_id', $this->string(255)->null()->defaultValue(null)->comment('Stripe customer ID')->after('stripe_status'));
    }

    public function safeDown()
    {
        $this->dropColumn('{{%users}}', 'stripe_id');
    }
}
