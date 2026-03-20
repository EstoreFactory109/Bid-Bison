<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%all_search_term_list}}`.
 */
class m241230_125833_create_all_search_term_list_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%all_search_term_list}}', [
            'id' => $this->primaryKey(),
            'report_date'=> $this->date()->null()->defaultValue(null),
            'search_term'=> $this->string(255)->null()->defaultValue(null),
            'keyword'=> $this->string(255)->null()->defaultValue(null),
            'keyword_id'=> $this->string(255)->null()->defaultValue(null),
            'ad_keyword_status'=> $this->string(100)->null()->defaultValue(null),
            'keyword_bid'=> $this->float()->null()->defaultValue("0"),
            'keyword_type'=> $this->string(100)->null()->defaultValue(null),
            'match_type'=> $this->string(100)->null()->defaultValue(null),
            'portfolio_id'=> $this->string(255)->null()->defaultValue(null),
            'portfolio_name'=> $this->string(255)->null()->defaultValue(null),
            'campaign_name'=> $this->string(255)->null()->defaultValue(null),
            'campaign_id'=> $this->string(255)->null()->defaultValue(null),
            'campaign_type'=> $this->string(50)->null()->defaultValue(null),
            'campaign_status'=> $this->string(50)->null()->defaultValue(null),
            'targeting_type'=> $this->string(50)->null()->defaultValue(null),
            'ad_group_name'=> $this->string(255)->null()->defaultValue(null),
            'ad_group_id'=> $this->string(255)->null()->defaultValue(null),
            'impressions'=> $this->integer(11)->null()->defaultValue(null),
            'clicks'=> $this->integer(11)->null()->defaultValue(null),
            'cost'=> $this->float()->null()->defaultValue("0"),
            'purchases1d'=> $this->float()->null()->defaultValue("0"),
            'purchases7d'=> $this->float()->null()->defaultValue("0"),
            'purchases14d'=> $this->float()->null()->defaultValue("0"),
            'purchases30d'=> $this->float()->null()->defaultValue("0"),
            'sales1d'=> $this->float()->null()->defaultValue("0"),
            'sales7d'=> $this->float()->null()->defaultValue("0"),
            'sales14d'=> $this->float()->null()->defaultValue("0"),
            'sales30d'=> $this->float()->null()->defaultValue("0"),
            'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
            'marketplace'=> $this->string(100)->null()->defaultValue(null),
            'region'=> $this->string(100)->null()->defaultValue(null),
            'profile_id'=> $this->string(255)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%all_search_term_list}}');
    }
}
