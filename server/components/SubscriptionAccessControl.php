<?php

namespace app\components;

use Yii;
use app\models\User;
use app\models\UserSubscription;
use app\models\SubscriptionPlan;

/**
 * SubscriptionAccessControl Component
 * 
 * Manages all subscription-based access control logic, feature restrictions, 
 * and usage limits based on user's active subscription plan.
 */
class SubscriptionAccessControl extends \yii\base\Component
{
    // Feature constants
    const FEATURE_BASIC_ANALYTICS = 'basic_analytics';
    const FEATURE_ADVANCED_ANALYTICS = 'advanced_analytics';
    const FEATURE_CUSTOM_ANALYTICS = 'custom_analytics';
    const FEATURE_API_ACCESS = 'api_access';
    const FEATURE_WHITE_LABEL = 'white_label';
    const FEATURE_SLA_GUARANTEE = 'sla_guarantee';
    const FEATURE_PRIORITY_SUPPORT = 'priority_support';
    const FEATURE_DEDICATED_SUPPORT = 'dedicated_support';
    const FEATURE_CUSTOM_INTEGRATIONS = 'custom_integrations';

    // Module constants
    const MODULE_ADVERTISING = 'advertising';
    const MODULE_PRODUCT_ANALYTICS = 'product_analytics';
    const MODULE_TARGETING = 'targeting';
    const MODULE_REPORTING = 'reporting';
    const MODULE_DAY_PARTING = 'day_parting';
    const MODULE_RULE_MANAGEMENT = 'rule_management';

    /**
     * Plan access mapping with features, modules, and limits
     */
    private $planAccessMap = [
        'Basic' => [
            'modules' => [
                self::MODULE_ADVERTISING => true,
                self::MODULE_PRODUCT_ANALYTICS => false,
                self::MODULE_TARGETING => false,
                self::MODULE_REPORTING => true,
                self::MODULE_DAY_PARTING => false,
                self::MODULE_RULE_MANAGEMENT => false,
            ],
            'features' => [
                self::FEATURE_BASIC_ANALYTICS => true,
                self::FEATURE_ADVANCED_ANALYTICS => false,
                self::FEATURE_CUSTOM_ANALYTICS => false,
                self::FEATURE_API_ACCESS => false,
                self::FEATURE_WHITE_LABEL => false,
                self::FEATURE_SLA_GUARANTEE => false,
                self::FEATURE_PRIORITY_SUPPORT => false,
                self::FEATURE_DEDICATED_SUPPORT => false,
                self::FEATURE_CUSTOM_INTEGRATIONS => false,
            ],
            'limits' => [
                'max_users' => 3,
                'max_projects' => 10,
                'api_calls_per_day' => 100,
                'data_retention_days' => 30,
                'campaigns_per_account' => 5,
                'ad_groups_per_campaign' => 10,
                'keywords_per_ad_group' => 100,
            ]
        ],
        'Pro' => [
            'modules' => [
                self::MODULE_ADVERTISING => true,
                self::MODULE_PRODUCT_ANALYTICS => true,
                self::MODULE_TARGETING => true,
                self::MODULE_REPORTING => true,
                self::MODULE_DAY_PARTING => true,
                self::MODULE_RULE_MANAGEMENT => true,
            ],
            'features' => [
                self::FEATURE_BASIC_ANALYTICS => true,
                self::FEATURE_ADVANCED_ANALYTICS => true,
                self::FEATURE_CUSTOM_ANALYTICS => false,
                self::FEATURE_API_ACCESS => true,
                self::FEATURE_WHITE_LABEL => false,
                self::FEATURE_SLA_GUARANTEE => false,
                self::FEATURE_PRIORITY_SUPPORT => true,
                self::FEATURE_DEDICATED_SUPPORT => false,
                self::FEATURE_CUSTOM_INTEGRATIONS => false,
            ],
            'limits' => [
                'max_users' => 10,
                'max_projects' => 50,
                'api_calls_per_day' => 1000,
                'data_retention_days' => 90,
                'campaigns_per_account' => 20,
                'ad_groups_per_campaign' => 50,
                'keywords_per_ad_group' => 500,
            ]
        ],
        'Enterprise' => [
            'modules' => [
                self::MODULE_ADVERTISING => true,
                self::MODULE_PRODUCT_ANALYTICS => true,
                self::MODULE_TARGETING => true,
                self::MODULE_REPORTING => true,
                self::MODULE_DAY_PARTING => true,
                self::MODULE_RULE_MANAGEMENT => true,
            ],
            'features' => [
                self::FEATURE_BASIC_ANALYTICS => true,
                self::FEATURE_ADVANCED_ANALYTICS => true,
                self::FEATURE_CUSTOM_ANALYTICS => true,
                self::FEATURE_API_ACCESS => true,
                self::FEATURE_WHITE_LABEL => true,
                self::FEATURE_SLA_GUARANTEE => true,
                self::FEATURE_PRIORITY_SUPPORT => true,
                self::FEATURE_DEDICATED_SUPPORT => true,
                self::FEATURE_CUSTOM_INTEGRATIONS => true,
            ],
            'limits' => [
                'max_users' => -1, // Unlimited
                'max_projects' => -1, // Unlimited
                'api_calls_per_day' => 10000,
                'data_retention_days' => 365,
                'campaigns_per_account' => -1, // Unlimited
                'ad_groups_per_campaign' => -1, // Unlimited
                'keywords_per_ad_group' => -1, // Unlimited
            ]
        ]
    ];

