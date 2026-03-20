<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%day_parting_configuration}}`.
 */
class m240830_072518_create_day_parting_configuration_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $tableOptions = 'ENGINE=InnoDB';
        $this->createTable('{{%day_parting_configuration}}', [
            'id' => $this->primaryKey(),
            'day_parting_id' => $this->integer(11)->null()->defaultValue(0),
            'campaign_type' => $this->string(100)->null()->defaultValue(null),
            'campaign_name' => $this->string(255)->null()->defaultValue(null),
            'campaign_id' => $this->string(100)->null()->defaultValue(null),
            'ad_group_id' => $this->text()->null()->defaultValue(null),
            'keyword_type' => $this->text()->null()->defaultValue(null),
            'keyword' => $this->text()->null()->defaultValue(null),
            'days' => $this->text()->null()->defaultValue(null),
            'day_name' => $this->string(20)->null()->defaultValue(null),
            'time_value' => $this->string(10)->null()->defaultValue(null),
            'cell_value' => $this->float()->null()->defaultValue(0),
            'marketplace_id' => $this->string(100)->null()->defaultValue(null),
            'marketplace' => $this->string(100)->null()->defaultValue(null),
            'region' => $this->string(100)->null()->defaultValue(null),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'status'=> $this->integer(11)->null()->defaultValue(0),
        ], $tableOptions);
        $this->createIndex('idx-day_parting_configuration-day_parting_id','{{%day_parting_configuration}}',['day_parting_id'],false);
        $this->createIndex('idx-day_parting_configuration-campaign_id','{{%day_parting_configuration}}',['campaign_id'],false);
        $this->createIndex('idx-day_parting_configuration-day_name','{{%day_parting_configuration}}',['day_name'],false);
        $this->createIndex('idx-day_parting_configuration-time_value','{{%day_parting_configuration}}',['time_value'],false);
        $this->createIndex('idx-day_parting_configuration-marketplace_id','{{%day_parting_configuration}}',['marketplace_id'],false);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropIndex('idx-day_parting_configuration-day_parting_id', '{{%day_parting_configuration}}');
        $this->dropIndex('idx-day_parting_configuration-campaign_id', '{{%day_parting_configuration}}');
        $this->dropIndex('idx-day_parting_configuration-day_name', '{{%day_parting_configuration}}');
        $this->dropIndex('idx-day_parting_configuration-time_value', '{{%day_parting_configuration}}');
        $this->dropIndex('idx-day_parting_configuration-marketplace_id', '{{%day_parting_configuration}}');
        $this->dropTable('{{%day_parting_configuration}}');
    }
}
