<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "user_data_scheduler".
 *
 * @property int $id
 * @property string|null $event_process_type
 * @property string|null $event_type
 * @property string|null $event_name
 * @property string|null $event_label
 * @property int|null $previous_days
 * @property string|null $previous_status
 * @property int|null $update_daily_days
 * @property string|null $update_daily_status
 * @property int|null $daily_frequency
 * @property string|null $frequency_status
 * @property string|null $daily_frequency_slots
 * @property string|null $sync_process
 * @property int|null $is_dependent
 * @property string|null $marketplace
 * @property string|null $marketplace_id
 * @property int|null $status
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class UserDataScheduler extends \yii\db\ActiveRecord
{
    use DbConnection;


    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'user_data_scheduler';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['previous_days', 'update_daily_days', 'daily_frequency', 'is_dependent', 'status', 'created_at', 'updated_at'], 'integer'],
            [['event_process_type', 'previous_status', 'update_daily_status', 'frequency_status'], 'string', 'max' => 50],
            [['event_type', 'event_name', 'event_label', 'daily_frequency_slots', 'sync_process'], 'string', 'max' => 255],
            [['marketplace', 'marketplace_id'], 'string', 'max' => 100],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'event_process_type' => 'Event Process Type',
            'event_type' => 'Event Type',
            'event_name' => 'Event Name',
            'event_label' => 'Event Label',
            'previous_days' => 'Previous Days',
            'previous_status' => 'Previous Status',
            'update_daily_days' => 'Update Daily Days',
            'update_daily_status' => 'Update Daily Status',
            'daily_frequency' => 'Daily Frequency',
            'frequency_status' => 'Frequency Status',
            'daily_frequency_slots' => 'Daily Frequency Slots',
            'sync_process' => 'Sync Process',
            'is_dependent' => 'Is Dependent',
            'marketplace' => 'Marketplace',
            'marketplace_id' => 'Marketplace ID',
            'status' => 'Status',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
