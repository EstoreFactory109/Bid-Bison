<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%stranded_inventory_data}}`.
 */
class m240824_130651_create_stranded_inventory_data_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%stranded_inventory_data}}', [
            'id' => $this->primaryKey(),
            'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
            'brand_id'=> $this->integer(11)->null()->defaultValue(null),
            'log_date'=> $this->date()->defaultValue(null),
            'sku' => $this->string(255)->null()->defaultValue(null),
            'fnsku' => $this->string(255)->null()->defaultValue(null),
            'asin' => $this->string(100)->null()->defaultValue(null),
            'product_name' => $this->string(255)->null()->defaultValue(null),
            'primary_action' => $this->string(255)->null()->defaultValue(null),
            'date_stranded' => $this->date()->defaultValue(null),
            'date_to_take_auto_removal' => $this->date()->defaultValue(null),
            'status_primary' => $this->string(255)->null()->defaultValue(null),
            'status_secondary' => $this->string(255)->null()->defaultValue(null),
            'error_message' => $this->string(255)->null()->defaultValue(null),
            'stranded_reason' => $this->string(255)->null()->defaultValue(null),
            'condition_type' => $this->string(100)->null()->defaultValue(null),
            'fulfilled_by' => $this->string(255)->null()->defaultValue(null),
            'fulfillable_qty' => $this->integer(11)->null()->defaultValue(0),
            'your_price' =>$this->float()->null()->defaultValue(0.0),
            'unfulfillable_qty' => $this->integer(11)->null()->defaultValue(0),
            'reserved_quantity' => $this->integer(11)->null()->defaultValue(0),
            'inbound_shipped_qty' => $this->integer(11)->null()->defaultValue(0),
            'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
            'marketplace'=> $this->string(100)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'status'=> $this->integer(11)->null()->defaultValue(0),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%stranded_inventory_data}}');
    }
}
