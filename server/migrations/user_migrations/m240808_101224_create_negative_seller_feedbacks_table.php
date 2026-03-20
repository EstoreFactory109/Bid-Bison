<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%negative_seller_feedbacks}}`.
 */
class m240808_101224_create_negative_seller_feedbacks_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%negative_seller_feedbacks}}', [
            'id' => $this->primaryKey(),
            'feedback_date' => $this->string()->null()->defaultValue(null),
            'date' => $this->string()->null()->defaultValue(null),
            'rating' => $this->float()->null()->defaultValue(0),
            'comments' => $this->text()->null()->defaultValue(null),
            'response' => $this->string()->null()->defaultValue(null),
            'order_id' => $this->string()->null()->defaultValue(null),
            'rater_email' => $this->string()->null()->defaultValue(null),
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
        $this->dropTable('{{%negative_seller_feedbacks}}');
    }
}
