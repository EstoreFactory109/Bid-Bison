<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%finance_data}}`.
 */
class m250825_072707_create_finance_data_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%finance_data}}', [
            'id' => $this->bigPrimaryKey(),
            'brand_id' => $this->integer()->notNull()->defaultValue(0),
            'vendor_id' => $this->integer()->null(),
            'category_id' => $this->integer()->null(),
            'system_event_process_id' => $this->integer()->null(),
            'sales_channel' => $this->string(100)->null(),
            'fulfillment_channel' => $this->string(10)->null(),
            'posted_datetime' => $this->string(100)->null(),
            'posted_date' => $this->date()->null()->comment('Original amazon posted date; datetime to date conversion.'),
            'cnt_posted_datetime' => $this->string(100)->null()->comment('According to marketplace wise timezone conversion DateTime'),
            'cnt_posted_date' => $this->date()->defaultValue('1970-01-01')->comment('According to marketplace wise conversion of Date only'),
            'amazon_order_id' => $this->string(100)->null(),
            'seller_order_id' => $this->string(100)->null(),
            'order_item_id' => $this->string(100)->null(),
            'seller_sku' => $this->string(100)->null(),
            'event_type' => $this->string(100)->null(),
            'event_name' => $this->string(100)->null(),
            'line_item_name' => $this->string(200)->null(),
            'event_list' => $this->text()->null(),
            'currency_code' => $this->char(4)->null(),
            'quantity' => $this->integer()->defaultValue(0),
            'other_transaction_fees' => $this->float()->defaultValue(0),
            'other' => $this->float()->defaultValue(0),
            'total' => $this->float()->defaultValue(0),
            'item_cogs' => $this->float()->defaultValue(0),
            'financial_event_group_id' => $this->string(255)->null()->comment('for Transfer event type'),
            'trace_id' => $this->string(255)->null()->comment('for Transfer event type'),
            'ad_invoice_id' => $this->string(100)->null()->comment('for ProductAdsPayment event type'),
            'ad_charge_method' => $this->string(100)->null()->comment('for ProductAdsPayment event type'),
            'description' => $this->text()->null(),
            'marketplace_id' => $this->string(100)->null(),
            'seller_id' => $this->string(50)->null()->comment('Seller ID'),
            'credential_id' => $this->integer()->null()->comment('User credentials table PK id'),
            'marketplace' => $this->string(100)->null(),
            'region' => $this->string(100)->null(),
            'created_at' => $this->bigInteger()->null(),
            'updated_at' => $this->bigInteger()->null(),
            'status' => $this->integer()->defaultValue(0),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%finance_data}}');
    }
}
