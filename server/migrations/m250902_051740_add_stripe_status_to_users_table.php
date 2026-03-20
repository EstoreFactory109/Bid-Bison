<?php

use yii\db\Migration;

/**
 * Class m250902_051740_add_stripe_status_to_users_table
 */
class m250902_051740_add_stripe_status_to_users_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->addColumn('{{%users}}', 'stripe_status', $this->string(50)->null()->defaultValue(null)->comment('Stripe subscription status'));
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropColumn('{{%users}}', 'stripe_status');
    }

    /*
    // Use up()/down() to run migration code without a transaction.
    public function up()
    {

    }

    public function down()
    {
        echo "m250902_051740_add_stripe_status_to_users_table cannot be reverted.\n";

        return false;
    }
    */
}
