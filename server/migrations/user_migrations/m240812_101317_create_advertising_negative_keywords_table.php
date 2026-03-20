<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%advertising_negative_keywords}}`.
 */
class m240812_101317_create_advertising_negative_keywords_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%advertising_negative_keywords}}', [
            'id' => $this->primaryKey(),
            'advertising_type' => $this->string(100)->null()->defaultValue(null),
            'campaign_id' => $this->string(100)->null()->defaultValue(null),
            'ad_group_id' => $this->string(100)->null()->defaultValue(null),
            'target_id' => $this->string(100)->null()->defaultValue(null),
            'keyword_id' => $this->string(100)->null()->defaultValue(null),
            'keyword_text' => $this->string(200)->null()->defaultValue(null),
            'keyword_index' => $this->string(50)->null()->defaultValue(null),
            'match_type' => $this->string(50)->null()->defaultValue(null)->comment('e.g. EXACT, PHRASE, BROAD, OTHER'),
            'bid' => $this->float()->null()->defaultValue(null),
            'native_language_locate' => $this->string(50)->null()->defaultValue(null),
            'native_language_keyword_text' => $this->string(200)->null()->defaultValue(null),
            'search_term_impression_rank' => $this->float()->null()->defaultValue(null),
            'search_term_impression_share' => $this->float()->null()->defaultValue(null),
            'state' => $this->string(50)->null()->defaultValue(null)->comment('e.g. ENABLED, PAUSED, ARCHIVED, ENABLING, USER_DELETED, OTHER'),
            'targeting_type' => $this->string(50)->null()->defaultValue(null)->comment('e.g. AUTO, MANUAL, OTHER'),
            'campaigns_table_id' => $this->integer()->null()->defaultValue(null),
            'ad_group_table_id' => $this->integer()->null()->defaultValue(null),
            'marketplace_id' => $this->string(50)->null()->defaultValue(null),
            'marketplace_name' => $this->string(50)->null()->defaultValue(null),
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
        $this->dropTable('{{%advertising_negative_keywords}}');
    }
}
