<?php

namespace app\components;

use Yii;
use yii\base\ActionFilter;
use yii\web\ForbiddenHttpException;
use yii\web\NotFoundHttpException;
use app\components\SubscriptionAccessControl;

/**
 * Subscription Access Middleware
 * 
 * This middleware checks user subscription status and restricts access
 * to features/modules based on their active subscription plan.
 */
class SubscriptionAccessMiddleware extends ActionFilter
{
    /**
     * @var array List of actions that require subscription access check
     */
    public $subscriptionRequired = [];

    /**
     * @var array List of actions that require specific features
     */
    public $featureRequired = [];

    /**
     * @var array List of actions that require specific modules
     */
    public $moduleRequired = [];

    /**
     * @var array List of actions that require usage limit check
     */
    public $usageLimitRequired = [];

    /**
     * @var string URL to redirect users without subscription
     */
    public $upgradeUrl = '/subscription/plans';

    /**
     * @var string URL to redirect users with expired subscription
     */
    public $expiredUrl = '/subscription/expired';

    /**
     * @var bool Whether to redirect or throw exception on access denied
     */
    public $redirectOnDeny = true;

    /**
     * @var SubscriptionAccessControl
     */
    private $accessControl;

    public function init()
    {
        parent::init();
        $this->accessControl = new SubscriptionAccessControl();
    }

    /**
     * Before action filter
     */
    public function beforeAction($action)
    {
        $actionId = $action->id;
        $controllerId = $action->controller->id;

        // Check if action requires subscription
        if ($this->isSubscriptionRequired($actionId, $controllerId)) {
            $this->checkSubscriptionAccess();
        }

        // Check if action requires specific feature
        if ($this->isFeatureRequired($actionId, $controllerId)) {
            $feature = $this->getRequiredFeature($actionId, $controllerId);
            $this->checkFeatureAccess($feature);
        }

        // Check if action requires specific module
        if ($this->isModuleRequired($actionId, $controllerId)) {
            $module = $this->getRequiredModule($actionId, $controllerId);
            $this->checkModuleAccess($module);
        }

        // Check if action requires usage limit
        if ($this->isUsageLimitRequired($actionId, $controllerId)) {
            $feature = $this->getUsageLimitFeature($actionId, $controllerId);
            $this->checkUsageLimit($feature);
        }

        return parent::beforeAction($action);
    }

    /**
     * Check if subscription is required for this action
     */
    private function isSubscriptionRequired($actionId, $controllerId)
    {
        $key = "{$controllerId}.{$actionId}";
        return in_array($key, $this->subscriptionRequired) || 
               in_array($controllerId, $this->subscriptionRequired) ||
               in_array($actionId, $this->subscriptionRequired);
    }

    /**
     * Check if feature is required for this action
     */
    private function isFeatureRequired($actionId, $controllerId)
    {
        $key = "{$controllerId}.{$actionId}";
        return isset($this->featureRequired[$key]) || 
               isset($this->featureRequired[$controllerId]) ||
               isset($this->featureRequired[$actionId]);
    }

    /**
     * Check if module is required for this action
     */
    private function isModuleRequired($actionId, $controllerId)
    {
        $key = "{$controllerId}.{$actionId}";
        return isset($this->moduleRequired[$key]) || 
               isset($this->moduleRequired[$controllerId]) ||
               isset($this->moduleRequired[$actionId]);
    }

    /**
     * Check if usage limit is required for this action
     */
    private function isUsageLimitRequired($actionId, $controllerId)
    {
        $key = "{$controllerId}.{$actionId}";
        return isset($this->usageLimitRequired[$key]) || 
               isset($this->usageLimitRequired[$controllerId]) ||
               isset($this->usageLimitRequired[$actionId]);
    }

    /**
     * Get required feature for action
     */
    private function getRequiredFeature($actionId, $controllerId)
    {
        $key = "{$controllerId}.{$actionId}";
        return $this->featureRequired[$key] ?? 
               $this->featureRequired[$controllerId] ?? 
               $this->featureRequired[$actionId];
    }

    /**
     * Get required module for action
     */
    private function getRequiredModule($actionId, $controllerId)
    {
        $key = "{$controllerId}.{$actionId}";
        return $this->moduleRequired[$key] ?? 
               $this->moduleRequired[$controllerId] ?? 
               $this->moduleRequired[$actionId];
    }

    /**
     * Get usage limit feature for action
     */
    private function getUsageLimitFeature($actionId, $controllerId)
    {
        $key = "{$controllerId}.{$actionId}";
        return $this->usageLimitRequired[$key] ?? 
               $this->usageLimitRequired[$controllerId] ?? 
               $this->usageLimitRequired[$actionId];
    }

    /**
     * Check subscription access
     */
    private function checkSubscriptionAccess()
    {
        $user = Yii::$app->user->identity;
        if (!$user) {
            $this->handleAccessDenied('User not authenticated');
        }

        if (!$this->accessControl->hasActiveSubscription($user->id)) {
            $this->handleAccessDenied('Active subscription required');
        }

        // Check if subscription is expiring soon
        if ($this->accessControl->isExpiringSoon($user->id)) {
            $this->showExpiringWarning($user);
        }

        // Check if trial is ending soon
        if ($this->accessControl->isTrialEndingSoon($user->id)) {
            $this->showTrialEndingWarning($user);
        }
    }

