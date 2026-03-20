<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "system_events_log".
 *
 * @property int $id
 * @property int|null $user_id
 * @property string|null $event_name
 * @property string|null $event_type
 * @property string|null $error_code
 * @property string|null $error_message
 * @property string|null $error_data
 * @property string|null $ip_address
 * @property string|null $url
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class SystemEventsLog extends \yii\db\ActiveRecord
{
    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'system_events_log';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['user_id', 'created_at', 'updated_at'], 'integer'],
            [['error_data'], 'string'],
            [['event_name', 'event_type', 'error_message', 'url'], 'string', 'max' => 255],
            [['error_code'], 'string', 'max' => 50],
            [['ip_address'], 'string', 'max' => 20],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'user_id' => 'User ID',
            'event_name' => 'Event Name',
            'event_type' => 'Event Type',
            'error_code' => 'Error Code',
            'error_message' => 'Error Message',
            'error_data' => 'Error Data',
            'ip_address' => 'Ip Address',
            'url' => 'Url',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
