<?php

use yii\db\Schema;
use yii\db\Migration;

class m220620_125203_sd_asins_report extends Migration
{



    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%sd_asins_report}}',
            [
                'id'=> $this->primaryKey(11),
                'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
                'brand_id'=> $this->integer(11)->null()->defaultValue(null),
                'report_date'=> $this->date()->null()->defaultValue(null),
                'ad_group_id' => $this->string(255)->null()->defaultValue(null),
                'ad_group_name' => $this->string(255)->null()->defaultValue(null),
                'asin_brand_halo' => $this->string(255)->null()->defaultValue(null),
                'campaign_budget_currency_code' => $this->string(255)->null()->defaultValue(null),
                'campaign_id' => $this->string(255)->null()->defaultValue(null),
                'campaign_name' => $this->string(255)->null()->defaultValue(null),
                'conversions_brand_halo' => $this->string(255)->null()->defaultValue(null),
                'conversions_brand_halo_clicks' => $this->integer()->null()->defaultValue(0),
                'promoted_asin' => $this->string(255)->null()->defaultValue(null),
                'promoted_sku' => $this->string(255)->null()->defaultValue(null),
                'sales_brand_halo' => $this->string(255)->null()->defaultValue(null),
                'sales_brand_halo_clicks' => $this->integer()->null()->defaultValue(0),
                'units_sold_brand_halo' => $this->string(255)->null()->defaultValue(null),
                'units_sold_brand_halo_clicks' => $this->integer()->null()->defaultValue(0),
                'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
                'marketplace'=> $this->string(100)->null()->defaultValue(null),
                'region'=> $this->string(100)->null()->defaultValue(null),
                'profile_id'=> $this->string(255)->null()->defaultValue(null),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            ],$tableOptions
        );
        $this->createIndex('idx-sd_asins_report-brand_id','{{%sd_asins_report}}',['brand_id'],false);
        $this->createIndex('idx-sd_asins_report-report_date','{{%sd_asins_report}}',['report_date'],false);
        $this->createIndex('idx-sd_asins_report-campaign_name','{{%sd_asins_report}}',['campaign_name'],false);
        $this->createIndex('idx-sd_asins_report-campaign_id','{{%sd_asins_report}}',['campaign_id'],false);

    }

    public function safeDown()
    {
        $this->dropIndex('idx-sd_asins_report-brand_id', '{{%sd_asins_report}}');
        $this->dropIndex('idx-sd_asins_report-report_date', '{{%sd_asins_report}}');
        $this->dropIndex('idx-sd_asins_report-campaign_name', '{{%sd_asins_report}}');
        $this->dropIndex('idx-sd_asins_report-campaign_id', '{{%sd_asins_report}}');
        $this->dropTable('{{%sd_asins_report}}');
    }
}
