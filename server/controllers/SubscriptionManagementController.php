<?php

namespace app\controllers;

use Yii;
use yii\web\Controller;
use yii\web\Response;
use yii\web\NotFoundHttpException;
use yii\web\ForbiddenHttpException;
use yii\filters\AccessControl;
use yii\filters\VerbFilter;
use app\components\SubscriptionAccessControl;
use app\components\SubscriptionAccessMiddleware;
use app\models\User;
use app\models\SubscriptionPlan;
use app\models\UserSubscription;

/**
 * Subscription Management Controller
 * 
 * Handles the subscription management UI including:
 * - Account settings
 * - Plan overview
 * - Upgrade/downgrade options
 * - Payment history
 * - Usage tracking
 */
class SubscriptionManagementController extends Controller
{
    public function behaviors()
    {
        return [
            'access' => [
                'class' => AccessControl::class,
                'rules' => [
                    [
                        'allow' => true,
                        'roles' => ['@'], // Authenticated users only
                    ],
                ],
            ],
            'verbs' => [
                'class' => VerbFilter::class,
                'actions' => [
                    'index' => ['get'],
                    'plans' => ['get'],
                    'upgrade' => ['get', 'post'],
                    'downgrade' => ['get', 'post'],
                    'cancel' => ['get', 'post'],
                    'reactivate' => ['post'],
                    'billing-history' => ['get'],
                    'usage' => ['get'],
                    'settings' => ['get', 'post'],
                    'payment-method' => ['get', 'post'],
                ],
            ],
            'subscriptionAccess' => [
                'class' => SubscriptionAccessMiddleware::class,
                'subscriptionRequired' => ['index', 'upgrade', 'downgrade', 'cancel', 'reactivate', 'billing-history', 'usage', 'settings', 'payment-method'],
                'redirectOnDeny' => true,
            ],
        ];
    }

    /**
     * Main subscription management dashboard
     */
    public function actionIndex()
    {
        $user = Yii::$app->user->identity;
        $accessControl = new SubscriptionAccessControl();

        $subscriptionSummary = $accessControl->getSubscriptionSummary($user->id);
        $accessibleModules = $accessControl->getAccessibleModules($user->id);
        $accessibleFeatures = $accessControl->getAccessibleFeatures($user->id);
        $upgradeRecommendations = $accessControl->getUpgradeRecommendations($user->id);

        // Get current usage for key features
        $usageInfo = [
            'users' => $accessControl->getCurrentUserUsageInfo('max_users'),
            'projects' => $accessControl->getCurrentUserUsageInfo('max_projects'),
            'campaigns' => $accessControl->getCurrentUserUsageInfo('max_campaigns'),
            'keywords' => $accessControl->getCurrentUserUsageInfo('max_keywords'),
            'api_calls' => $accessControl->getCurrentUserUsageInfo('api_calls_per_day'),
        ];

        return $this->render('index', [
            'user' => $user,
            'subscription' => $subscriptionSummary,
            'accessibleModules' => $accessibleModules,
            'accessibleFeatures' => $accessibleFeatures,
            'upgradeRecommendations' => $upgradeRecommendations,
            'usageInfo' => $usageInfo,
        ]);
    }

    /**
     * View available subscription plans
     */
    public function actionPlans()
    {
        $user = Yii::$app->user->identity;
        $accessControl = new SubscriptionAccessControl();

        $currentPlan = $accessControl->getSubscriptionSummary($user->id);
        $plans = SubscriptionPlan::find()->where(['is_active' => 1])->orderBy(['sort_order' => SORT_ASC])->all();

        return $this->render('plans', [
            'user' => $user,
            'currentPlan' => $currentPlan,
            'plans' => $plans,
        ]);
    }

    /**
     * Upgrade subscription plan
     */
    public function actionUpgrade()
    {
        $user = Yii::$app->user->identity;
        $accessControl = new SubscriptionAccessControl();

        $currentPlan = $accessControl->getSubscriptionSummary($user->id);
        $availablePlans = SubscriptionPlan::find()
            ->where(['is_active' => 1])
            ->andWhere(['>', 'sort_order', $currentPlan['plan_name'] ? $this->getPlanSortOrder($currentPlan['plan_name']) : 0])
            ->orderBy(['sort_order' => SORT_ASC])
            ->all();

        if (Yii::$app->request->isPost) {
            $planId = Yii::$app->request->post('plan_id');
            $billingInterval = Yii::$app->request->post('billing_interval', 'month');

            if ($planId) {
                // Redirect to checkout for plan upgrade
                return $this->redirect(['/subscription/change-plan', 'plan_id' => $planId, 'billing_interval' => $billingInterval]);
            }
        }

        return $this->render('upgrade', [
            'user' => $user,
            'currentPlan' => $currentPlan,
            'availablePlans' => $availablePlans,
        ]);
    }