    /**
     * Check if user can access a specific feature
     */
    public function canAccessFeature($userId, $feature)
    {
        $subscription = $this->getUserActiveSubscription($userId);
        if (!$subscription) {
            return false;
        }

        $planName = $subscription['plan_name'] ?? 'Basic';
        return $this->planAccessMap[$planName]['features'][$feature] ?? false;
    }

    /**
     * Check if user can access a specific module
     */
    public function canAccessModule($userId, $module)
    {
        $subscription = $this->getUserActiveSubscription($userId);
        if (!$subscription) {
            return false;
        }

        $planName = $subscription['plan_name'] ?? 'Basic';
        return $this->planAccessMap[$planName]['modules'][$module] ?? false;
    }

    /**
     * Check if user has reached usage limit for a feature
     */
    public function hasReachedUsageLimit($userId, $limitType)
    {
        $subscription = $this->getUserActiveSubscription($userId);
        if (!$subscription) {
            return true; // No subscription = no access
        }

        $planName = $subscription['plan_name'] ?? 'Basic';
        $limit = $this->planAccessMap[$planName]['limits'][$limitType] ?? 0;

        if ($limit === -1) {
            return false; // Unlimited
        }

        $currentUsage = $this->getCurrentUsage($userId, $limitType);
        return $currentUsage >= $limit;
    }

    /**
     * Get current usage for a specific feature
     */
    public function getCurrentUsage($userId, $usageType)
    {
        // This would query the user's sub-database for actual usage
        // For now, return a placeholder value
        return 0;
    }

    /**
     * Get usage limit for user's plan
     */
    public function getUsageLimit($userId, $limitType)
    {
        $subscription = $this->getUserActiveSubscription($userId);
        if (!$subscription) {
            return 0;
        }

        $planName = $subscription['plan_name'] ?? 'Basic';
        return $this->planAccessMap[$planName]['limits'][$limitType] ?? 0;
    }

    /**
     * Require feature access - throws exception if not accessible
     */
    public function requireFeature($userId, $feature)
    {
        if (!$this->canAccessFeature($userId, $feature)) {
            throw new \yii\web\ForbiddenHttpException("Feature '{$feature}' requires a higher subscription plan.");
        }
    }

    /**
     * Require module access - throws exception if not accessible
     */
    public function requireModule($userId, $module)
    {
        if (!$this->canAccessModule($userId, $module)) {
            throw new \yii\web\ForbiddenHttpException("Module '{$module}' requires a higher subscription plan.");
        }
    }

    /**
     * Require usage limit - throws exception if limit reached
     */
    public function requireUsageLimit($userId, $limitType)
    {
        if ($this->hasReachedUsageLimit($userId, $limitType)) {
            throw new \yii\web\ForbiddenHttpException("Usage limit for '{$limitType}' has been reached. Please upgrade your plan.");
        }
    }

