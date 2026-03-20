<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%negative_keyword_targeting_history}}`.
 */
class m240909_044506_create_negative_keyword_targeting_history_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%negative_keyword_targeting_history}}', [
            'id' => $this->primaryKey(),
            'advertising_type' => $this->string(50)->null()->defaultValue(null),
            'campaign_id' => $this->string(100)->null()->defaultValue(null),
            'ad_group_id' => $this->string(100)->null()->defaultValue(null),
            'keyword_text' => $this->string(255)->null()->defaultValue(null),
            'match_type' => $this->string(50)->null()->defaultValue(null)->comment('e.g. EXACT, PHRASE, BROAD, OTHER'),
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
        $this->createIndex('idx-advertising_type','{{%negative_keyword_targeting_history}}',['advertising_type'],false);
        $this->createIndex('idx-campaign_id','{{%negative_keyword_targeting_history}}',['campaign_id'],false);
        $this->createIndex('idx-ad_group_id','{{%negative_keyword_targeting_history}}',['ad_group_id'],false);
        $this->createIndex('idx-match_type','{{%negative_keyword_targeting_history}}',['match_type'],false);
        $this->createIndex('idx-keyword_text','{{%negative_keyword_targeting_history}}',['keyword_text'],false);
        $this->createIndex('idx-marketplace_id','{{%negative_keyword_targeting_history}}',['marketplace_id'],false);
        $this->createIndex('idx-is_unique','{{%negative_keyword_targeting_history}}',['is_unique'],false);
        $this->createIndex('idx-status','{{%negative_keyword_targeting_history}}',['status'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-advertising_type', '{{%negative_keyword_targeting_history}}');
        $this->dropIndex('idx-campaign_id', '{{%negative_keyword_targeting_history}}');
        $this->dropIndex('idx-ad_group_id', '{{%negative_keyword_targeting_history}}');
        $this->dropIndex('idx-match_type', '{{%negative_keyword_targeting_history}}');
        $this->dropIndex('idx-keyword_text', '{{%negative_keyword_targeting_history}}');
        $this->dropIndex('idx-marketplace_id', '{{%negative_keyword_targeting_history}}');
        $this->dropIndex('idx-is_unique', '{{%negative_keyword_targeting_history}}');
        $this->dropIndex('idx-status', '{{%negative_keyword_targeting_history}}');
        $this->dropTable('{{%negative_keyword_targeting_history}}');
    }
}
