<?php

use yii\db\Schema;
use yii\db\Migration;

class m220621_051552_product_report_data extends Migration
{



    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%product_report_data}}',
            [
                'id'=> $this->primaryKey(11),
                'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
                'brand_id'=> $this->integer(11)->null()->defaultValue(null),
                'brand_name'=> $this->string(100)->null()->defaultValue(null),
                'vendor_id'=> $this->integer(11)->null()->defaultValue(null),
                'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
                'marketplace'=> $this->string(100)->null()->defaultValue(null),
                'item_name'=> $this->text()->null()->defaultValue(null),
                'item_description'=> $this->text()->null()->defaultValue(null),
                'status'=> $this->string(50)->null()->defaultValue(null),
                'listing_id'=> $this->string(100)->null()->defaultValue(null),
                'seller_sku'=> $this->string(100)->null()->defaultValue(null),
                'product_weight'=> $this->float()->null()->defaultValue("0"),
                'universal_sku'=> $this->string(100)->null()->defaultValue(null),
                'price'=> $this->float()->null()->defaultValue("0"),
                'new_price'=> $this->float()->null()->defaultValue("0"),
                'stock_quantity' => $this->integer()->null()->defaultValue(0),
                'stock_availability' => $this->tinyInteger(1)->null()->defaultValue(0),
                'ineligible_status' => $this->string(255)->null()->defaultValue(null),
                'is_non_advertised' => $this->tinyInteger(1)->null()->defaultValue(0),
                'gst_slab'=> $this->float()->null()->defaultValue("0"),
                'cogs'=> $this->float()->null()->defaultValue("0"),
                'quantity'=> $this->integer(11)->null()->defaultValue(0),
                'sales_rank'=> $this->integer(11)->null()->defaultValue(null),
                'open_date'=> $this->string(100)->null()->defaultValue(null),
                'image_url'=> $this->string(255)->null()->defaultValue(null),
                'item_is_marketplace'=> $this->string(10)->null()->defaultValue(null),
                'product_id_type'=> $this->integer(11)->null()->defaultValue(null),
                'zshop_shipping_fee'=> $this->string(255)->null()->defaultValue(null),
                'item_note'=> $this->string(255)->null()->defaultValue(null),
                'item_condition'=> $this->string(255)->null()->defaultValue(null),
                'zshop_category1'=> $this->string(255)->null()->defaultValue(null),
                'zshop_browse_path'=> $this->string(255)->null()->defaultValue(null),
                'zshop_storefront_feature'=> $this->string(255)->null()->defaultValue(null),
                'asin1'=> $this->string(100)->null()->defaultValue(null),
                'asin2'=> $this->string(100)->null()->defaultValue(null),
                'asin3'=> $this->string(100)->null()->defaultValue(null),
                'will_ship_internationally'=> $this->string(255)->null()->defaultValue(null),
                'expedited_shipping'=> $this->string(255)->null()->defaultValue(null),
                'zshop_boldface'=> $this->string(255)->null()->defaultValue(null),
                'product_id'=> $this->string(100)->null()->defaultValue(null),
                'bid_for_featured_placement'=> $this->string(255)->null()->defaultValue(null),
                'add_delete'=> $this->string(255)->null()->defaultValue(null),
                'pending_quantity'=> $this->string(255)->null()->defaultValue(null),
                'fulfillment_channel'=> $this->string(100)->null()->defaultValue(null),
                'merchant_shipping_group'=> $this->string(100)->null()->defaultValue(null),
                'product_width'=> $this->float()->null()->defaultValue("0"),
                'product_length'=> $this->float()->null()->defaultValue("0"),
                'product_height'=> $this->float()->null()->defaultValue("0"),
                'product_unit_weight'=> $this->float()->null()->defaultValue("0"),
                'package_weight'=> $this->float()->null()->defaultValue(null),
                'storage_fee'=> $this->float()->null()->defaultValue("0"),
                'fba_fee'=> $this->float()->null()->defaultValue("0"),
                'commission_fee'=> $this->float()->null()->defaultValue("0"),
                'fba_fees'=> $this->float()->null()->defaultValue(0),
                'referral_fee'=> $this->float()->null()->defaultValue(0),
                'total_fees'=> $this->float()->null()->defaultValue(0),
                'source'=> $this->string(100)->null()->defaultValue(null),
                'region'=> $this->string(100)->null()->defaultValue(null),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            ],$tableOptions
        );
        $this->createIndex('idx-product_report_data-system_event_process_id','{{%product_report_data}}',['system_event_process_id'],false);
        $this->createIndex('idx-product_report_data-brand_id','{{%product_report_data}}',['brand_id'],false);
        $this->createIndex('idx-product_report_data-vendor_id','{{%product_report_data}}',['vendor_id'],false);
        $this->createIndex('idx-product_report_data-seller_sku','{{%product_report_data}}',['seller_sku'],false);
        $this->createIndex('idx-product_report_data-asin1','{{%product_report_data}}',['asin1'],false);
        $this->createIndex('idx-product_report_data-marketplace_id','{{%product_report_data}}',['marketplace_id'],false);

    }

    public function safeDown()
    {
        $this->dropIndex('idx-product_report_data-system_event_process_id', '{{%product_report_data}}');
        $this->dropIndex('idx-product_report_data-brand_id', '{{%product_report_data}}');
        $this->dropIndex('idx-product_report_data-vendor_id', '{{%product_report_data}}');
        $this->dropIndex('idx-product_report_data-seller_sku', '{{%product_report_data}}');
        $this->dropIndex('idx-product_report_data-asin1', '{{%product_report_data}}');
        $this->dropIndex('idx-product_report_data-marketplace_id', '{{%product_report_data}}');
        $this->dropTable('{{%product_report_data}}');
    }
}
