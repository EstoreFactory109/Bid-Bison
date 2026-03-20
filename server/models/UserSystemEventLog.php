<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "user_system_event_log".
 *
 * @property int $id
 * @property int|null $system_event_process_id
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
class UserSystemEventLog extends \yii\db\ActiveRecord
{
    use DbConnection;
    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'user_system_event_log';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['system_event_process_id', 'created_at', 'updated_at'], 'integer'],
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
            'system_event_process_id' => 'System Event Process ID',
            'event_name' => 'Event Name',
            'event_type' => 'Event Type',
            'error_code' => 'Error Code',
            'error_message' => 'Error Message',
            'error_data' => 'Error Data',
            'ip_address' => 'Ip Address',
            'url' => 'Url',
            'created_at' => 'Date & Time Log created',
            'updated_at' => 'Updated At',
        ];
    }
}