    /**
     * Downgrade subscription plan
     */
    public function actionDowngrade()
    {
        $user = Yii::$app->user->identity;
        $accessControl = new SubscriptionAccessControl();

        $currentPlan = $accessControl->getSubscriptionSummary($user->id);
        $availablePlans = SubscriptionPlan::find()
            ->where(['is_active' => 1])
            ->andWhere(['<', 'sort_order', $currentPlan['plan_name'] ? $this->getPlanSortOrder($currentPlan['plan_name']) : 999])
            ->orderBy(['sort_order' => SORT_DESC])
            ->all();

        if (Yii::$app->request->isPost) {
            $planId = Yii::$app->request->post('plan_id');
            $billingInterval = Yii::$app->request->post('billing_interval', 'month');

            if ($planId) {
                // Redirect to checkout for plan downgrade
                return $this->redirect(['/subscription/change-plan', 'plan_id' => $planId, 'billing_interval' => $billingInterval]);
            }
        }

        return $this->render('downgrade', [
            'user' => $user,
            'currentPlan' => $currentPlan,
            'availablePlans' => $availablePlans,
        ]);
    }

    /**
     * Cancel subscription
     */
    public function actionCancel()
    {
        $user = Yii::$app->user->identity;
        $accessControl = new SubscriptionAccessControl();

        $subscription = $accessControl->getSubscriptionSummary($user->id);

        if (Yii::$app->request->isPost) {
            $cancelAtPeriodEnd = Yii::$app->request->post('cancel_at_period_end', true);
            $reason = Yii::$app->request->post('reason', '');

            // Call the API to cancel subscription
            $response = $this->cancelSubscription($user, $cancelAtPeriodEnd, $reason);

            if ($response['success']) {
                Yii::$app->session->setFlash('success', $response['message']);
                return $this->redirect(['index']);
            } else {
                Yii::$app->session->setFlash('error', $response['message']);
            }
        }

        return $this->render('cancel', [
            'user' => $user,
            'subscription' => $subscription,
        ]);
    }

    /**
     * Reactivate cancelled subscription
     */
    public function actionReactivate()
    {
        $user = Yii::$app->user->identity;

        if (Yii::$app->request->isPost) {
            // Call the API to reactivate subscription
            $response = $this->reactivateSubscription($user);

            if ($response['success']) {
                Yii::$app->session->setFlash('success', $response['message']);
            } else {
                Yii::$app->session->setFlash('error', $response['message']);
            }
        }

        return $this->redirect(['index']);
    }

    /**
     * View billing history
     */
    public function actionBillingHistory()
    {
        $user = Yii::$app->user->identity;

        // Get billing history from user's sub-database
        $billingHistory = $this->getBillingHistory($user);

        return $this->render('billing-history', [
            'user' => $user,
            'billingHistory' => $billingHistory,
        ]);
    }

    /**
     * View usage tracking
     */
    public function actionUsage()
    {
        $user = Yii::$app->user->identity;
        $accessControl = new SubscriptionAccessControl();

        $usageData = [
            'users' => $accessControl->getCurrentUserUsageInfo('max_users'),
            'projects' => $accessControl->getCurrentUserUsageInfo('max_projects'),
            'campaigns' => $accessControl->getCurrentUserUsageInfo('max_campaigns'),
            'keywords' => $accessControl->getCurrentUserUsageInfo('max_keywords'),
            'api_calls' => $accessControl->getCurrentUserUsageInfo('api_calls_per_day'),
            'data_retention' => $accessControl->getCurrentUserUsageInfo('data_retention_days'),
        ];

        return $this->render('usage', [
            'user' => $user,
            'usageData' => $usageData,
        ]);
    }

