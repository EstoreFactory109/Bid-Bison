<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%product_offer_data}}`.
 */
class m240903_125914_create_product_offer_data_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';
        $this->createTable('{{%product_offer_data}}', [
            'id' => $this->primaryKey(),
            'sku'=> $this->string(100)->null()->defaultValue(null),
            'asin'=> $this->string(100)->null()->defaultValue(null),
            'seller_id' => $this->string(100)->null()->defaultValue(null),
            'buy_box_price' => $this->float()->null()->defaultValue(0),
            'buy_box_status' => $this->string(50)->null()->defaultValue(null),
            'reflected_date' => $this->date()->null()->defaultValue(null),
            'update_date' => $this->date()->null()->defaultValue(null),
            'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
            'marketplace'=> $this->string(100)->null()->defaultValue(null),
            'region'=> $this->string(100)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'status'=> $this->integer(11)->null()->defaultValue(0),
        ], $tableOptions);
        $this->createIndex('idx-sku','{{%product_offer_data}}',['sku'],false);
        $this->createIndex('idx-asin','{{%product_offer_data}}',['asin'],false);
        $this->createIndex('idx-buy_box_status','{{%product_offer_data}}',['buy_box_status'],false);
        $this->createIndex('idx-reflected_date','{{%product_offer_data}}',['reflected_date'],false);
        $this->createIndex('idx-marketplace_id','{{%product_offer_data}}',['marketplace_id'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-sku', '{{%product_offer_data}}');
        $this->dropIndex('idx-asin', '{{%product_offer_data}}');
        $this->dropIndex('idx-buy_box_status', '{{%product_offer_data}}');
        $this->dropIndex('idx-reflected_date', '{{%product_offer_data}}');
        $this->dropIndex('idx-marketplace_id', '{{%product_offer_data}}');
        $this->dropTable('{{%product_offer_data}}');
    }
}
