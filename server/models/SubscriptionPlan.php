<?php

namespace app\models;

use Yii;
use yii\db\ActiveRecord;
use app\components\DbHelper;
use yii\behaviors\TimestampBehavior;

/**
 * This is the model class for table "subscription_plans".
 *
 * @property int $id
 * @property string $name
 * @property string $stripe_price_id
 * @property string $stripe_product_id
 * @property string $description
 * @property float $price_monthly
 * @property float $price_yearly
 * @property string $currency
 * @property string $billing_interval
 * @property int $trial_period_days
 * @property array $features
 * @property int $max_users
 * @property int $max_projects
 * @property boolean $is_active
 * @property int $sort_order
 * @property int $created_at
 * @property int $updated_at
 */
class SubscriptionPlan extends ActiveRecord
{
    const BILLING_INTERVAL_MONTH = 'month';
    const BILLING_INTERVAL_YEAR = 'year';

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return '{{%subscription_plans}}';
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
            [['name', 'stripe_price_id', 'stripe_product_id', 'price_monthly', 'price_yearly', 'currency'], 'required'],
            [['trial_period_days', 'max_users', 'max_projects', 'sort_order', 'created_at', 'updated_at'], 'integer'],
            [['price_monthly', 'price_yearly'], 'number'],
            [['features'], 'safe'],
            [['is_active'], 'boolean'],
            [['name', 'description'], 'string', 'max' => 255],
            [['stripe_price_id', 'stripe_product_id'], 'string', 'max' => 100],
            [['billing_interval'], 'string', 'max' => 20],
            [['currency'], 'string', 'max' => 3],
            [['billing_interval'], 'in', 'range' => [self::BILLING_INTERVAL_MONTH, self::BILLING_INTERVAL_YEAR]],
            [['trial_period_days'], 'default', 'value' => 0],
            [['max_users'], 'default', 'value' => 1],
            [['max_projects'], 'default', 'value' => 5],
            [['is_active'], 'default', 'value' => true],
            [['sort_order'], 'default', 'value' => 0],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'name' => 'Plan Name',
            'stripe_price_id' => 'Stripe Price ID',
            'stripe_product_id' => 'Stripe Product ID',
            'description' => 'Description',
            'price_monthly' => 'Monthly Price',
            'price_yearly' => 'Yearly Price',
            'currency' => 'Currency',
            'billing_interval' => 'Billing Interval',
            'trial_period_days' => 'Trial Period Days',
            'features' => 'Features',
            'max_users' => 'Max Users',
            'max_projects' => 'Max Projects',
            'is_active' => 'Active',
            'sort_order' => 'Sort Order',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }

    /**
     * Get formatted monthly price with currency
     */
    public function getFormattedMonthlyPrice()
    {
        $symbols = [
            'usd' => '$',
            'eur' => '€',
            'gbp' => '£',
        ];

        $symbol = $symbols[strtolower($this->currency)] ?? $this->currency;
        return $symbol . number_format($this->price_monthly, 2);
    }

    /**
     * Get formatted yearly price with currency
     */
    public function getFormattedYearlyPrice()
    {
        $symbols = [
            'usd' => '$',
            'eur' => '€',
            'gbp' => '£',
        ];

        $symbol = $symbols[strtolower($this->currency)] ?? $this->currency;
        return $symbol . number_format($this->price_yearly, 2);
    }

    /**
     * Get billing interval description
     */
    public function getBillingIntervalDescription()
    {
        if ($this->billing_interval === self::BILLING_INTERVAL_MONTH) {
            return 'Monthly';
        }

        if ($this->billing_interval === self::BILLING_INTERVAL_YEAR) {
            return 'Yearly';
        }

        return 'Custom';
    }

    /**
     * Get features as array
     */
    public function getFeaturesArray()
    {
        if (empty($this->features)) {
            return [];
        }

        // If features is already an array, return it directly
        if (is_array($this->features)) {
            return $this->features;
        }

        // If features is a string, decode it
        return json_decode($this->features, true) ?: [];
    }

    /**
     * Check if plan has trial
     */
    public function hasTrial()
    {
        return $this->trial_period_days > 0;
    }

    /**
     * Get active plans ordered by sort order
     */
    public static function getActivePlans()
    {
        return self::find()
            ->where(['is_active' => true])
            ->orderBy(['sort_order' => SORT_ASC, 'price_monthly' => SORT_ASC])
            ->all();
    }

    /**
     * Get plan by Stripe price ID
     */
    public static function findByStripePriceId($priceId)
    {
        // Try to find the plan using the current database connection
        $plan = self::find()->where(['stripe_price_id' => $priceId])->one();

        // If not found and we have a main database connection, try that too
        if (!$plan && Yii::$app->db !== self::getDb()) {
            $plan = self::find()->from('subscription_plans')->where(['stripe_price_id' => $priceId])->one();
        }

        return $plan;
    }

    /**
     * Override the default database connection to use user's sub-database
     */
    public static function getDb()
    {
        // Check if we have logged user data with dynamic database connection
        if (isset(Yii::$app->params['loggedUserData']['userDbConnection'])) {
            $connection = Yii::$app->params['loggedUserData']['userDbConnection'];

            // Make sure it's a valid database connection object
            if ($connection instanceof \yii\db\Connection) {
                return $connection;
            }
        }

        // Fallback to main database
        return Yii::$app->db;
    }
}
