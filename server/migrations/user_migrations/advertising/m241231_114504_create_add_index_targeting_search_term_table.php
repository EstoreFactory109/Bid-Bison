<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%add_index_targeting_search_term}}`.
 */
class m241231_114504_create_add_index_targeting_search_term_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createIndex('idx-all_targeting_list-report_date','{{%all_targeting_list}}',['report_date'],false);
        $this->createIndex('idx-all_targeting_list-keyword','{{%all_targeting_list}}',['keyword'],false);
        $this->createIndex('idx-all_targeting_list-ad_keyword_status','{{%all_targeting_list}}',['ad_keyword_status'],false);
        $this->createIndex('idx-all_targeting_list-campaign_name','{{%all_targeting_list}}',['campaign_name'],false);
        $this->createIndex('idx-all_targeting_list-campaign_type','{{%all_targeting_list}}',['campaign_type'],false);
        $this->createIndex('idx-all_targeting_list-campaign_status','{{%all_targeting_list}}',['campaign_status'],false);
        $this->createIndex('idx-all_targeting_list-ad_group_name','{{%all_targeting_list}}',['ad_group_name'],false);
        $this->createIndex('idx-all_targeting_list-keyword_type','{{%all_targeting_list}}',['keyword_type'],false);
        $this->createIndex('idx-all_search_term_list-report_date','{{%all_search_term_list}}',['report_date'],false);
        $this->createIndex('idx-all_search_term_list-keyword','{{%all_search_term_list}}',['keyword'],false);
        $this->createIndex('idx-all_search_term_list-ad_keyword_status','{{%all_search_term_list}}',['ad_keyword_status'],false);
        $this->createIndex('idx-all_search_term_list-campaign_name','{{%all_search_term_list}}',['campaign_name'],false);
        $this->createIndex('idx-all_search_term_list-campaign_type','{{%all_search_term_list}}',['campaign_type'],false);
        $this->createIndex('idx-all_search_term_list-campaign_status','{{%all_search_term_list}}',['campaign_status'],false);
        $this->createIndex('idx-all_search_term_list-ad_group_name','{{%all_search_term_list}}',['ad_group_name'],false);
        $this->createIndex('idx-all_search_term_list-keyword_type','{{%all_search_term_list}}',['keyword_type'],false);
        $this->createIndex('idx-all_search_term_list-search_term','{{%all_search_term_list}}',['search_term'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-all_targeting_list-report_date', '{{%all_targeting_list}}');
        $this->dropIndex('idx-all_targeting_list-keyword', '{{%all_targeting_list}}');
        $this->dropIndex('idx-all_targeting_list-ad_keyword_status', '{{%all_targeting_list}}');
        $this->dropIndex('idx-all_targeting_list-campaign_name', '{{%all_targeting_list}}');
        $this->dropIndex('idx-all_targeting_list-campaign_type', '{{%all_targeting_list}}');
        $this->dropIndex('idx-all_targeting_list-campaign_status', '{{%all_targeting_list}}');
        $this->dropIndex('idx-all_targeting_list-ad_group_name', '{{%all_targeting_list}}');
        $this->dropIndex('idx-all_targeting_list-keyword_type', '{{%all_targeting_list}}');
        $this->dropIndex('idx-all_search_term_list-report_date', '{{%all_search_term_list}}');
        $this->dropIndex('idx-all_search_term_list-keyword', '{{%all_search_term_list}}');
        $this->dropIndex('idx-all_search_term_list-ad_keyword_status', '{{%all_search_term_list}}');
        $this->dropIndex('idx-all_search_term_list-campaign_name', '{{%all_search_term_list}}');
        $this->dropIndex('idx-all_search_term_list-campaign_type', '{{%all_search_term_list}}');
        $this->dropIndex('idx-all_search_term_list-campaign_status', '{{%all_search_term_list}}');
        $this->dropIndex('idx-all_search_term_list-ad_group_name', '{{%all_search_term_list}}');
        $this->dropIndex('idx-all_search_term_list-keyword_type', '{{%all_search_term_list}}');
        $this->dropIndex('idx-all_search_term_list-search_term', '{{%all_search_term_list}}');
    }
}
