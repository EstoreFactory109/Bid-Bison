<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%keyword_targeting_history}}`.
 */
class m240822_073225_create_keyword_targeting_history_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%keyword_targeting_history}}', [
            'id' => $this->primaryKey(),
            'advertising_type' => $this->string(50)->null()->defaultValue(null),
            'campaign_id' => $this->string(100)->null()->defaultValue(null),
            'ad_group_id' => $this->string(100)->null()->defaultValue(null),
            'keyword_text' => $this->string(255)->null()->defaultValue(null),
            'match_type' => $this->string(50)->null()->defaultValue(null)->comment('e.g. EXACT, PHRASE, BROAD, OTHER'),
            'bid' => $this->float()->null()->defaultValue(null),
            'state' => $this->string(50)->null()->defaultValue(null)->comment('e.g. ENABLED, PAUSED'),
            'keyword_id' => $this->string(100)->null()->defaultValue(null),
            'is_unique' => $this->integer()->null()->defaultValue(0),
            'note' => $this->text()->null()->defaultValue(null),
            'marketplace_id'=> $this->string(100)->null()->defaultValue(null),
            'marketplace'=> $this->string(100)->null()->defaultValue(null),
            'region'=> $this->string(100)->null()->defaultValue(null),
            'status' => $this->integer()->null()->defaultValue(0),
            'created_at' => $this->bigInteger()->null()->defaultValue(null),
            'updated_at' => $this->bigInteger()->null()->defaultValue(null),
        ]);
        $this->createIndex('idx-keyword_targeting_history-advertising_type','{{%keyword_targeting_history}}',['advertising_type'],false);
        $this->createIndex('idx-keyword_targeting_history-campaign_id','{{%keyword_targeting_history}}',['campaign_id'],false);
        $this->createIndex('idx-keyword_targeting_history-ad_group_id','{{%keyword_targeting_history}}',['ad_group_id'],false);
        $this->createIndex('idx-keyword_targeting_history-match_type','{{%keyword_targeting_history}}',['match_type'],false);
        $this->createIndex('idx-keyword_targeting_history-keyword_text','{{%keyword_targeting_history}}',['keyword_text'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-keyword_targeting_history-advertising_type', '{{%keyword_targeting_history}}');
        $this->dropIndex('idx-keyword_targeting_history-campaign_id', '{{%keyword_targeting_history}}');
        $this->dropIndex('idx-keyword_targeting_history-ad_group_id', '{{%keyword_targeting_history}}');
        $this->dropIndex('idx-keyword_targeting_history-match_type', '{{%keyword_targeting_history}}');
        $this->dropIndex('idx-keyword_targeting_history-keyword_text', '{{%keyword_targeting_history}}');
        $this->dropTable('{{%keyword_targeting_history}}');
    }
}
