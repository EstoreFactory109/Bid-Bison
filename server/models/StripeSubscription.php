<?php

namespace app\models;

use Yii;
use yii\db\ActiveRecord;
use yii\behaviors\TimestampBehavior;

/**
 * This is the model class for table "stripe_subscriptions".
 *
 * @property int $id
 * @property string $stripe_subscription_id
 * @property string $stripe_customer_id
 * @property string $stripe_price_id
 * @property string $stripe_product_id
 * @property string $plan_name
 * @property string $plan_id
 * @property string $billing_interval
 * @property float $amount
 * @property string $currency
 * @property string $status
 * @property int|null $current_period_start
 * @property int|null $current_period_end
 * @property int|null $trial_start
 * @property int|null $trial_end
 * @property int|null $canceled_at
 * @property int|null $ended_at
 * @property bool $cancel_at_period_end
 * @property string|null $metadata
 * @property int $created_at
 * @property int $updated_at
 */
class StripeSubscription extends ActiveRecord
{
    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'stripe_subscriptions';
    }

    /**
     * {@inheritdoc}
     */
    public function behaviors()
    {
        return [
            TimestampBehavior::class,
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['stripe_subscription_id', 'stripe_customer_id', 'stripe_price_id', 'stripe_product_id', 'plan_name', 'plan_id', 'amount', 'currency', 'status'], 'required'],
            [['billing_interval', 'currency', 'status'], 'string'],
            [['amount'], 'number'],
            [['current_period_start', 'current_period_end', 'trial_start', 'trial_end', 'canceled_at', 'ended_at', 'created_at', 'updated_at'], 'integer'],
            [['cancel_at_period_end'], 'boolean'],
            [['metadata'], 'string'],
            [['stripe_subscription_id', 'stripe_customer_id', 'stripe_price_id', 'stripe_product_id', 'plan_id'], 'string', 'max' => 100],
            [['plan_name'], 'string', 'max' => 255],
            [['billing_interval'], 'string', 'max' => 20],
            [['currency'], 'string', 'max' => 3],
            [['status'], 'string', 'max' => 50],
            [['stripe_subscription_id'], 'unique'],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'stripe_subscription_id' => 'Stripe Subscription ID',
            'stripe_customer_id' => 'Stripe Customer ID',
            'stripe_price_id' => 'Stripe Price ID',
            'stripe_product_id' => 'Stripe Product ID',
            'plan_name' => 'Plan Name',
            'plan_id' => 'Plan ID',
            'billing_interval' => 'Billing Interval',
            'amount' => 'Amount',
            'currency' => 'Currency',
            'status' => 'Status',
            'current_period_start' => 'Current Period Start',
            'current_period_end' => 'Current Period End',
            'trial_start' => 'Trial Start',
            'trial_end' => 'Trial End',
            'canceled_at' => 'Canceled At',
            'ended_at' => 'Ended At',
            'cancel_at_period_end' => 'Cancel At Period End',
            'metadata' => 'Metadata',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }

    /**
     * Get formatted current period start date
     */
    public function getFormattedCurrentPeriodStart()
    {
        return $this->current_period_start ? date('Y-m-d H:i:s', $this->current_period_start) : null;
    }

    /**
     * Get formatted current period end date
     */
    public function getFormattedCurrentPeriodEnd()
    {
        return $this->current_period_end ? date('Y-m-d H:i:s', $this->current_period_end) : null;
    }

    /**
     * Get formatted trial start date
     */
    public function getFormattedTrialStart()
    {
        return $this->trial_start ? date('Y-m-d H:i:s', $this->trial_start) : null;
    }

    /**
     * Get formatted trial end date
     */
    public function getFormattedTrialEnd()
    {
        return $this->trial_end ? date('Y-m-d H:i:s', $this->trial_end) : null;
    }

    /**
     * Get formatted amount with currency
     */
    public function getFormattedAmount()
    {
        return $this->currency . ' ' . number_format($this->amount, 2);
    }

    /**
     * Check if subscription is active
     */
    public function isActive()
    {
        return in_array($this->status, ['active', 'trialing']);
    }

    /**
     * Check if subscription is in trial
     */
    public function isTrialing()
    {
        return $this->status === 'trialing';
    }

    /**
     * Check if subscription is canceled
     */
    public function isCanceled()
    {
        return in_array($this->status, ['canceled', 'unpaid', 'past_due']);
    }

    /**
     * Get metadata as array
     */
    public function getMetadataArray()
    {
        if (empty($this->metadata)) {
            return [];
        }

        $decoded = json_decode($this->metadata, true);
        return is_array($decoded) ? $decoded : [];
    }

    /**
     * Set metadata from array
     */
    public function setMetadataArray($data)
    {
        $this->metadata = json_encode($data);
    }
}
