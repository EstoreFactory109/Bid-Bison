<?php

use yii\db\Migration;

/**
 * Creates stripe_subscriptions table in user-specific database
 */
class m250829_000000_create_stripe_subscriptions_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%stripe_subscriptions}}', [
            'id' => $this->primaryKey(),
            'stripe_subscription_id' => $this->string(100)->notNull()->comment('Stripe subscription ID'),
            'stripe_customer_id' => $this->string(100)->notNull()->comment('Stripe customer ID'),
            'stripe_price_id' => $this->string(100)->notNull()->comment('Stripe price ID'),
            'stripe_product_id' => $this->string(100)->notNull()->comment('Stripe product ID'),
            'plan_name' => $this->string(255)->notNull()->comment('Plan name'),
            'plan_id' => $this->string(100)->notNull()->comment('Plan identifier'),
            'billing_interval' => $this->string(20)->notNull()->defaultValue('month')->comment('Billing interval (month/year)'),
            'amount' => $this->decimal(10, 2)->notNull()->comment('Subscription amount'),
            'currency' => $this->string(3)->notNull()->defaultValue('USD')->comment('Currency code'),
            'status' => $this->string(50)->notNull()->comment('Subscription status'),
            'current_period_start' => $this->integer()->comment('Current period start timestamp'),
            'current_period_end' => $this->integer()->comment('Current period end timestamp'),
            'trial_start' => $this->integer()->null()->comment('Trial start timestamp'),
            'trial_end' => $this->integer()->null()->comment('Trial end timestamp'),
            'canceled_at' => $this->integer()->null()->comment('Cancellation timestamp'),
            'ended_at' => $this->integer()->null()->comment('End timestamp'),
            'cancel_at_period_end' => $this->boolean()->defaultValue(false)->comment('Cancel at period end flag'),
            'metadata' => $this->text()->null()->comment('Additional metadata as JSON'),
            'created_at' => $this->integer()->notNull()->comment('Record creation timestamp'),
            'updated_at' => $this->integer()->notNull()->comment('Record update timestamp'),
        ]);

        // Create indexes for better performance
        $this->createIndex('idx_stripe_subscriptions_stripe_id', '{{%stripe_subscriptions}}', 'stripe_subscription_id', true);
        $this->createIndex('idx_stripe_subscriptions_customer_id', '{{%stripe_subscriptions}}', 'stripe_customer_id');
        $this->createIndex('idx_stripe_subscriptions_status', '{{%stripe_subscriptions}}', 'status');
        $this->createIndex('idx_stripe_subscriptions_plan_id', '{{%stripe_subscriptions}}', 'plan_id');
        $this->createIndex('idx_stripe_subscriptions_created_at', '{{%stripe_subscriptions}}', 'created_at');

        echo "Created stripe_subscriptions table successfully.\n";
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%stripe_subscriptions}}');
        echo "Dropped stripe_subscriptions table successfully.\n";
    }
}
