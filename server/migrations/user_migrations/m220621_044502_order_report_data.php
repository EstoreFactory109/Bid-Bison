<?php

use yii\db\Schema;
use yii\db\Migration;

class m220621_044502_order_report_data extends Migration
{



    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%order_report_data}}',
            [
                'id'=> $this->primaryKey(11),
                'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
                'brand_id'=> $this->integer(11)->null()->defaultValue(null),
                'amazon_order_id'=> $this->string(100)->null()->defaultValue(null),
                'merchant_order_id'=> $this->string(100)->null()->defaultValue(null),
                'purchase_date'=> $this->string(50)->null()->defaultValue(null),
                'purchase_date_n'=> $this->date()->defaultValue(null),
                'last_updated_date'=> $this->string(50)->null()->defaultValue(null),
                'order_status'=> $this->string(50)->null()->defaultValue(null),
                'item_status'=> $this->string(50)->null()->defaultValue(null),
                'fulfillment_channel'=> $this->string(50)->null()->defaultValue(null),
                'sales_channel'=> $this->string(50)->null()->defaultValue(null),
                'order_channel'=> $this->string(50)->null()->defaultValue(null),
                'url'=> $this->string(255)->null()->defaultValue(null),
                'ship_service_level'=> $this->string(50)->null()->defaultValue(null),
                'product_name'=> $this->string(255)->null()->defaultValue(null),
                'sku'=> $this->string(100)->null()->defaultValue(null),
                'asin'=> $this->string(50)->null()->defaultValue(null),
                'quantity'=> $this->integer(11)->null()->defaultValue(0),
                'currency'=> $this->string(15)->null()->defaultValue(null),
                'item_cog'=> $this->float()->null()->defaultValue("0"),
                'item_vat'=> $this->float()->null()->defaultValue("0"),
                'item_price'=> $this->float()->null()->defaultValue("0"),
                'item_tax'=> $this->float()->null()->defaultValue("0"),
                'vat_type' => $this->string(100)->null()->defaultValue(null),
                'shipping_price'=> $this->float()->null()->defaultValue("0"),
                'shipping_tax'=> $this->float()->null()->defaultValue("0"),
                'gift_wrap_price'=> $this->float()->null()->defaultValue("0"),
                'gift_wrap_tax'=> $this->float()->null()->defaultValue("0"),
                'item_promotion_discount'=> $this->float()->null()->defaultValue("0"),
                'ship_promotion_discount'=> $this->float()->null()->defaultValue("0"),
                'ship_city'=> $this->string(50)->null()->defaultValue(null),
                'ship_state'=> $this->string(50)->null()->defaultValue(null),
                'ship_postal_code'=> $this->string(20)->null()->defaultValue(null),
                'ship_country'=> $this->string(20)->null()->defaultValue(null),
                'promotion_ids'=> $this->string(255)->null()->defaultValue(null),
                'is_business_order'=> $this->string(20)->null()->defaultValue(null),
                'purchase_order_number'=> $this->string(100)->null()->defaultValue(null),
                'price_designation'=> $this->string(100)->null()->defaultValue(null),
                'region'=> $this->string(100)->null()->defaultValue(null),
                'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
                'marketplace'=> $this->string(100)->null()->defaultValue(null),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'status'=> $this->integer(11)->null()->defaultValue(0),
            ],$tableOptions
        );
        $this->createIndex('idx-order_report_data-system_event_process_id','{{%order_report_data}}',['system_event_process_id'],false);
        $this->createIndex('idx-order_report_data-brand_id','{{%order_report_data}}',['brand_id'],false);
        $this->createIndex('idx-order_report_data-amazon_order_id','{{%order_report_data}}',['amazon_order_id'],false);
        $this->createIndex('idx-order_report_data-purchase_date','{{%order_report_data}}',['purchase_date'],false);
        $this->createIndex('idx-order_report_data-sku','{{%order_report_data}}',['sku'],false);
        $this->createIndex('idx-order_report_data-order_status','{{%order_report_data}}',['order_status'],false);

    }

    public function safeDown()
    {
        $this->dropIndex('idx-order_report_data-system_event_process_id', '{{%order_report_data}}');
        $this->dropIndex('idx-order_report_data-brand_id', '{{%order_report_data}}');
        $this->dropIndex('idx-order_report_data-amazon_order_id', '{{%order_report_data}}');
        $this->dropIndex('idx-order_report_data-purchase_date', '{{%order_report_data}}');
        $this->dropIndex('idx-order_report_data-sku', '{{%order_report_data}}');
        $this->dropIndex('idx-order_report_data-order_status', '{{%order_report_data}}');
        $this->dropTable('{{%order_report_data}}');
    }
}
