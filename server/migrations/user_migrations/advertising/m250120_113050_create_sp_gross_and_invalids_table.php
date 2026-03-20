<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%sp_gross_and_invalids}}`.
 */
class m250120_113050_create_sp_gross_and_invalids_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%sp_gross_and_invalids}}', [
            'id' => $this->primaryKey(),
            'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
            'brand_id'=> $this->integer(11)->null()->defaultValue(null),
            'report_date'=> $this->date()->null()->defaultValue(null),
            'invalid_click_throughs' => $this->float()->null()->defaultValue(0),
            'invalid_impressions' => $this->integer(11)->null()->defaultValue(0),
            'gross_impressions' => $this->integer(11)->null()->defaultValue(0),
            'campaign_status' => $this->string(50)->null()->defaultValue(null),
            'invalid_click_through_rate' => $this->float()->null()->defaultValue(0),
            'clicks' => $this->integer(11)->null()->defaultValue(0),
            'gross_click_throughs' => $this->float()->null()->defaultValue(0),
            'impressions' => $this->integer(11)->null()->defaultValue(0),
            'campaign_name' => $this->string(255)->null()->defaultValue(null),
            'invalid_impression_rate' => $this->float()->null()->defaultValue(0),
            'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
            'marketplace'=> $this->string(100)->null()->defaultValue(null),
            'region'=> $this->string(100)->null()->defaultValue(null),
            'profile_id'=> $this->string(255)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
        ]);
        $this->createIndex('idx-sp_gross_and_invalids-brand_id','{{%sp_gross_and_invalids}}',['brand_id'],false);
        $this->createIndex('idx-sp_gross_and_invalids-report_date','{{%sp_gross_and_invalids}}',['report_date'],false);
        $this->createIndex('idx-sp_gross_and_invalids-campaign_name','{{%sp_gross_and_invalids}}',['campaign_name'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-sp_gross_and_invalids-brand_id', '{{%sp_gross_and_invalids}}');
        $this->dropIndex('idx-sp_gross_and_invalids-report_date', '{{%sp_gross_and_invalids}}');
        $this->dropIndex('idx-sp_gross_and_invalids-campaign_name', '{{%sp_gross_and_invalids}}');
        $this->dropTable('{{%sp_gross_and_invalids}}');
    }
}
