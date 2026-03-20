<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "recommendation_alerts_history".
 *
 * @property int $id
 * @property string|null $history_date
 * @property string|null $alert_type
 * @property string|null $column_name
 * @property string|null $previous_value
 * @property string|null $new_value
 * @property string|null $json_data
 * @property int|null $created_at
 * @property int|null $updated_at
 * @property int|null $is_send
 * @property int|null $is_read
 * @property int|null $status
 */
class RecommendationAlertsHistory extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'recommendation_alerts_history';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['history_date'], 'safe'],
            [['json_data'], 'string'],
            [['created_at', 'updated_at', 'is_send', 'is_read', 'status'], 'integer'],
            [['alert_type', 'column_name', 'previous_value', 'new_value'], 'string', 'max' => 255],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'history_date' => 'History Date',
            'alert_type' => 'Alert Type',
            'column_name' => 'Column Name',
            'previous_value' => 'Previous Value',
            'new_value' => 'New Value',
            'json_data' => 'Json Data',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
            'is_send' => 'Is Send',
            'is_read' => 'Is Read',
            'status' => 'Status',
        ];
    }
}
