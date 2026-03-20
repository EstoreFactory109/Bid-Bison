<?php

use yii\db\Schema;
use yii\db\Migration;

class m220620_124957_sbv_campaigns_report extends Migration
{



    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';

        $this->createTable(
            '{{%sbv_campaigns_report}}',
            [
                'id'=> $this->primaryKey(11),
                'system_event_process_id'=> $this->integer(11)->null()->defaultValue(null),
                'brand_id'=> $this->integer(11)->null()->defaultValue(null),
                'report_date'=> $this->date()->null()->defaultValue(null),
                'campaign_name'=> $this->string(255)->null()->defaultValue(null),
                'campaign_id'=> $this->string(255)->null()->defaultValue(null),
                'campaign_status'=> $this->string(50)->null()->defaultValue(null),
                'campaign_budget'=> $this->float()->null()->defaultValue("0"),
                'campaign_budget_type'=> $this->string(100)->null()->defaultValue(null),
                'impressions'=> $this->integer(11)->null()->defaultValue(null),
                'clicks'=> $this->integer(11)->null()->defaultValue(null),
                'cost'=> $this->float()->null()->defaultValue("0"),
                'attributed_sales_14d'=> $this->float()->null()->defaultValue("0"),
                'attributed_sales_14d_same_sku'=> $this->float()->null()->defaultValue("0"),
                'attributed_conversions_14d'=> $this->integer(11)->null()->defaultValue(0),
                'attributed_conversions_14d_same_sku'=> $this->integer(11)->null()->defaultValue(0),
                'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
                'marketplace'=> $this->string(100)->null()->defaultValue(null),
                'region'=> $this->string(100)->null()->defaultValue(null),
                'profile_id'=> $this->string(255)->null()->defaultValue(null),
                'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
                'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            ],$tableOptions
        );
        $this->createIndex('idx-sbv_campaigns_report-brand_id','{{%sbv_campaigns_report}}',['brand_id'],false);
        $this->createIndex('idx-sbv_campaigns_report-report_date','{{%sbv_campaigns_report}}',['report_date'],false);
        $this->createIndex('idx-sbv_campaigns_report-campaign_name','{{%sbv_campaigns_report}}',['campaign_name'],false);
        $this->createIndex('idx-sbv_campaigns_report-campaign_id','{{%sbv_campaigns_report}}',['campaign_id'],false);
       
    }

    public function safeDown()
    {
        $this->dropIndex('idx-sbv_campaigns_report-brand_id', '{{%sbv_campaigns_report}}');
        $this->dropIndex('idx-sbv_campaigns_report-report_date', '{{%sbv_campaigns_report}}');
        $this->dropIndex('idx-sbv_campaigns_report-campaign_name', '{{%sbv_campaigns_report}}');
        $this->dropIndex('idx-sbv_campaigns_report-campaign_id', '{{%sbv_campaigns_report}}');
        $this->dropTable('{{%sbv_campaigns_report}}');
    }
}
