<?php

namespace app\models;

use Yii;
use yii\db\ActiveQuery;
use yii\db\ActiveRecord;
use app\models\DbConnection;
use yii\behaviors\TimestampBehavior;

/**
 * UserSubscription model
 *
 * @property int $id
 * @property int $user_id
 * @property int $plan_id
 * @property string $stripe_subscription_id
 * @property string $stripe_customer_id
 * @property string $status
 * @property int $current_period_start
 * @property int $current_period_end
 * @property int|null $trial_start
 * @property int|null $trial_end
 * @property int|null $canceled_at
 * @property bool $cancel_at_period_end
 * @property string $billing_interval
 * @property float $amount
 * @property string $currency
 * @property array|null $metadata
 * @property int $created_at
 * @property int $updated_at
 *
 * @property User $user
 * @property SubscriptionPlan $plan
 * @property SubscriptionInvoice[] $invoices
 * @property SubscriptionUsage[] $usage
 */
class UserSubscription extends ActiveRecord
{
    // Subscription statuses
    const STATUS_ACTIVE = 'active';
    const STATUS_CANCELED = 'canceled';
    const STATUS_PAST_DUE = 'past_due';
    const STATUS_UNPAID = 'unpaid';
    const STATUS_TRIALING = 'trialing';
    const STATUS_INCOMPLETE = 'incomplete';
    const STATUS_INCOMPLETE_EXPIRED = 'incomplete_expired';

