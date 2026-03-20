<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%payment_billing_notifications}}`.
 */
class m240808_101903_create_payment_billing_notifications_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%payment_billing_notifications}}', [
            'id' => $this->primaryKey(),
            'severity' => $this->string()->null()->defaultValue(null),
            'payment_due_date' => $this->string()->null()->defaultValue(null),
            'suspension_date' => $this->string()->null()->defaultValue(null),
            'impact' => $this->string()->null()->defaultValue(null),
            'description' => $this->text()->null()->defaultValue(null),
            'priority' => $this->integer()->null()->defaultValue(null),
            'title' => $this->integer()->null()->defaultValue(null),
            'notification_name' => $this->string()->null()->defaultValue(null),
            'marketplace_id' => $this->string(50)->null()->defaultValue(null),
            'advertiser_type' => $this->string()->null()->defaultValue(null),
            'advertiser_id' => $this->string()->null()->defaultValue(null),
            'billing_status_code' => $this->string()->null()->defaultValue(null),
            'status' => $this->integer()->null()->defaultValue(0),
            'created_at' => $this->bigInteger()->null()->defaultValue(null),
            'updated_at' => $this->bigInteger()->null()->defaultValue(null),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%payment_billing_notifications}}');
    }
}
