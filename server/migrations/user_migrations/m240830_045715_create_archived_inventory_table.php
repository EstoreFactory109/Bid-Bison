<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%archived_inventory}}`.
 */
class m240830_045715_create_archived_inventory_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';
        $this->createTable('{{%archived_inventory}}', [
            'id' => $this->primaryKey(),
            'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
            'brand_id'=> $this->integer(11)->null()->defaultValue(null),
            'ai_date'=> $this->date()->null()->defaultValue(null),
            'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
            'marketplace'=> $this->string(100)->null()->defaultValue(null),
            'sku'=> $this->string(100)->null()->defaultValue(null),
            'fnsku'=> $this->string(100)->null()->defaultValue(null),
            'asin'=> $this->string(50)->null()->defaultValue(null),
            'product_name'=> $this->text()->null()->defaultValue(null),
            'condition_type'=> $this->string(50)->null()->defaultValue(null),
            'your_price'=> $this->float()->null()->defaultValue("0"),
            'mfn_listing_exists'=> $this->string(10)->null()->defaultValue(null),
            'afn_listing_exists'=> $this->string(10)->null()->defaultValue(null),
            'mfn_fulfillable_quantity'=> $this->integer(11)->null()->defaultValue(0),
            'afn_warehouse_quantity'=> $this->integer(11)->null()->defaultValue(0),
            'afn_fulfillable_quantity'=> $this->integer(11)->null()->defaultValue(0),
            'afn_unsellable_quantity'=> $this->integer(11)->null()->defaultValue(0),
            'afn_reserved_quantity'=> $this->integer(11)->null()->defaultValue(0),
            'afn_total_quantity'=> $this->integer(11)->null()->defaultValue(0),
            'per_unit_volume'=> $this->float()->null()->defaultValue("0"),
            'afn_inbound_working_quantity'=> $this->integer(11)->null()->defaultValue(0),
            'afn_inbound_shipped_quantity'=> $this->integer(11)->null()->defaultValue(0),
            'afn_inbound_receiving_quantity'=> $this->integer(11)->null()->defaultValue(0),
            'afn_researching_quantity'=> $this->integer(11)->null()->defaultValue(0),
            'afn_reserved_future_supply'=> $this->integer(11)->null()->defaultValue(0),
            'afn_future_supply_buyable'=> $this->integer(11)->null()->defaultValue(0),
            'region'=> $this->string(100)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'status'=> $this->integer(11)->null()->defaultValue(0),
        ], $tableOptions);
        $this->createIndex('idx-archived_inventory-system_event_process_id','{{%archived_inventory}}',['system_event_process_id'],false);
        $this->createIndex('idx-archived_inventory-brand_id','{{%archived_inventory}}',['brand_id'],false);
        $this->createIndex('idx-archived_inventory-ai_date','{{%archived_inventory}}',['ai_date'],false);
        $this->createIndex('idx-archived_inventory-sku','{{%archived_inventory}}',['sku'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-archived_inventory-system_event_process_id', '{{%archived_inventory}}');
        $this->dropIndex('idx-archived_inventory-brand_id', '{{%archived_inventory}}');
        $this->dropIndex('idx-archived_inventory-ai_date', '{{%archived_inventory}}');
        $this->dropIndex('idx-archived_inventory-sku', '{{%archived_inventory}}');
        $this->dropTable('{{%archived_inventory}}');
    }
}
