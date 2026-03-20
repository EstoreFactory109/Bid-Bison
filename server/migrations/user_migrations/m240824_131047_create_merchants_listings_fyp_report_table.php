<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%merchants_listings_fyp_report}}`.
 */
class m240824_131047_create_merchants_listings_fyp_report_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%merchants_listings_fyp_report}}', [
            'id' => $this->primaryKey(),
            'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
            'brand_id'=> $this->integer(11)->null()->defaultValue(null),
            'log_date'=> $this->date()->defaultValue(null),
            'status_text' => $this->string(255)->null()->defaultValue(null),
            'reason' => $this->text()->null()->defaultValue(null),
            'sku' => $this->string(255)->null()->defaultValue(null),
            'asin' => $this->string(100)->null()->defaultValue(null),
            'product_name' => $this->string(255)->null()->defaultValue(null),
            'condition' => $this->string(255)->null()->defaultValue(null),
            'status_change_date' => $this->string(255)->null()->defaultValue(null),
            'issue_description' => $this->text()->null()->defaultValue(null),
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
        $this->dropTable('{{%merchants_listings_fyp_report}}');
    }
}