    /**
     * Check feature access
     */
    private function checkFeatureAccess($feature)
    {
        $user = Yii::$app->user->identity;
        if (!$user) {
            $this->handleAccessDenied('User not authenticated');
        }

        if (!$this->accessControl->canAccessFeature($user->id, $feature)) {
            $this->handleAccessDenied("Feature '{$feature}' requires a higher subscription plan");
        }
    }

    /**
     * Check module access
     */
    private function checkModuleAccess($module)
    {
        $user = Yii::$app->user->identity;
        if (!$user) {
            $this->handleAccessDenied('User not authenticated');
        }

        if (!$this->accessControl->canAccessModule($user->id, $module)) {
            $this->handleAccessDenied("Module '{$module}' requires a higher subscription plan");
        }
    }

    /**
     * Check usage limit
     */
    private function checkUsageLimit($feature)
    {
        $user = Yii::$app->user->identity;
        if (!$user) {
            $this->handleAccessDenied('User not authenticated');
        }

        if ($this->accessControl->hasReachedUsageLimit($user->id, $feature)) {
            $limit = $this->accessControl->getUsageLimit($user->id, $feature);
            $limitText = $limit === -1 ? 'unlimited' : $limit;
            $this->handleAccessDenied("Usage limit reached for '{$feature}'. Limit: {$limitText}");
        }
    }

    /**
     * Handle access denied
     */
    private function handleAccessDenied($message)
    {
        if ($this->redirectOnDeny) {
            Yii::$app->session->setFlash('error', $message . '. Please upgrade your subscription to access this feature.');
            Yii::$app->response->redirect($this->upgradeUrl);
            Yii::$app->end();
        } else {
            throw new ForbiddenHttpException($message . '. Please upgrade your subscription to access this feature.');
        }
    }

    /**
     * Show expiring warning
     */
    private function showExpiringWarning($user)
    {
        $subscription = $this->accessControl->getSubscriptionSummary($user->id);
        $expiryDate = date('Y-m-d', $subscription['expires_at']);
        $daysUntilExpiry = ceil(($subscription['expires_at'] - time()) / (24 * 60 * 60));

        $message = "Your subscription expires on {$expiryDate} ({$daysUntilExpiry} days remaining). ";
        $message .= "Please renew to avoid service interruption.";

        Yii::$app->session->setFlash('warning', $message);
    }

    /**
     * Show trial ending warning
     */
    private function showTrialEndingWarning($user)
    {
        $subscription = $this->accessControl->getSubscriptionSummary($user->id);
        $trialEnd = date('Y-m-d', $subscription['expires_at']);
        $daysUntilTrialEnd = ceil(($subscription['expires_at'] - time()) / (24 * 60 * 60));

        $message = "Your trial ends on {$trialEnd} ({$daysUntilTrialEnd} days remaining). ";
        $message .= "Please upgrade to continue using our services.";

        Yii::$app->session->setFlash('warning', $message);
    }

    /**
     * Get subscription status for current user
     */
    public function getCurrentUserSubscriptionStatus()
    {
        $user = Yii::$app->user->identity;
        if (!$user) {
            return null;
        }

        return $this->accessControl->getSubscriptionStatus($user->id);
    }

    /**
     * Get accessible modules for current user
     */
    public function getCurrentUserAccessibleModules()
    {
        $user = Yii::$app->user->identity;
        if (!$user) {
            return [];
        }

        return $this->accessControl->getAccessibleModules($user->id);
    }

    /**
     * Get accessible features for current user
     */
    public function getCurrentUserAccessibleFeatures()
    {
        $user = Yii::$app->user->identity;
        if (!$user) {
            return [];
        }

        return $this->accessControl->getAccessibleFeatures($user->id);
    }

    /**
     * Get upgrade recommendations for current user
     */
    public function getCurrentUserUpgradeRecommendations()
    {
        $user = Yii::$app->user->identity;
        if (!$user) {
            return null;
        }

        return $this->accessControl->getUpgradeRecommendations($user->id);
    }

    /**
     * Check if current user can access feature
     */
    public function canCurrentUserAccessFeature($feature)
    {
        $user = Yii::$app->user->identity;
        if (!$user) {
            return false;
        }

        return $this->accessControl->canAccessFeature($user->id, $feature);
    }

    /**
     * Check if current user can access module
     */
    public function canCurrentUserAccessModule($module)
    {
        $user = Yii::$app->user->identity;
        if (!$user) {
            return false;
        }

        return $this->accessControl->canAccessModule($user->id, $module);
    }

    /**
     * Check if current user has reached usage limit
     */
    public function hasCurrentUserReachedUsageLimit($feature)
    {
        $user = Yii::$app->user->identity;
        if (!$user) {
            return true;
        }

        return $this->accessControl->hasReachedUsageLimit($user->id, $feature);
    }

    /**
     * Get current user usage info
     */
    public function getCurrentUserUsageInfo($feature)
    {
        $user = Yii::$app->user->identity;
        if (!$user) {
            return null;
        }

        $currentUsage = $this->accessControl->getCurrentUsage($user->id, $feature);
        $limit = $this->accessControl->getUsageLimit($user->id, $feature);
        $remaining = $limit === -1 ? -1 : max(0, $limit - $currentUsage);

        return [
            'current_usage' => $currentUsage,
            'limit' => $limit,
            'remaining' => $remaining,
            'is_unlimited' => $limit === -1,
            'percentage_used' => $limit === -1 ? 0 : ($currentUsage / $limit) * 100
        ];
    }
}
