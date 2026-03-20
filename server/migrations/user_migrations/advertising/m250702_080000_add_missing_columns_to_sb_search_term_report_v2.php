<?php

use yii\db\Migration;

/**
 * Handles adding missing columns to table `{{%sb_search_term_report_v2}}`.
 * This migration adds columns that are referenced in the KeywordTargetingFilter model
 * but are missing from the v2 table structure.
 */
class m250702_080000_add_missing_columns_to_sb_search_term_report_v2 extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        // Add missing columns that are referenced in the KeywordTargetingFilter model
        $this->addColumn('{{%sb_search_term_report_v2}}', 'search_term', $this->string(255)->null()->defaultValue(null)->comment('Search term for targeting'));
        $this->addColumn('{{%sb_search_term_report_v2}}', 'ad_keyword_status', $this->string(255)->null()->defaultValue(null)->comment('Ad keyword status'));
        $this->addColumn('{{%sb_search_term_report_v2}}', 'purchases', $this->integer()->null()->defaultValue(0)->comment('Number of purchases'));
        $this->addColumn('{{%sb_search_term_report_v2}}', 'sales', $this->float()->null()->defaultValue(0)->comment('Sales amount'));
        
        // Add indexes for better performance
        $this->createIndex('idx-sb_search_term_report_v2-search_term', '{{%sb_search_term_report_v2}}', 'search_term');
        $this->createIndex('idx-sb_search_term_report_v2-ad_keyword_status', '{{%sb_search_term_report_v2}}', 'ad_keyword_status');
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        // Drop indexes
        $this->dropIndex('idx-sb_search_term_report_v2-search_term', '{{%sb_search_term_report_v2}}');
        $this->dropIndex('idx-sb_search_term_report_v2-ad_keyword_status', '{{%sb_search_term_report_v2}}');
        
        // Drop columns
        $this->dropColumn('{{%sb_search_term_report_v2}}', 'search_term');
        $this->dropColumn('{{%sb_search_term_report_v2}}', 'ad_keyword_status');
        $this->dropColumn('{{%sb_search_term_report_v2}}', 'purchases');
        $this->dropColumn('{{%sb_search_term_report_v2}}', 'sales');
    }
}
