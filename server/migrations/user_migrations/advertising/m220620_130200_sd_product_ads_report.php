<?php

use yii\db\Schema;
use yii\db\Migration;

class m220620_130200_sd_product_ads_report extends Migration
{



    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%sd_product_ads_report}}',
            [
                'id'=> $this->primaryKey(11),
                'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
                'brand_id'=> $this->integer(11)->null()->defaultValue(null),
                'report_date'=> $this->date()->null()->defaultValue(null),
                'tactic_name'=> $this->string(100)->null()->defaultValue(null),
                'tactic_type'=> $this->string(100)->null()->defaultValue(null),
                'campaign_name'=> $this->string(255)->null()->defaultValue(null),
                'campaign_id'=> $this->string(255)->null()->defaultValue(null),
                'group_id'=> $this->string(255)->null()->defaultValue(null),
                'group_name'=> $this->string(255)->null()->defaultValue(null),
                'ad_id'=> $this->string(255)->null()->defaultValue(null),
                'currency'=> $this->string(50)->null()->defaultValue(null),
                'sku'=> $this->string(100)->null()->defaultValue(null),
                'asin'=> $this->string(100)->null()->defaultValue(null),
                'impressions'=> $this->integer(11)->null()->defaultValue(null),
                'clicks'=> $this->integer(11)->null()->defaultValue(null),
                'cost'=> $this->float()->null()->defaultValue("0"),
                'attributed_conversions1d'=> $this->float()->null()->defaultValue("0"),
                'attributed_conversions7d'=> $this->float()->null()->defaultValue("0"),
                'attributed_conversions14d'=> $this->float()->null()->defaultValue("0"),
                'attributed_conversions30d'=> $this->float()->null()->defaultValue("0"),
                'attributed_conversions_1d_same_sku'=> $this->float()->null()->defaultValue("0"),
                'attributed_conversions_7d_same_sku'=> $this->float()->null()->defaultValue("0"),
                'attributed_conversions_14d_same_sku'=> $this->float()->null()->defaultValue("0"),
                'attributed_conversions_30d_same_sku'=> $this->float()->null()->defaultValue("0"),
                'attributed_units_ordered1d'=> $this->float()->null()->defaultValue("0"),
                'attributed_units_ordered7d'=> $this->float()->null()->defaultValue("0"),
                'attributed_units_ordered14d'=> $this->float()->null()->defaultValue("0"),
                'attributed_units_ordered30d'=> $this->float()->null()->defaultValue("0"),
                'attributed_sales1d'=> $this->float()->null()->defaultValue("0"),
                'attributed_sales7d'=> $this->float()->null()->defaultValue("0"),
                'attributed_sales14d'=> $this->float()->null()->defaultValue("0"),
                'attributed_sales30d'=> $this->float()->null()->defaultValue("0"),
                'attributed_sales_1d_same_sku'=> $this->float()->null()->defaultValue("0"),
                'attributed_sales_7d_same_sku'=> $this->float()->null()->defaultValue("0"),
                'attributed_sales_14d_same_sku'=> $this->float()->null()->defaultValue("0"),
                'attributed_sales_30d_same_sku'=> $this->float()->null()->defaultValue("0"),
                'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
                'marketplace'=> $this->string(100)->null()->defaultValue(null),
                'region'=> $this->string(100)->null()->defaultValue(null),
                'profile_id'=> $this->string(255)->null()->defaultValue(null),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            ],$tableOptions
        );
        $this->createIndex('idx-sd_product_ads_report-brand_id','{{%sd_product_ads_report}}',['brand_id'],false);
        $this->createIndex('idx-sd_product_ads_report-report_date','{{%sd_product_ads_report}}',['report_date'],false);
        $this->createIndex('idx-sd_product_ads_report-campaign_name','{{%sd_product_ads_report}}',['campaign_name'],false);
        $this->createIndex('idx-sd_product_ads_report-campaign_id','{{%sd_product_ads_report}}',['campaign_id'],false);

    }

    public function safeDown()
    {
        $this->dropIndex('idx-sd_product_ads_report-brand_id', '{{%sd_product_ads_report}}');
        $this->dropIndex('idx-sd_product_ads_report-report_date', '{{%sd_product_ads_report}}');
        $this->dropIndex('idx-sd_product_ads_report-campaign_name', '{{%sd_product_ads_report}}');
        $this->dropIndex('idx-sd_product_ads_report-campaign_id', '{{%sd_product_ads_report}}');
        $this->dropTable('{{%sd_product_ads_report}}');
    }
}
