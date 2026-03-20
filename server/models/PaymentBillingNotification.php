<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "payment_billing_notifications".
 *
 * @property int $id
 * @property string|null $severity
 * @property string|null $payment_due_date
 * @property string|null $suspension_date
 * @property string|null $impact
 * @property string|null $description
 * @property int|null $priority
 * @property int|null $title
 * @property string|null $notification_name
 * @property int|null $status
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class PaymentBillingNotification extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'payment_billing_notifications';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['description'], 'string'],
            [['priority', 'title', 'status', 'created_at', 'updated_at'], 'integer'],
            [['severity', 'payment_due_date', 'suspension_date', 'impact', 'notification_name'], 'string', 'max' => 255],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'severity' => 'Severity',
            'payment_due_date' => 'Payment Due Date',
            'suspension_date' => 'Suspension Date',
            'impact' => 'Impact',
            'description' => 'Description',
            'priority' => 'Priority',
            'title' => 'Title',
            'notification_name' => 'Notification Name',
            'status' => 'Status',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
