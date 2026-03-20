<?php

namespace app\models;

use Yii;
use yii\db\ActiveQuery;
use yii\db\ActiveRecord;
use app\models\DbConnection;
use yii\behaviors\TimestampBehavior;

/**
 * SubscriptionInvoice model
 *
 * @property int $id
 * @property int $user_id
 * @property int $subscription_id
 * @property string $stripe_invoice_id
 * @property string|null $stripe_payment_intent_id
 * @property string $number
 * @property float $amount_due
 * @property float|null $amount_paid
 * @property string $currency
 * @property string $status
 * @property string|null $billing_reason
 * @property int|null $due_date
 * @property int|null $paid_at
 * @property array|null $metadata
 * @property int $created_at
 * @property int $updated_at
 *
 * @property User $user
 * @property UserSubscription $subscription
 */
class SubscriptionInvoice extends ActiveRecord
{
    // Invoice statuses
    const STATUS_DRAFT = 'draft';
    const STATUS_OPEN = 'open';
    const STATUS_PAID = 'paid';
    const STATUS_UNCOLLECTIBLE = 'uncollectible';
    const STATUS_VOID = 'void';

    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return '{{%subscription_invoices}}';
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
            [['user_id', 'subscription_id', 'stripe_invoice_id', 'number', 'amount_due'], 'required'],
            [['user_id', 'subscription_id', 'due_date', 'paid_at'], 'integer'],
            [['stripe_invoice_id', 'stripe_payment_intent_id', 'number'], 'string', 'max' => 100],
            [['status'], 'string', 'max' => 50],
            [['billing_reason'], 'string', 'max' => 50],
            [['amount_due', 'amount_paid'], 'number'],
            [['currency'], 'string', 'max' => 3],
            [['metadata'], 'safe'],
            [['status'], 'in', 'range' => [
                self::STATUS_DRAFT,
                self::STATUS_OPEN,
                self::STATUS_PAID,
                self::STATUS_UNCOLLECTIBLE,
                self::STATUS_VOID
            ]],
            [['currency'], 'string', 'max' => 3],
            [['stripe_invoice_id'], 'unique'],
            [['user_id'], 'exist', 'skipOnError' => true, 'targetClass' => User::class, 'targetAttribute' => ['user_id' => 'id']],
            [['subscription_id'], 'exist', 'skipOnError' => true, 'targetClass' => UserSubscription::class, 'targetAttribute' => ['subscription_id' => 'id']],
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
            'subscription_id' => 'Subscription ID',
            'stripe_invoice_id' => 'Stripe Invoice ID',
            'stripe_payment_intent_id' => 'Stripe Payment Intent ID',
            'number' => 'Invoice Number',
            'amount_due' => 'Amount Due',
            'amount_paid' => 'Amount Paid',
            'currency' => 'Currency',
            'status' => 'Status',
            'billing_reason' => 'Billing Reason',
            'due_date' => 'Due Date',
            'paid_at' => 'Paid At',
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
     * Gets query for [[Subscription]].
     */
    public function getSubscription(): ActiveQuery
    {
        return $this->hasOne(UserSubscription::class, ['id' => 'subscription_id']);
    }

    /**
     * Check if invoice is paid
     */
    public function isPaid(): bool
    {
        return $this->status === self::STATUS_PAID;
    }

    /**
     * Check if invoice is overdue
     */
    public function isOverdue(): bool
    {
        return $this->status === self::STATUS_OPEN && $this->due_date && $this->due_date < time();
    }

    /**
     * Get formatted due date
     */
    public function getDueDateFormatted(): ?string
    {
        return $this->due_date ? date('Y-m-d', $this->due_date) : null;
    }

    /**
     * Get formatted paid date
     */
    public function getPaidAtFormatted(): ?string
    {
        return $this->paid_at ? date('Y-m-d', $this->paid_at) : null;
    }

    /**
     * Get status label
     */
    public function getStatusLabel(): string
    {
        $labels = [
            self::STATUS_DRAFT => 'Draft',
            self::STATUS_OPEN => 'Open',
            self::STATUS_PAID => 'Paid',
            self::STATUS_UNCOLLECTIBLE => 'Uncollectible',
            self::STATUS_VOID => 'Void',
        ];

        return $labels[$this->status] ?? $this->status;
    }

    /**
     * Get formatted amount due with currency
     */
    public function getFormattedAmountDue(): string
    {
        return $this->currency . ' ' . number_format($this->amount_due, 2);
    }

    /**
     * Get formatted amount paid with currency
     */
    public function getFormattedAmountPaid(): ?string
    {
        if ($this->amount_paid === null) {
            return null;
        }
        return $this->currency . ' ' . number_format($this->amount_paid, 2);
    }

    /**
     * Get days until due
     */
    public function getDaysUntilDue(): ?int
    {
        if (!$this->due_date || $this->due_date < time()) {
            return null;
        }
        return ceil(($this->due_date - time()) / 86400);
    }

    /**
     * Get invoice summary
     */
    public function getSummary(): array
    {
        return [
            'id' => $this->id,
            'number' => $this->number,
            'status' => $this->status,
            'status_label' => $this->getStatusLabel(),
            'amount_due' => $this->amount_due,
            'formatted_amount_due' => $this->getFormattedAmountDue(),
            'amount_paid' => $this->amount_paid,
            'formatted_amount_paid' => $this->getFormattedAmountPaid(),
            'currency' => $this->currency,
            'billing_reason' => $this->billing_reason,
            'due_date' => $this->due_date,
            'due_date_formatted' => $this->getDueDateFormatted(),
            'paid_at' => $this->paid_at,
            'paid_at_formatted' => $this->getPaidAtFormatted(),
            'days_until_due' => $this->getDaysUntilDue(),
            'is_paid' => $this->isPaid(),
            'is_overdue' => $this->isOverdue(),
            'stripe_invoice_id' => $this->stripe_invoice_id,
            'stripe_payment_intent_id' => $this->stripe_payment_intent_id,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ];
    }

    /**
     * Find invoice by Stripe invoice ID
     */
    public static function findByStripeId(string $stripeInvoiceId): ?self
    {
        return self::find()
            ->where(['stripe_invoice_id' => $stripeInvoiceId])
            ->one();
    }

    /**
     * Find invoices by user ID
     */
    public static function findByUserId(int $userId): ActiveQuery
    {
        return self::find()
            ->where(['user_id' => $userId])
            ->orderBy(['created_at' => SORT_DESC]);
    }

    /**
     * Find invoices by subscription ID
     */
    public static function findBySubscriptionId(int $subscriptionId): ActiveQuery
    {
        return self::find()
            ->where(['subscription_id' => $subscriptionId])
            ->orderBy(['created_at' => SORT_DESC]);
    }
}
