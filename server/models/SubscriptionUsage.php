<?php

namespace app\models;

use Yii;
use yii\db\ActiveRecord;
use yii\behaviors\TimestampBehavior;
use yii\db\ActiveQuery;

/**
 * SubscriptionUsage model
 *
 * @property int $id
 * @property int $user_id
 * @property int $subscription_id
 * @property string $feature
 * @property int $usage_count
 * @property int|null $limit
 * @property int $period_start
 * @property int $period_end
 * @property int $created_at
 * @property int $updated_at
 *
 * @property User $user
 * @property UserSubscription $subscription
 */
class SubscriptionUsage extends ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return '{{%subscription_usage}}';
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
            [['user_id', 'subscription_id', 'feature', 'usage_count', 'period_start', 'period_end'], 'required'],
            [['user_id', 'subscription_id', 'usage_count', 'limit', 'period_start', 'period_end'], 'integer'],
            [['feature'], 'string', 'max' => 100],
            [['usage_count'], 'number', 'min' => 0],
            [['limit'], 'number', 'min' => -1], // -1 means unlimited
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
            'feature' => 'Feature',
            'usage_count' => 'Usage Count',
            'limit' => 'Limit',
            'period_start' => 'Period Start',
            'period_end' => 'Period End',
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
     * Check if usage limit is reached
     */
    public function isLimitReached(): bool
    {
        if ($this->limit === null || $this->limit === -1) {
            return false; // No limit or unlimited
        }
        return $this->usage_count >= $this->limit;
    }

    /**
     * Get remaining usage
     */
    public function getRemainingUsage(): ?int
    {
        if ($this->limit === null || $this->limit === -1) {
            return null; // No limit or unlimited
        }
        return max(0, $this->limit - $this->usage_count);
    }

    /**
     * Get usage percentage
     */
    public function getUsagePercentage(): ?float
    {
        if ($this->limit === null || $this->limit === -1) {
            return null; // No limit or unlimited
        }
        if ($this->limit === 0) {
            return 100.0; // Limit is 0, so usage is 100%
        }
        return min(100.0, ($this->usage_count / $this->limit) * 100);
    }

    /**
     * Get formatted period start date
     */
    public function getPeriodStartFormatted(): string
    {
        return date('Y-m-d', $this->period_start);
    }

    /**
     * Get formatted period end date
     */
    public function getPeriodEndFormatted(): string
    {
        return date('Y-m-d', $this->period_end);
    }

    /**
     * Get usage summary
     */
    public function getSummary(): array
    {
        return [
            'id' => $this->id,
            'feature' => $this->feature,
            'usage_count' => $this->usage_count,
            'limit' => $this->limit,
            'remaining_usage' => $this->getRemainingUsage(),
            'usage_percentage' => $this->getUsagePercentage(),
            'is_limit_reached' => $this->isLimitReached(),
            'period_start' => $this->period_start,
            'period_end' => $this->period_end,
            'period_start_formatted' => $this->getPeriodStartFormatted(),
            'period_end_formatted' => $this->getPeriodEndFormatted(),
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ];
    }

    /**
     * Increment usage count
     */
    public function incrementUsage(int $amount = 1): bool
    {
        $this->usage_count += $amount;
        return $this->save();
    }

    /**
     * Decrement usage count
     */
    public function decrementUsage(int $amount = 1): bool
    {
        $this->usage_count = max(0, $this->usage_count - $amount);
        return $this->save();
    }

    /**
     * Reset usage count
     */
    public function resetUsage(): bool
    {
        $this->usage_count = 0;
        return $this->save();
    }

    /**
     * Find usage by user, feature, and period
     */
    public static function findByUserFeaturePeriod(int $userId, string $feature, int $periodStart, int $periodEnd): ?self
    {
        return self::find()
            ->where([
                'user_id' => $userId,
                'feature' => $feature,
                'period_start' => $periodStart,
                'period_end' => $periodEnd
            ])
            ->one();
    }

    /**
     * Find or create usage record
     */
    public static function findOrCreate(int $userId, int $subscriptionId, string $feature, int $periodStart, int $periodEnd): self
    {
        $usage = self::findByUserFeaturePeriod($userId, $feature, $periodStart, $periodEnd);

        if (!$usage) {
            $usage = new self();
            $usage->user_id = $userId;
            $usage->subscription_id = $subscriptionId;
            $usage->feature = $feature;
            $usage->usage_count = 0;
            $usage->period_start = $periodStart;
            $usage->period_end = $periodEnd;
            $usage->save();
        }

        return $usage;
    }

    /**
     * Get current usage for user and feature
     */
    public static function getCurrentUsage(int $userId, string $feature): ?self
    {
        $now = time();

        return self::find()
            ->where([
                'user_id' => $userId,
                'feature' => $feature
            ])
            ->andWhere(['<=', 'period_start', $now])
            ->andWhere(['>=', 'period_end', $now])
            ->one();
    }

    /**
     * Get usage history for user and feature
     */
    public static function getUsageHistory(int $userId, string $feature, int $limit = 12): ActiveQuery
    {
        return self::find()
            ->where([
                'user_id' => $userId,
                'feature' => $feature
            ])
            ->orderBy(['period_start' => SORT_DESC])
            ->limit($limit);
    }
}
