<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "admin_system_event_processes".
 *
 * @property int $id
 * @property int|null $user_data_scheduler_id
 * @property string|null $event_date
 * @property string|null $event_name
 * @property string|null $event_type
 * @property string|null $event_status
 * @property string|null $event_details
 * @property int|null $priority
 * @property int|null $retry_count
 * @property int|null $is_dependent
 * @property string|null $execution_time
 * @property string|null $marketplace
 * @property string|null $marketplace_id
 * @property int|null $status
 * @property string|null $note
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class AdminSystemEventProcesses extends \yii\db\ActiveRecord
{

   public $categoryId, $domainId, $saleRankRange;
    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'admin_system_event_processes';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['user_data_scheduler_id', 'priority', 'retry_count', 'is_dependent', 'status', 'created_at', 'updated_at'], 'integer'],
            [['event_date'], 'safe'],
            [['event_details', 'note'], 'string'],
            [['event_name', 'event_type', 'event_status'], 'string', 'max' => 255],
            [['execution_time'], 'string', 'max' => 50],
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
            'user_data_scheduler_id' => 'User Data Scheduler ID',
            'event_date' => 'Event Date',
            'event_name' => 'Event Name',
            'event_type' => 'Event Type',
            'event_status' => 'Event Status',
            'event_details' => 'Event Details',
            'priority' => 'Priority',
            'retry_count' => 'Retry Count',
            'is_dependent' => 'Is Dependent',
            'execution_time' => 'Execution Time',
            'marketplace' => 'Marketplace',
            'marketplace_id' => 'Marketplace ID',
            'status' => 'Status',
            'note' => 'Note',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