    /**
     * Get comprehensive subscription summary for user
     */
    public function getSubscriptionSummary($userId)
    {
        $subscription = $this->getUserActiveSubscription($userId);
        if (!$subscription) {
            return [
                'has_active_plan' => false,
                'plan_name' => null,
                'plan_id' => null,
                'status' => 'no_subscription',
                'current_period_end' => null,
                'trial_end' => null,
                'can_perform_stripe_actions' => false,
                'message' => 'No active subscription found'
            ];
        }

        $planName = $subscription['plan_name'] ?? 'Basic';
        $limits = $this->planAccessMap[$planName]['limits'] ?? [];
        $features = $this->planAccessMap[$planName]['features'] ?? [];
        $modules = $this->planAccessMap[$planName]['modules'] ?? [];

        return [
            'has_active_plan' => true,
            'plan_name' => $planName,
            'plan_id' => $subscription['plan_id'] ?? null,
            'status' => $subscription['status'] ?? 'unknown',
            'current_period_end' => $subscription['current_period_end'] ?? null,
            'trial_end' => $subscription['trial_end'] ?? null,
            'can_perform_stripe_actions' => true,
            'limits' => $limits,
            'features' => $features,
            'modules' => $modules,
            'message' => "Active {$planName} subscription"
        ];
    }

    /**
     * Get accessible modules for user
     */
    public function getAccessibleModules($userId)
    {
        $subscription = $this->getUserActiveSubscription($userId);
        if (!$subscription) {
            return [];
        }

        $planName = $subscription['plan_name'] ?? 'Basic';
        return $this->planAccessMap[$planName]['modules'] ?? [];
    }

    /**
     * Get accessible features for user
     */
    public function getAccessibleFeatures($userId)
    {
        $subscription = $this->getUserActiveSubscription($userId);
        if (!$subscription) {
            return [];
        }

        $planName = $subscription['plan_name'] ?? 'Basic';
        return $this->planAccessMap[$planName]['features'] ?? [];
    }

    /**
     * Get user restrictions and limitations
     */
    public function getUserRestrictions($userId)
    {
        $subscription = $this->getUserActiveSubscription($userId);
        if (!$subscription) {
            return [
                'restricted_modules' => [self::MODULE_ADVERTISING, self::MODULE_PRODUCT_ANALYTICS, self::MODULE_TARGETING, self::MODULE_REPORTING, self::MODULE_DAY_PARTING, self::MODULE_RULE_MANAGEMENT],
                'restricted_features' => [self::FEATURE_BASIC_ANALYTICS, self::FEATURE_ADVANCED_ANALYTICS, self::FEATURE_CUSTOM_ANALYTICS, self::FEATURE_API_ACCESS, self::FEATURE_WHITE_LABEL, self::FEATURE_SLA_GUARANTEE, self::FEATURE_PRIORITY_SUPPORT, self::FEATURE_DEDICATED_SUPPORT, self::FEATURE_CUSTOM_INTEGRATIONS],
                'message' => 'No active subscription - all features restricted'
            ];
        }

        $planName = $subscription['plan_name'] ?? 'Basic';
        $planConfig = $this->planAccessMap[$planName] ?? [];

        $restrictedModules = [];
        $restrictedFeatures = [];

        foreach ($planConfig['modules'] ?? [] as $module => $allowed) {
            if (!$allowed) {
                $restrictedModules[] = $module;
            }
        }

        foreach ($planConfig['features'] ?? [] as $feature => $allowed) {
            if (!$allowed) {
                $restrictedFeatures[] = $feature;
            }
        }

        return [
            'restricted_modules' => $restrictedModules,
            'restricted_features' => $restrictedFeatures,
            'message' => "Some features restricted on {$planName} plan"
        ];
    }

    /**
     * Get upgrade recommendations for user
     */
    public function getUpgradeRecommendations($userId)
    {
        $subscription = $this->getUserActiveSubscription($userId);
        if (!$subscription) {
            return [
                'recommended_plan' => 'Basic',
                'reason' => 'No active subscription',
                'benefits' => ['Access to basic advertising features', 'Basic analytics', 'Email support']
            ];
        }

        $currentPlan = $subscription['plan_name'] ?? 'Basic';

        if ($currentPlan === 'Basic') {
            return [
                'recommended_plan' => 'Pro',
                'reason' => 'Unlock advanced features',
                'benefits' => ['Advanced analytics', 'API access', 'Priority support', 'Day parting', 'Rule management']
            ];
        } elseif ($currentPlan === 'Pro') {
            return [
                'recommended_plan' => 'Enterprise',
                'reason' => 'Unlock enterprise features',
                'benefits' => ['Custom analytics', 'White label', 'SLA guarantee', 'Dedicated support', 'Custom integrations']
            ];
        }

        return [
            'recommended_plan' => null,
            'reason' => 'Already on highest plan',
            'benefits' => []
        ];
    }