    // Billing intervals
    const INTERVAL_MONTH = 'month';
    const INTERVAL_YEAR = 'year';

    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return '{{%user_subscriptions}}';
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
            [['user_id', 'plan_id', 'stripe_subscription_id', 'stripe_customer_id', 'current_period_start', 'current_period_end', 'amount'], 'required'],
            [['user_id', 'plan_id', 'current_period_start', 'current_period_end', 'trial_start', 'trial_end', 'canceled_at'], 'integer'],
            [['stripe_subscription_id', 'stripe_customer_id'], 'string', 'max' => 100],
            [['status'], 'string', 'max' => 50],
            [['billing_interval'], 'string', 'max' => 10],
            [['amount'], 'number'],
            [['currency'], 'string', 'max' => 3],
            [['cancel_at_period_end'], 'boolean'],
            [['metadata'], 'safe'],
            [['status'], 'in', 'range' => [
                self::STATUS_ACTIVE,
                self::STATUS_CANCELED,
                self::STATUS_PAST_DUE,
                self::STATUS_UNPAID,
                self::STATUS_TRIALING,
                self::STATUS_INCOMPLETE,
                self::STATUS_INCOMPLETE_EXPIRED
            ]],
            [['billing_interval'], 'in', 'range' => [self::INTERVAL_MONTH, self::INTERVAL_YEAR]],
            [['currency'], 'string', 'max' => 3],
            [['stripe_subscription_id'], 'unique'],
            [['user_id'], 'exist', 'skipOnError' => true, 'targetClass' => User::class, 'targetAttribute' => ['user_id' => 'id']],
            [['plan_id'], 'exist', 'skipOnError' => true, 'targetClass' => SubscriptionPlan::class, 'targetAttribute' => ['plan_id' => 'id']],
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
            'plan_id' => 'Plan ID',
            'stripe_subscription_id' => 'Stripe Subscription ID',
            'stripe_customer_id' => 'Stripe Customer ID',
            'status' => 'Status',
            'current_period_start' => 'Current Period Start',
            'current_period_end' => 'Current Period End',
            'trial_start' => 'Trial Start',
            'trial_end' => 'Trial End',
            'canceled_at' => 'Canceled At',
            'cancel_at_period_end' => 'Cancel At Period End',
            'billing_interval' => 'Billing Interval',
            'amount' => 'Amount',
            'currency' => 'Currency',
            'metadata' => 'Metadata',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }

    /**
     * Gets query for [[User]].
     */
    public function getUser(): ActiveQuery
    {
        return $this->hasOne(User::class, ['id' => 'user_id']);
    }

    /**
     * Gets query for [[Plan]].
     */
    public function getPlan(): ActiveQuery
    {
        return $this->hasOne(SubscriptionPlan::class, ['id' => 'plan_id']);
    }

    /**
     * Gets query for [[Invoices]].
     */
    public function getInvoices(): ActiveQuery
    {
        return $this->hasMany(SubscriptionInvoice::class, ['subscription_id' => 'id']);
    }

    /**
     * Gets query for [[Usage]].
     */
    public function getUsage(): ActiveQuery
    {
        return $this->hasMany(SubscriptionUsage::class, ['subscription_id' => 'id']);
    }

    /**
     * Check if subscription is active
     */
    public function isActive(): bool
    {
        return in_array($this->status, [self::STATUS_ACTIVE, self::STATUS_TRIALING]);
    }

    /**
     * Check if subscription is in trial
     */
    public function isTrialing(): bool
    {
        return $this->status === self::STATUS_TRIALING;
    }

    /**
     * Check if subscription is canceled
     */
    public function isCanceled(): bool
    {
        return $this->status === self::STATUS_CANCELED || $this->cancel_at_period_end;
    }

    /**
     * Check if subscription is past due
     */
    public function isPastDue(): bool
    {
        return $this->status === self::STATUS_PAST_DUE;
    }

    /**
     * Check if subscription is unpaid
     */
    public function isUnpaid(): bool
    {
        return $this->status === self::STATUS_UNPAID;
    }

    /**
     * Check if subscription has expired
     */
    public function hasExpired(): bool
    {
        return $this->current_period_end < time();
    }

    /**
     * Get days until trial ends
     */
    public function getDaysUntilTrialEnd(): ?int
    {
        if (!$this->trial_end || $this->trial_end < time()) {
            return null;
        }
        return ceil(($this->trial_end - time()) / 86400);
    }

    /**
     * Get days until subscription expires
     */
    public function getDaysUntilExpiry(): int
    {
        if ($this->current_period_end < time()) {
            return 0;
        }
        return ceil(($this->current_period_end - time()) / 86400);
    }

    /**
     * Get formatted current period start date
     */
    public function getCurrentPeriodStartFormatted(): string
    {
        return date('Y-m-d', $this->current_period_start);
    }

    /**
     * Get formatted current period end date
     */
    public function getCurrentPeriodEndFormatted(): string
    {
        return date('Y-m-d', $this->current_period_end);
    }

    /**
     * Get formatted trial end date
     */
    public function getTrialEndFormatted(): ?string
    {
        return $this->trial_end ? date('Y-m-d', $this->trial_end) : null;
    }

    /**
     * Get formatted canceled date
     */
    public function getCanceledAtFormatted(): ?string
    {
        return $this->canceled_at ? date('Y-m-d', $this->canceled_at) : null;
    }

    /**
     * Get status label
     */
    public function getStatusLabel(): string
    {
        $labels = [
            self::STATUS_ACTIVE => 'Active',
            self::STATUS_CANCELED => 'Canceled',
            self::STATUS_PAST_DUE => 'Past Due',
            self::STATUS_UNPAID => 'Unpaid',
            self::STATUS_TRIALING => 'Trial',
            self::STATUS_INCOMPLETE => 'Incomplete',
            self::STATUS_INCOMPLETE_EXPIRED => 'Expired',
        ];

        return $labels[$this->status] ?? $this->status;
    }

    /**
     * Get billing interval label
     */
    public function getBillingIntervalLabel(): string
    {
        return ucfirst($this->billing_interval);
    }

    /**
     * Get formatted amount with currency
     */
    public function getFormattedAmount(): string
    {
        return $this->currency . ' ' . number_format($this->amount, 2);
    }

    /**
     * Check if user can access feature
     */
    public function canAccessFeature(string $feature): bool
    {
        if (!$this->isActive()) {
            return false;
        }

        $planFeatures = $this->plan->features ?? [];
        return isset($planFeatures[$feature]) && $planFeatures[$feature];
    }

    /**
     * Check if user has reached usage limit
     */
    public function hasReachedUsageLimit(string $feature): bool
    {
        if (!$this->isActive()) {
            return true;
        }

        $planFeatures = $this->plan->features ?? [];
        $limit = $planFeatures[$feature] ?? null;

        if ($limit === null || $limit === -1) {
            return false; // No limit or unlimited
        }

        $usage = $this->getCurrentUsage($feature);
        return $usage >= $limit;
    }

    /**
     * Get current usage for a feature
     */
    public function getCurrentUsage(string $feature): int
    {
        $currentPeriod = $this->getCurrentPeriod();

        $usage = SubscriptionUsage::find()
            ->where([
                'subscription_id' => $this->id,
                'feature' => $feature,
                'period_start' => $currentPeriod['start'],
                'period_end' => $currentPeriod['end']
            ])
            ->one();

        return $usage ? $usage->usage_count : 0;
    }

    /**
     * Get current billing period
     */
    public function getCurrentPeriod(): array
    {
        $now = time();

        if ($this->billing_interval === self::INTERVAL_MONTH) {
            $start = strtotime('first day of this month', $now);
            $end = strtotime('last day of this month', $now);
        } else {
            $start = strtotime('first day of january this year', $now);
            $end = strtotime('last day of december this year', $now);
        }

        return [
            'start' => $start,
            'end' => $end
        ];
    }

    /**
     * Get subscription summary
     */
    public function getSummary(): array
    {
        return [
            'id' => $this->id,
            'plan_name' => $this->plan->name ?? 'Unknown',
            'status' => $this->status,
            'status_label' => $this->getStatusLabel(),
            'amount' => $this->amount,
            'formatted_amount' => $this->getFormattedAmount(),
            'currency' => $this->currency,
            'billing_interval' => $this->billing_interval,
            'billing_interval_label' => $this->getBillingIntervalLabel(),
            'current_period_start' => $this->current_period_start,
            'current_period_end' => $this->current_period_end,
            'current_period_start_formatted' => $this->getCurrentPeriodStartFormatted(),
            'current_period_end_formatted' => $this->getCurrentPeriodEndFormatted(),
            'trial_end' => $this->trial_end,
            'trial_end_formatted' => $this->getTrialEndFormatted(),
            'days_until_trial_end' => $this->getDaysUntilTrialEnd(),
            'days_until_expiry' => $this->getDaysUntilExpiry(),
            'canceled_at' => $this->canceled_at,
            'canceled_at_formatted' => $this->getCanceledAtFormatted(),
            'cancel_at_period_end' => $this->cancel_at_period_end,
            'is_active' => $this->isActive(),
            'is_trialing' => $this->isTrialing(),
            'is_canceled' => $this->isCanceled(),
            'is_past_due' => $this->isPastDue(),
            'is_unpaid' => $this->isUnpaid(),
            'has_expired' => $this->hasExpired(),
            'features' => $this->plan->features ?? [],
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ];
    }

    /**
     * Find active subscription by user ID
     */
    public static function findActiveByUserId(int $userId): ?self
    {
        return self::find()
            ->where(['user_id' => $userId])
            ->andWhere(['status' => [self::STATUS_ACTIVE, self::STATUS_TRIALING]])
            ->one();
    }

    /**
     * Find subscription by Stripe subscription ID
     */
    public static function findByStripeId(string $stripeSubscriptionId): ?self
    {
        return self::find()
            ->where(['stripe_subscription_id' => $stripeSubscriptionId])
            ->one();
    }

    /**
     * Find subscription by Stripe customer ID
     */
    public static function findByStripeCustomerId(string $stripeCustomerId): ?self
    {
        return self::find()
            ->where(['stripe_customer_id' => $stripeCustomerId])
            ->orderBy(['created_at' => SORT_DESC])
            ->one();
    }
}