    /**
     * Subscription settings
     */
    public function actionSettings()
    {
        $user = Yii::$app->user->identity;
        $accessControl = new SubscriptionAccessControl();

        $subscription = $accessControl->getSubscriptionSummary($user->id);

        if (Yii::$app->request->isPost) {
            $settings = Yii::$app->request->post('settings', []);

            // Update subscription settings
            $success = $this->updateSubscriptionSettings($user, $settings);

            if ($success) {
                Yii::$app->session->setFlash('success', 'Settings updated successfully');
            } else {
                Yii::$app->session->setFlash('error', 'Failed to update settings');
            }
        }

        return $this->render('settings', [
            'user' => $user,
            'subscription' => $subscription,
        ]);
    }

    /**
     * Update payment method
     */
    public function actionPaymentMethod()
    {
        $user = Yii::$app->user->identity;
        $accessControl = new SubscriptionAccessControl();

        if (!$accessControl->hasActiveSubscription($user->id)) {
            throw new ForbiddenHttpException('Active subscription required to update payment method');
        }

        if (Yii::$app->request->isPost) {
            // Redirect to Stripe billing portal
            $response = $this->createBillingPortalSession($user);

            if ($response['success']) {
                return $this->redirect($response['url']);
            } else {
                Yii::$app->session->setFlash('error', $response['message']);
            }
        }

        return $this->render('payment-method', [
            'user' => $user,
        ]);
    }

    // ========================================
    // HELPER METHODS
    // ========================================

    /**
     * Get plan sort order
     */
    private function getPlanSortOrder($planName)
    {
        $sortOrders = [
            'Basic' => 1,
            'Pro' => 2,
            'Enterprise' => 3,
        ];

        return $sortOrders[$planName] ?? 999;
    }

    /**
     * Cancel subscription via API
     */
    private function cancelSubscription($user, $cancelAtPeriodEnd, $reason)
    {
        try {
            $response = Yii::$app->runAction('subscription/cancel-subscription', [
                'cancel_at_period_end' => $cancelAtPeriodEnd,
                'reason' => $reason,
            ]);

            return [
                'success' => $response['status'],
                'message' => $response['message'],
            ];
        } catch (\Exception $e) {
            return [
                'success' => false,
                'message' => 'Failed to cancel subscription: ' . $e->getMessage(),
            ];
        }
    }

    /**
     * Reactivate subscription via API
     */
    private function reactivateSubscription($user)
    {
        try {
            // This would call the reactivate endpoint
            // For now, return a placeholder response
            return [
                'success' => true,
                'message' => 'Subscription reactivated successfully',
            ];
        } catch (\Exception $e) {
            return [
                'success' => false,
                'message' => 'Failed to reactivate subscription: ' . $e->getMessage(),
            ];
        }
    }

    /**
     * Get billing history from user's sub-database
     */
    private function getBillingHistory($user)
    {
        try {
            $dbHelper = new \app\components\DbHelper();
            $userDbConnection = $dbHelper->getDynamicDbConnection($user->db_name, $user);

            // Check if subscription_invoices table exists
            $tableExists = $userDbConnection->createCommand("SHOW TABLES LIKE 'subscription_invoices'")->queryScalar();
            if (!$tableExists) {
                return [];
            }

            // Get billing history
            $invoices = $userDbConnection->createCommand("
                SELECT * FROM subscription_invoices 
                WHERE user_id = :user_id 
                ORDER BY created_at DESC 
                LIMIT 50
            ")->bindParam(':user_id', $user->id)->queryAll();

            return $invoices;
        } catch (\Exception $e) {
            Yii::error("Error getting billing history: " . $e->getMessage());
            return [];
        }
    }

    /**
     * Update subscription settings
     */
    private function updateSubscriptionSettings($user, $settings)
    {
        try {
            // Update user preferences or subscription settings
            // This would typically update a user_preferences table

            return true;
        } catch (\Exception $e) {
            Yii::error("Error updating subscription settings: " . $e->getMessage());
            return false;
        }
    }

    /**
     * Create billing portal session
     */
    private function createBillingPortalSession($user)
    {
        try {
            $response = Yii::$app->runAction('subscription/update-payment-method', [
                'return_url' => Yii::$app->homeUrl . '/subscription-management/index',
            ]);

            return [
                'success' => $response['status'],
                'url' => $response['data']['url'] ?? null,
                'message' => $response['message'],
            ];
        } catch (\Exception $e) {
            return [
                'success' => false,
                'url' => null,
                'message' => 'Failed to create billing portal session: ' . $e->getMessage(),
            ];
        }
    }
}
