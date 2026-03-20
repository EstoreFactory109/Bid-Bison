<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "negative_seller_feedbacks".
 *
 * @property int $id
 * @property string|null $feedback_date
 * @property float|null $rating
 * @property string|null $comments
 * @property string|null $response
 * @property string|null $order_id
 * @property string|null $rater_email
 * @property int|null $status
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class NegativeSellerFeedback extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'negative_seller_feedbacks';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['rating'], 'number'],
            [['comments'], 'string'],
            [['status', 'created_at', 'updated_at'], 'integer'],
            [['feedback_date', 'response', 'order_id', 'rater_email'], 'string', 'max' => 255],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'feedback_date' => 'Feedback Date',
            'rating' => 'Rating',
            'comments' => 'Comments',
            'response' => 'Response',
            'order_id' => 'Order ID',
            'rater_email' => 'Rater Email',
            'status' => 'Status',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