    /**
     * Check if user has active subscription
     */
    public function hasActiveSubscription($userId)
    {
        $subscription = $this->getUserActiveSubscription($userId);
        return !empty($subscription);
    }

    /**
     * Check if user is in trial period
     */
    public function isInTrial($userId)
    {
        $subscription = $this->getUserActiveSubscription($userId);
        if (!$subscription) {
            return false;
        }

        $trialEnd = $subscription['trial_end'] ?? null;
        if (!$trialEnd) {
            return false;
        }

        return time() < $trialEnd;
    }

    /**
     * Check if subscription is expiring soon (within 7 days)
     */
    public function isExpiringSoon($userId)
    {
        $subscription = $this->getUserActiveSubscription($userId);
        if (!$subscription) {
            return false;
        }

        $currentPeriodEnd = $subscription['current_period_end'] ?? null;
        if (!$currentPeriodEnd) {
            return false;
        }

        $daysUntilExpiry = ($currentPeriodEnd - time()) / (24 * 60 * 60);
        return $daysUntilExpiry <= 7;
    }

    /**
     * Check if trial is ending soon (within 3 days)
     */
    public function isTrialEndingSoon($userId)
    {
        $subscription = $this->getUserActiveSubscription($userId);
        if (!$subscription) {
            return false;
        }

        $trialEnd = $subscription['trial_end'] ?? null;
        if (!$trialEnd) {
            return false;
        }

        $daysUntilTrialEnd = ($trialEnd - time()) / (24 * 60 * 60);
        return $daysUntilTrialEnd <= 3;
    }

    /**
     * Get subscription status summary
     */
    public function getSubscriptionStatus($userId)
    {
        if (!$this->hasActiveSubscription($userId)) {
            return 'no_subscription';
        }

        if ($this->isInTrial($userId)) {
            if ($this->isTrialEndingSoon($userId)) {
                return 'trial_ending_soon';
            }
            return 'trial';
        }

        if ($this->isExpiringSoon($userId)) {
            return 'expiring_soon';
        }

        return 'active';
    }

    /**
     * Get current user usage info for display
     */
    public function getCurrentUserUsageInfo($limitType)
    {
        $user = Yii::$app->user->identity;
        if (!$user) {
            return ['current' => 0, 'limit' => 0, 'percentage' => 0];
        }

        $current = $this->getCurrentUsage($user->id, $limitType);
        $limit = $this->getUsageLimit($user->id, $limitType);

        if ($limit === -1) {
            return ['current' => $current, 'limit' => 'Unlimited', 'percentage' => 0];
        }

        $percentage = $limit > 0 ? round(($current / $limit) * 100) : 0;

        return [
            'current' => $current,
            'limit' => $limit,
            'percentage' => $percentage
        ];
    }

    /**
     * Get user's active subscription from their sub-database
     */
    private function getUserActiveSubscription($userId)
    {
        try {
            $user = User::findOne($userId);
            if (!$user || !$user->db_name) {
                return null;
            }

            $dbHelper = new \app\components\DbHelper();
            $userDbConnection = $dbHelper->getDynamicDbConnection($user->db_name, $user);

            // Check if user_subscriptions table exists
            $tableExists = $userDbConnection->createCommand("SHOW TABLES LIKE 'user_subscriptions'")->queryScalar();
            if (!$tableExists) {
                return null;
            }

            // Get active subscription
            $subscription = $userDbConnection->createCommand("
                SELECT us.*, sp.name as plan_name 
                FROM user_subscriptions us
                LEFT JOIN subscription_plans sp ON us.plan_id = sp.id
                WHERE us.user_id = :user_id AND us.status IN ('active', 'trialing') 
                ORDER BY us.created_at DESC 
                LIMIT 1
            ")->bindParam(':user_id', $userId)->queryOne();

            return $subscription;
        } catch (\Exception $e) {
            Yii::error("Error getting user subscription: " . $e->getMessage());
            return null;
        }
    }
}
