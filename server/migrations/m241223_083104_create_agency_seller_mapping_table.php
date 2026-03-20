<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%agency_seller_mapping}}`.
 */
class m241223_083104_create_agency_seller_mapping_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%agency_seller_mapping}}', [
            'id' => $this->primaryKey(),
            'agency_id' => $this->integer(11)->null()->defaultValue(null)->comment("agency user id"),
            'seller_id' => $this->integer(11)->null()->defaultValue(null),
            'status' => $this->integer(11)->defaultValue(1),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'deleted_at'=> $this->bigInteger(20)->null()->defaultValue(null),
        ]);
        $this->createIndex('idx-agency_seller_mapping-agency_id','{{%agency_seller_mapping}}',['agency_id'],false);
        $this->createIndex('idx-agency_seller_mapping-seller_id','{{%agency_seller_mapping}}',['seller_id'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-agency_seller_mapping-agency_id', '{{%agency_seller_mapping}}');
        $this->dropIndex('idx-agency_seller_mapping-seller_id', '{{%agency_seller_mapping}}');
        $this->dropTable('{{%agency_seller_mapping}}');
    }
}
