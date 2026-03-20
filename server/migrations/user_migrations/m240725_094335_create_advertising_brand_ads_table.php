<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%advertising_ads}}`.
 */
class m240725_094335_create_advertising_brand_ads_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%advertising_brand_ads}}', [
            'id' => $this->primaryKey(),
            'advertising_type' => $this->string(50)->null()->defaultValue(null),
            'campaign_id' => $this->string(100)->null()->defaultValue(null),
            'ad_group_id' => $this->string(100)->null()->defaultValue(null),
            'ad_id' => $this->string(100)->null()->defaultValue(null),
            'landing_page_asins' => $this->text()->null()->defaultValue(null),
            'landing_page_type' => $this->string(20)->null()->defaultValue(null),
            'landing_page_url' => $this->string(20)->null()->defaultValue(null),
            'ad_name' => $this->string(255)->null()->defaultValue(null),
            'state' => $this->string(20)->null()->defaultValue(null),
            'asins' => $this->text()->null()->defaultValue(null),
            'brand_logo_crop' => $this->text()->null()->defaultValue(null),
            'brand_name' => $this->string(100)->null()->defaultValue(null),
            'consent_to_translate' => $this->string(10)->null()->defaultValue(null),
            'video_asset_ids' => $this->text()->null()->defaultValue(null),
            'brand_logo_asset_id' => $this->string(255)->null()->defaultValue(null),
            "head_line" => $this->string(255)->null()->defaultValue(null),
            'ad_group_table_id' => $this->bigInteger()->null()->defaultValue(0),
            'campaigns_table_id' => $this->bigInteger()->null()->defaultValue(0),
            'marketplace_name' => $this->string(50)->null()->defaultValue(null),
            'marketplace_id' => $this->string(50)->null()->defaultValue(null),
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
        $this->dropTable('{{%advertising_brand_ads}}');
    }
}
