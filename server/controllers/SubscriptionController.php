<?php

namespace app\controllers;

use Yii;
use yii\db\Query;
use yii\web\Controller;
use yii\web\Response;
use yii\web\NotFoundHttpException;
use yii\filters\VerbFilter;
use yii\filters\AccessControl;
use app\models\SubscriptionPlan;
use app\models\User;
use app\components\StripeService;
use app\components\response\ApiResponse;
use app\components\DbHelper;

/**
 * Subscription Controller for handling subscription operations
 */
class SubscriptionController extends Controller
{
    public $enableCsrfValidation = false;

    /**
     * Override beforeAction to bypass authentication for specific routes
     * Note: Global authentication bypass is now handled in config/web.php
     */
    public function beforeAction($action)
    {
        // Global authentication bypass is handled in config/web.php
        // This method is kept for any controller-specific logic if needed in the future
        
        return parent::beforeAction($action);
    }

    /**
     * Configure behaviors for authentication
     * Note: Global authentication is now handled in config/web.php
     */
    public function behaviors()
    {
        $behaviors = parent::behaviors();
        
        // Global authentication is handled in config/web.php
        // This method is kept minimal to avoid conflicts
        
        return $behaviors;
    }
    

    /**
     * Get available subscription plans
     */
    public function actionPlans()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;

        try {
            // First, sync plans from Stripe to local database
            $this->syncPlansFromStripe();

            // Check if subscription_plans table exists
            $db = Yii::$app->db;
            $tableExists = $db->createCommand("SHOW TABLES LIKE 'subscription_plans'")->queryScalar();

            if (!$tableExists) {
                // Table doesn't exist, return empty plans
                return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'No subscription plans found', []);
            }

            $plans = (new \yii\db\Query())
                    ->from('subscription_plans')
                    ->where(['is_active' => true,'description' => ''])
                    // ->andWhere(['!=', 'description', 'development'])
                    ->orderBy(['sort_order' => SORT_ASC])
                    ->all(Yii::$app->db);


            if (empty($plans)) {
                return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'No subscription plans found', []);
            }

            $formattedPlans = [];
            foreach ($plans as $plan) {
                // Since we're using Query() which returns arrays, access fields directly
                // Determine the price based on billing interval
                $billingInterval = $plan['billing_interval'] ?? 'month';
                $price = ($billingInterval === 'year') ? ($plan['price_yearly'] ?? 0) : ($plan['price_monthly'] ?? 0);
                $formattedPrice = '$' . number_format($price, 2);
                
                $formattedPlans[] = [
                    'id' => $plan['id'] ?? 0,
                    'name' => $plan['name'] ?? 'Unknown Plan',
                    'stripe_price_id' => $plan['stripe_price_id'] ?? '',
                    'billing_interval' => $billingInterval,
                    'billing_interval_description' => $this->getBillingIntervalDescription($billingInterval),
                    'price' => $price,
                    'formatted_price' => $formattedPrice,
                    'currency' => $plan['currency'] ?? 'USD',
                    'trial_period_days' => $plan['trial_period_days'] ?? 0,
                    'has_trial' => ($plan['trial_period_days'] ?? 0) > 0,
                    'features' => $this->getFeaturesFromArray($plan['features'] ?? '[]'),
                ];
            }

            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Plans retrieved successfully', $formattedPlans);
        } catch (\Exception $e) {
            Yii::error('Error retrieving subscription plans: ' . $e->getMessage());
            return ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Failed to retrieve plans', [], [], $e);
        }
    }

    /**
     * Safely get a field value from a plan with fallback
     */
    private function getPlanFieldValue($plan, $primaryField, $fallbackField, $defaultValue = null)
    {
        if (property_exists($plan, $primaryField) && $plan->$primaryField !== null) {
            return $plan->$primaryField;
        }

        if (property_exists($plan, $fallbackField) && $plan->$fallbackField !== null) {
            return $plan->$fallbackField;
        }

        return $defaultValue;
    }

    /**
     * Safely call a method on a plan with fallback
     */
    private function getPlanMethodValue($plan, $methodName, $fallbackValue = null)
    {
        if (method_exists($plan, $methodName)) {
            try {
                return $plan->$methodName();
            } catch (\Exception $e) {
                Yii::warning("Error calling {$methodName} on plan {$plan->id}: " . $e->getMessage());
                return $fallbackValue;
            }
        }

        return $fallbackValue;
    }

    /**
     * Create checkout session for subscription
     */
    public function actionCheckout()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;

        try {
            $request = Yii::$app->request;

            // Parse JSON body manually (works even if Content-Type header is wrong)
            $data = json_decode($request->rawBody, true);

            $priceId = $data['price_id'] ?? null;
            $successUrl = $data['success_url'] ?? null;
            $cancelUrl = $data['cancel_url'] ?? null;

            if (!$priceId || !$successUrl || !$cancelUrl) {
                return ApiResponse::getJson(
                    ApiResponse::BAD_REQUEST_CODE,
                    false,
                    'Missing required parameters',
                    [],
                    [
                        'price_id' => 'Stripe price ID is required',
                        'success_url' => 'Success URL is required',
                        'cancel_url' => 'Cancel URL is required'
                    ]
                );
            }

            // Find the plan
            $plan = SubscriptionPlan::findByStripePriceId($priceId);

            Yii::info("Looking for plan with price_id: $priceId");
            Yii::info("Plan found: " . ($plan ? 'Yes' : 'No'));

            if (!$plan) {
                Yii::info("Trying to find plan from main database");
                $plan = SubscriptionPlan::find()
                    ->from('subscription_plans')
                    ->where(['stripe_price_id' => $priceId])
                    ->one();

                Yii::info("Plan found from main database: " . ($plan ? 'Yes' : 'No'));

                if (!$plan) {
                    return ApiResponse::getJson(
                        ApiResponse::BAD_REQUEST_CODE,
                        false,
                        'Invalid price ID',
                        [],
                        ['plan' => 'Plan not found']
                    );
                }
            }

            // Get current user
            $user = Yii::$app->user->identity;
            if (!$user) {
                return ApiResponse::getJson(
                    ApiResponse::UNAUTHORIZED_CODE,
                    false,
                    'User not authenticated'
                );
            }

            // Initialize Stripe service
            $stripeService = new StripeService();

            // Create or get Stripe customer
            $customerId = $user->stripe_id;
            if (!$customerId) {
                $stripeCustomer = $stripeService->createCustomer(
                    $user->email,
                    $user->name,
                    ['user_id' => $user->id]
                );
                $customerId = $stripeCustomer->id;

                // Ensure stripe_id column exists before saving
                $this->ensureStripeIdColumnExists($user);

                // Update user with Stripe customer ID
                $user->stripe_id = $customerId;
                $user->save();
            }

            // Create checkout session
            $trialDays = $this->getPlanFieldValue($plan, 'trial_period_days', 'trial_days', 0);
            $checkoutSession = $stripeService->createCheckoutSession(
                $customerId,
                $priceId,
                $successUrl,
                $cancelUrl,
                $trialDays
            );

            return ApiResponse::getJson(
                ApiResponse::SUCCESS_CODE,
                true,
                'Checkout session created',
                [
                    'session_id'   => $checkoutSession->id,
                    'checkout_url' => $checkoutSession->url,
                    'plan' => [
                        'name'             => $plan->name ?? 'Unknown Plan',
                        'price_monthly'    => '$' . number_format($this->getPlanFieldValue($plan, 'price_monthly', 'price', 0), 2),
                        'price_yearly'     => '$' . number_format($this->getPlanFieldValue($plan, 'price_yearly', 'price', 0), 2),
                        'billing_interval' => $this->getPlanMethodValue($plan, 'getBillingIntervalDescription', 'Monthly'),
                        'trial_period_days' => $trialDays
                    ]
                ]
            );
        } catch (\Exception $e) {
            Yii::error('Error creating checkout session: ' . $e->getMessage());
            return ApiResponse::getJson(
                ApiResponse::ERROR_CODE,
                false,
                'Failed to create checkout session',
                [],
                [],
                $e
            );
        }
    }

    /**
     * Cancel subscription
     */
    public function actionCancel()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;

        try {
            $request = Yii::$app->request;
            $subscriptionId = $request->post('subscription_id');
            $atPeriodEnd = $request->post('at_period_end', true);

            if (!$subscriptionId) {
                return ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Subscription ID is required');
            }

            // Get current user
            $user = Yii::$app->user->identity;
            if (!$user) {
                return ApiResponse::getJson(ApiResponse::UNAUTHORIZED_CODE, false, 'User not authenticated');
            }

            // Initialize Stripe service
            $stripeService = new StripeService();

            // Cancel subscription
            $subscription = $stripeService->cancelSubscription($subscriptionId, $atPeriodEnd);

            $message = $atPeriodEnd
                ? 'Subscription will be cancelled at the end of the current period'
                : 'Subscription cancelled immediately';

            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, $message, [
                'subscription_id' => $subscription->id,
                'status' => $subscription->status,
                'cancel_at_period_end' => $subscription->cancel_at_period_end
            ]);
        } catch (\Exception $e) {
            Yii::error('Error cancelling subscription: ' . $e->getMessage());
            return ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Failed to cancel subscription', [], [], $e);
        }
    }

    /**
     * Handle Stripe webhooks
     */
    public function actionWebhook()
    {
        // Bypass authentication for webhooks (Stripe handles security via signature verification)
        Yii::$app->user->enableSession = false;
        
        // Set response format to raw for Stripe webhooks
        Yii::$app->response->format = Response::FORMAT_RAW;
        
        try {
            // Use php://input for webhook payload (more reliable for webhooks)
            $payload = file_get_contents('php://input');
            $signature = Yii::$app->request->headers->get('Stripe-Signature');
            
            // Debug: Log raw input details
            Yii::info('php://input length: ' . strlen($payload));
            Yii::info('php://input preview: ' . substr($payload, 0, 100) . '...');
            Yii::info('All headers: ' . json_encode(Yii::$app->request->headers->toArray()));

            if (!$payload || !$signature) {
                Yii::error('Missing webhook payload or signature');
                Yii::error('Payload empty: ' . (empty($payload) ? 'Yes' : 'No'));
                Yii::error('Signature empty: ' . (empty($signature) ? 'Yes' : 'No'));
                Yii::$app->response->setStatusCode(400);
                return 'Bad Request';
            }

            // Initialize Stripe service
            $stripeService = new StripeService();

            // Check if webhook secret is configured
            if (empty(Yii::$app->params['stripe']['webhook_secret'])) {
                Yii::error('Webhook secret not configured');
                Yii::error('Available stripe params: ' . json_encode(array_keys(Yii::$app->params['stripe'] ?? [])));
                Yii::$app->response->setStatusCode(500);
                return 'Server Configuration Error';
            }

            // Verify webhook signature
            try {
                $event = $stripeService->verifyWebhookSignature($payload, $signature);
            } catch (\Exception $e) {
                Yii::error('Webhook signature verification failed: ' . $e->getMessage());
                Yii::$app->response->setStatusCode(400);
                return 'Webhook signature verification failed';
            }

            Yii::info('Processing Stripe webhook: ' . $event->type . ' (ID: ' . $event->id . ')');
            Yii::info('Webhook payload preview: ' . substr($payload, 0, 200) . '...');

            // Handle different event types
            try {
                switch ($event->type) {
                    // Checkout events
                    case 'checkout.session.completed':
                        $this->handleCheckoutCompleted($event->data->object);
                        break;
                    case 'checkout.session.expired':
                        $this->handleCheckoutExpired($event->data->object);
                        break;

                // Subscription events
                case 'customer.subscription.created':
                    $this->handleSubscriptionCreated($event->data->object);
                    break;
                case 'customer.subscription.updated':
                    $this->handleSubscriptionUpdated($event->data->object);
                    break;
                case 'customer.subscription.deleted':
                    $this->handleSubscriptionDeleted($event->data->object);
                    break;
                case 'customer.subscription.paused':
                    $this->handleSubscriptionPaused($event->data->object);
                    break;
                case 'customer.subscription.resumed':
                    $this->handleSubscriptionResumed($event->data->object);
                    break;
                case 'customer.subscription.trial_will_end':
                    $this->handleTrialWillEnd($event->data->object);
                    break;

                // Invoice events
                case 'invoice.payment_succeeded':
                    $this->handlePaymentSucceeded($event->data->object);
                    break;
                case 'invoice.payment_failed':
                    $this->handlePaymentFailed($event->data->object);
                    break;
                case 'invoice.payment_action_required':
                    $this->handlePaymentActionRequired($event->data->object);
                    break;
                case 'invoice.finalized':
                    $this->handleInvoiceFinalized($event->data->object);
                    break;
                case 'invoice.upcoming':
                    $this->handleInvoiceUpcoming($event->data->object);
                    break;

                // Customer events
                case 'customer.created':
                    $this->handleCustomerCreated($event->data->object);
                    break;
                case 'customer.updated':
                    $this->handleCustomerUpdated($event->data->object);
                    break;
                case 'customer.deleted':
                    $this->handleCustomerDeleted($event->data->object);
                    break;

                // Payment method events
                case 'payment_method.attached':
                    $this->handlePaymentMethodAttached($event->data->object);
                    break;
                case 'payment_method.detached':
                    $this->handlePaymentMethodDetached($event->data->object);
                    break;
                case 'payment_method.updated':
                    $this->handlePaymentMethodUpdated($event->data->object);
                    break;

                // Default case for unhandled events
                default:
                    Yii::info('Unhandled webhook event: ' . $event->type . ' (ID: ' . $event->id . ')');
                    break;
            }
            } catch (\Exception $e) {
                Yii::error('Error processing webhook event: ' . $e->getMessage() . ' for event: ' . $event->type);
                Yii::error('Stack trace: ' . $e->getTraceAsString());
            }

            Yii::info('Webhook processed successfully: ' . $event->type);
            Yii::$app->response->setStatusCode(200);
            return 'OK';
        } catch (\Exception $e) {
            Yii::error('Webhook error: ' . $e->getMessage() . ' for event: ' . ($event->type ?? 'unknown'));
            Yii::$app->response->setStatusCode(400);
            return 'Bad Request';
        }
    }

    /**
     * Change user's subscription plan
     */
    public function actionChangePlan()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;

        try {
            $request = Yii::$app->request;

            // Debug: Log all request data
            Yii::info("Starting actionChangePlan");
            Yii::info("Request method: " . $request->method);
            Yii::info("Request body: " . $request->rawBody);
            Yii::info("POST data: " . json_encode($request->post()));
            Yii::info("GET data: " . json_encode($request->get()));

            // Handle both JSON and form data
            $newPlanId = null;
            $customerId = null;
            $billingInterval = 'month';
            $prorate = true;

            // Try to get data from JSON body first
            if ($request->rawBody) {
                $jsonData = json_decode($request->rawBody, true);
                if ($jsonData) {
                    $newPlanId = $jsonData['new_plan_id'] ?? null;
                    $customerId = $jsonData['customer_id'] ?? null;
                    $billingInterval = $jsonData['billing_interval'] ?? 'month';
                    $prorate = $jsonData['prorate'] ?? true;
                    Yii::info("Data extracted from JSON: " . json_encode($jsonData));
                }
            }

            // Fallback to POST data if JSON parsing failed
            if (!$newPlanId) {
                $newPlanId = $request->post('new_plan_id');
                $customerId = $request->post('customer_id');
                $billingInterval = $request->post('billing_interval', 'month');
                $prorate = $request->post('prorate', true);
                Yii::info("Data extracted from POST: " . json_encode($request->post()));
            }

            Yii::info("Final extracted new_plan_id: " . ($newPlanId ?: 'NULL'));
            Yii::info("Final extracted customer_id: " . ($customerId ?: 'NULL'));

            // Validate required parameters
            if (!$newPlanId) {
                return ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'New plan ID is required', []);
            }

            // Get current user
            $user = $this->getCurrentUser();
            if (!$user) {
                return ApiResponse::getJson(ApiResponse::UNAUTHORIZED_CODE, false, 'User not authenticated', []);
            }

            // Check if user has an active subscription in Stripe
            if (!$user->stripe_id) {
                return ApiResponse::getJson(
                    ApiResponse::BAD_REQUEST_CODE,
                    false,
                    'No Stripe customer found. Please select a plan first using the select-plan endpoint.',
                    ['next_step' => 'select-plan']
                );
            }

            $stripeService = new StripeService();
            $stripeSubscriptions = $stripeService->getCustomerSubscriptions($user->stripe_id);

            $activeSubscription = null;
            foreach ($stripeSubscriptions as $subscription) {
                if (in_array($subscription->status, ['active', 'trialing'])) {
                    $activeSubscription = $subscription;
                    break;
                }
            }

            if (!$activeSubscription) {
                return ApiResponse::getJson(
                    ApiResponse::BAD_REQUEST_CODE,
                    false,
                    'No active subscription found. Please select a plan first using the select-plan endpoint.',
                    ['next_step' => 'select-plan']
                );
            }

            // Get plan details from local subscription_plans table
            $newPlan = (new \yii\db\Query())
                ->from('subscription_plans')
                ->where(['stripe_price_id' => $newPlanId])
                ->one();

            if (!$newPlan) {
                return ApiResponse::getJson(
                    ApiResponse::BAD_REQUEST_CODE,
                    false,
                    'New plan not found. Please check the plan ID.',
                    []
                );
            }

            // Update the subscription in Stripe
            try {
                $updatedSubscription = $stripeService->updateSubscription(
                    $activeSubscription->id,
                    [
                        'items' => [
                            [
                                'id' => $activeSubscription->items->data[0]->id,
                                'price' => $newPlanId,
                            ],
                        ],
                        'proration_behavior' => $prorate ? 'create_prorations' : 'none',
                    ]
                );

                if ($updatedSubscription) {
                    // Save updated subscription data to local database
                    $this->saveSubscriptionToDatabase($updatedSubscription, $user, $newPlanId);

                    Yii::info("Plan changed successfully for user: " . $user->id . " from " . $activeSubscription->items->data[0]->price->id . " to " . $newPlanId);

                    return ApiResponse::getJson(
                        ApiResponse::SUCCESS_CODE,
                        true,
                        'Plan changed successfully',
                        [
                            'subscription_id' => $updatedSubscription->id,
                            'old_plan_id' => $activeSubscription->items->data[0]->price->id,
                            'new_plan_id' => $newPlanId,
                            'plan_name' => $newPlan['name'],
                            'billing_interval' => $billingInterval,
                            'prorate' => $prorate,
                            'status' => $updatedSubscription->status,
                            'current_period_start' => $updatedSubscription->current_period_start,
                            'current_period_end' => $updatedSubscription->current_period_end,
                            'note' => 'Trial periods cannot be added to existing subscriptions. Only plan changes are applied.'
                        ]
                    );
                } else {
                    return ApiResponse::getJson(
                        ApiResponse::ERROR_CODE,
                        false,
                        'Failed to update subscription in Stripe. Please try again.',
                        []
                    );
                }
            } catch (\Exception $stripeError) {
                Yii::error("Stripe error updating subscription: " . $stripeError->getMessage());
                return ApiResponse::getJson(
                    ApiResponse::ERROR_CODE,
                    false,
                    'Failed to update subscription in Stripe: ' . $stripeError->getMessage(),
                    []
                );
            }
        } catch (\Exception $e) {
            Yii::error('Error in actionChangePlan: ' . $e->getMessage());
            Yii::error('Stack trace: ' . $e->getTraceAsString());

            return ApiResponse::getJson(
                ApiResponse::ERROR_CODE,
                false,
                'Failed to process plan change',
                [],
                [],
                $e
            );
        }
    }

    /**
     * Reactivate a cancelled subscription
     */
    public function actionReactivate()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;

        try {
            $request = Yii::$app->request;

            // Debug: Log all request data
            Yii::info("Starting actionReactivate");
            Yii::info("Request method: " . $request->method);
            Yii::info("Request body: " . $request->rawBody);
            Yii::info("POST data: " . json_encode($request->post()));
            Yii::info("GET data: " . json_encode($request->get()));

            // Handle both JSON and form data
            $subscriptionId = null;
            $newPlanId = null;
            $billingInterval = 'month';

            // Try to get data from JSON body first
            if ($request->rawBody) {
                $jsonData = json_decode($request->rawBody, true);
                if ($jsonData) {
                    $subscriptionId = $jsonData['subscription_id'] ?? null;
                    $newPlanId = $jsonData['plan_id'] ?? null;
                    $billingInterval = $jsonData['billing_interval'] ?? 'month';
                    Yii::info("Data extracted from JSON: " . json_encode($jsonData));
                }
            }

            // Fallback to POST data if JSON parsing failed
            if (!$subscriptionId) {
                $subscriptionId = $request->post('subscription_id');
                $newPlanId = $request->post('plan_id');
                $billingInterval = $request->post('billing_interval', 'month');
                Yii::info("Data extracted from POST: " . json_encode($request->post()));
            }

            Yii::info("Final extracted subscription_id: " . ($subscriptionId ?: 'NULL'));
            Yii::info("Final extracted plan_id: " . ($newPlanId ?: 'NULL'));

            // Validate required parameters
            if (!$subscriptionId) {
                return ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Subscription ID is required', []);
            }

            // Get current user
            $user = $this->getCurrentUser();
            if (!$user) {
                return ApiResponse::getJson(ApiResponse::UNAUTHORIZED_CODE, false, 'User not authenticated', []);
            }

            // Check if user has a Stripe customer ID
            if (!$user->stripe_id) {
                return ApiResponse::getJson(
                    ApiResponse::BAD_REQUEST_CODE,
                    false,
                    'No Stripe customer found. Please select a plan first using the select-plan endpoint.',
                    ['next_step' => 'select-plan']
                );
            }

            // Verify the subscription belongs to the current user
            $stripeService = new StripeService();
            $subscription = $stripeService->getSubscription($subscriptionId);

            if (!$subscription) {
                return ApiResponse::getJson(
                    ApiResponse::BAD_REQUEST_CODE,
                    false,
                    'Subscription not found or access denied.',
                    []
                );
            }

            if ($subscription->customer !== $user->stripe_id) {
                return ApiResponse::getJson(
                    ApiResponse::BAD_REQUEST_CODE,
                    false,
                    'Access denied. This subscription does not belong to the current user.',
                    []
                );
            }

            // Check if subscription can be reactivated
            if (!in_array($subscription->status, ['canceled', 'unpaid', 'past_due'])) {
                return ApiResponse::getJson(
                    ApiResponse::BAD_REQUEST_CODE,
                    false,
                    'Subscription cannot be reactivated. Current status: ' . $subscription->status,
                    ['current_status' => $subscription->status]
                );
            }

            // Reactivate the subscription in Stripe
            try {
                $reactivatedSubscription = null;

                if ($newPlanId) {
                    // Reactivate with a new plan (change plan during reactivation)
                    Yii::info("Reactivating subscription with new plan: " . $newPlanId);

                    // First, reactivate the subscription
                    $reactivatedSubscription = $stripeService->reactivateSubscription($subscriptionId);

                    if ($reactivatedSubscription) {
                        // Then change the plan
                        $updatedSubscription = $stripeService->updateSubscription(
                            $reactivatedSubscription->id,
                            [
                                'items' => [
                                    [
                                        'id' => $reactivatedSubscription->items->data[0]->id,
                                        'price' => $newPlanId,
                                    ],
                                ],
                                'proration_behavior' => 'create_prorations',
                            ]
                        );

                        if ($updatedSubscription) {
                            $reactivatedSubscription = $updatedSubscription;
                        }
                    }
                } else {
                    // Simple reactivation without plan change
                    Yii::info("Reactivating subscription without plan change");
                    $reactivatedSubscription = $stripeService->reactivateSubscription($subscriptionId);
                }

                if ($reactivatedSubscription) {
                    // Get plan ID from the subscription for database update
                    $planId = $reactivatedSubscription->items->data[0]->price->id ?? null;

                    if ($planId) {
                        // Save reactivated subscription data to local database
                        $this->saveSubscriptionToDatabase($reactivatedSubscription, $user, $planId);
                    }

                    Yii::info("Subscription reactivated successfully for user: " . $user->id . " with subscription ID: " . $subscriptionId);

                    $message = $newPlanId
                        ? "Subscription reactivated successfully with new plan."
                        : "Subscription reactivated successfully.";

                    return ApiResponse::getJson(
                        ApiResponse::SUCCESS_CODE,
                        true,
                        $message,
                        [
                            'subscription_id' => $reactivatedSubscription->id,
                            'status' => $reactivatedSubscription->status,
                            'current_period_start' => $reactivatedSubscription->current_period_start,
                            'current_period_end' => $reactivatedSubscription->current_period_end,
                            'cancel_at_period_end' => $reactivatedSubscription->cancel_at_period_end,
                            'canceled_at' => $reactivatedSubscription->canceled_at,
                            'plan_id' => $planId,
                            'new_plan_id' => $newPlanId,
                            'billing_interval' => $billingInterval,
                            'reactivation_date' => time(),
                            'message' => 'Your subscription has been successfully reactivated and will continue from the current period.'
                        ]
                    );
                } else {
                    return ApiResponse::getJson(
                        ApiResponse::ERROR_CODE,
                        false,
                        'Failed to reactivate subscription in Stripe. Please try again.',
                        []
                    );
                }
            } catch (\Exception $stripeError) {
                Yii::error("Stripe error reactivating subscription: " . $stripeError->getMessage());
                return ApiResponse::getJson(
                    ApiResponse::ERROR_CODE,
                    false,
                    'Failed to reactivate subscription in Stripe: ' . $stripeError->getMessage(),
                    []
                );
            }
        } catch (\Exception $e) {
            Yii::error('Error in actionReactivate: ' . $e->getMessage());
            Yii::error('Stack trace: ' . $e->getTraceAsString());

            return ApiResponse::getJson(
                ApiResponse::ERROR_CODE,
                false,
                'Failed to reactivate subscription',
                [],
                [],
                $e
            );
        }
    }

    /**
     * Get detailed subscription information
     */
    public function actionDetails()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;

        try {
            $request = Yii::$app->request;
            $subscriptionId = $request->get('subscription_id');

            if (!$subscriptionId) {
                return ApiResponse::getJson(false, 'Subscription ID is required', 400);
            }

            // Get current user
            $user = $this->getCurrentUser();
            if (!$user) {
                return ApiResponse::getJson(false, 'User not authenticated', 401);
            }

            // Get detailed subscription information from Stripe
            $stripeService = new StripeService();
            $subscription = $stripeService->getSubscriptionWithDetails($subscriptionId);

            // Format subscription details
            $subscriptionData = [
                'id' => $subscription->id,
                'status' => $subscription->status,
                'current_period_start' => $subscription->current_period_start,
                'current_period_end' => $subscription->current_period_end,
                'cancel_at_period_end' => $subscription->cancel_at_period_end,
                'canceled_at' => $subscription->canceled_at,
                'created' => $subscription->created,
                'customer' => [
                    'id' => $subscription->customer->id,
                    'email' => $subscription->customer->email,
                    'name' => $subscription->customer->name,
                ],
                'plan' => [
                    'price_id' => $subscription->items->data[0]->price->id,
                    'product_id' => $subscription->items->data[0]->price->product,
                    'interval' => $subscription->items->data[0]->price->recurring->interval,
                ],
            ];

            return ApiResponse::getJson(true, 'Subscription details retrieved successfully', 200, $subscriptionData);
        } catch (\Exception $e) {
            Yii::error("Failed to get subscription details: " . $e->getMessage());
            return ApiResponse::getJson(false, 'Failed to get subscription details: ' . $e->getMessage(), 500);
        }
    }

    /**
     * Get current user from JWT token
     */
    private function getCurrentUser()
    {
        try {
            // Get user data from JWT token
            $userData = Yii::$app->jwtService->getUserData();

            Yii::info("JWT User Data: " . json_encode($userData));

            if (!$userData) {
                Yii::warning("No user data or UID in JWT token");
                return null;
            }

            // Find user by ID
            $user = User::findOne($userData->id);

            if (!$user) {
                Yii::warning("User not found for UID: " . $userData->id);
                return null;
            }

            Yii::info("User found: " . $user->id . " - " . $user->email);
            return $user;
        } catch (\Exception $e) {
            Yii::error("Error getting current user: " . $e->getMessage());
            return null;
        }
    }

    /**
     * Step 1: Check User Subscription Plan
     * 
     * Purpose: Before performing any Stripe-related action, check if the current 
     * logged-in user already has an active subscription plan.
     * 
     * Logic:
     * - Get current authenticated user
     * - Fetch the user's subscription details from the database
     * - If subscription exists and is active: Allow Stripe-related actions
     * - If no active subscription: User must select plan and complete payment
     */
    public function actionCurrentSubscription()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;

        try {
            Yii::info("Starting actionCurrentSubscription - Step 1: Check User Subscription Plan");

            // Get current user
            $user = $this->getCurrentUser();
            Yii::info("User object: " . ($user ? "Found" : "Not found"));

            if (!$user) {
                Yii::warning("User not authenticated in actionCurrentSubscription");
                return ApiResponse::getJson(ApiResponse::UNAUTHORIZED_CODE, false, 'User not authenticated');
            }

            // First, try to get subscription from local database
            $localSubscription = $this->getUserActiveSubscription($user);
            if ($localSubscription) {
                Yii::info("Found local subscription: " . json_encode($localSubscription));
                
                // Get user data similar to actionSwitchUser
                $userData = $this->getUserDataForResponse($user);
                
                // Format the response with local database data
                $subscriptionData = [
                    'has_active_plan' => true,
                    'subscription_id' => $localSubscription['stripe_subscription_id'],
                    'plan_id' => $localSubscription['stripe_price_id'],
                    'plan_name' => $localSubscription['plan_name'],
                    'status' => $localSubscription['status'],
                    'amount' => $localSubscription['amount'],
                    'currency' => $localSubscription['currency'],
                    'billing_interval' => $localSubscription['billing_interval'],
                    'current_period_start' => $localSubscription['current_period_start'],
                    'current_period_end' => $localSubscription['current_period_end'],
                    'next_billing_date' => date('Y-m-d', $localSubscription['current_period_end']),
                    'cancel_at_period_end' => $localSubscription['cancel_at_period_end'],
                    'canceled_at' => $localSubscription['canceled_at'],
                    'created_at' => $localSubscription['created_at'],
                    'updated_at' => $localSubscription['updated_at'],
                    'data_source' => 'local_database',
                    'can_perform_stripe_actions' => true,
                    'user_data' => $userData
                ];

                return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Active subscription found in local database', $subscriptionData);
            }

            Yii::info("No local subscription found, checking Stripe...");

            // Get user data for response
            $userData = $this->getUserDataForResponse($user);

            $stripeService = new StripeService();
            $stripeCustomer = null;

            // Check if user has a stripe_id
            if (!$user->stripe_id) {
                Yii::info("User has no stripe_id, creating new Stripe customer");

                try {
                    // Create new Stripe customer
                    $stripeCustomer = $stripeService->createCustomer(
                        $user->email,
                        $user->name ?? 'User',
                        [
                            'user_id' => (string)$user->id,
                            'db_name' => $user->db_name ?? 'main',
                            'created_via' => 'subscription_check'
                        ]
                    );

                    if ($stripeCustomer && $stripeCustomer->id) {
                        // Ensure stripe_id column exists in users table
                        $this->ensureStripeIdColumnExists($user);

                        // Save stripe_id to user table
                        $user->stripe_id = $stripeCustomer->id;
                        if ($user->save()) {
                            Yii::info("Created and saved Stripe customer ID: " . $stripeCustomer->id . " for user: " . $user->id);
                        } else {
                            Yii::error("Failed to save stripe_id to user table: " . json_encode($user->errors));
                            // Continue anyway, the customer was created in Stripe
                        }
                    } else {
                        Yii::error("Failed to create Stripe customer for user: " . $user->id);
                        return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User has no active subscription', [
                            'has_active_plan' => false,
                            'plan_id' => null,
                            'plan_name' => null,
                            'next_billing_date' => null,
                            'can_perform_stripe_actions' => false,
                            'message' => 'Failed to create Stripe customer. Please try again later.',
                            'user_data' => $userData
                        ]);
                    }
                } catch (\Exception $e) {
                    Yii::error("Error creating Stripe customer: " . $e->getMessage());
                    return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User has no active subscription', [
                        'has_active_plan' => false,
                        'plan_id' => null,
                        'plan_name' => null,
                        'next_billing_date' => null,
                        'can_perform_stripe_actions' => false,
                                                    'message' => 'Failed to create Stripe customer. Please try again later.',
                            'user_data' => $userData
                        ]);
                }
            } else {
                // User has stripe_id, try to get existing customer
                try {
                    $stripeCustomer = $stripeService->getCustomer($user->stripe_id);
                } catch (\Exception $e) {
                    Yii::warning("Failed to retrieve existing Stripe customer: " . $e->getMessage());

                    // Try to create a new customer if the existing one is invalid
                    try {
                        Yii::info("Attempting to create new Stripe customer for user: " . $user->id);
                        $stripeCustomer = $stripeService->createCustomer(
                            $user->email,
                            $user->name ?? 'User',
                            [
                                'user_id' => (string)$user->id,
                                'db_name' => $user->db_name ?? 'main',
                                'created_via' => 'subscription_check_recovery'
                            ]
                        );

                        if ($stripeCustomer && $stripeCustomer->id) {
                            // Update user's stripe_id
                            $user->stripe_id = $stripeCustomer->id;
                            if ($user->save()) {
                                Yii::info("Updated user stripe_id to: " . $stripeCustomer->id);
                            }
                        }
                    } catch (\Exception $createError) {
                        Yii::error("Failed to create replacement Stripe customer: " . $createError->getMessage());
                        return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User has no active subscription', [
                            'has_active_plan' => false,
                            'plan_id' => null,
                            'plan_name' => null,
                            'next_billing_date' => null,
                            'can_perform_stripe_actions' => false,
                            'message' => 'Failed to retrieve or create Stripe customer. Please contact support.',
                            'user_data' => $userData
                        ]);
                    }
                }
            }

            if (!$stripeCustomer) {
                return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User has no active subscription', [
                    'has_active_plan' => false,
                    'plan_id' => null,
                    'plan_name' => null,
                    'next_billing_date' => null,
                    'can_perform_stripe_actions' => false,
                    'message' => 'Stripe customer not found. Please contact support.',
                    'user_data' => $userData
                ]);
            }

            // Get active subscriptions from Stripe
            $stripeSubscriptions = $stripeService->getCustomerSubscriptions($stripeCustomer->id);

            if (empty($stripeSubscriptions)) {
                return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User has no active subscription', [
                    'has_active_plan' => false,
                    'plan_id' => null,
                    'plan_name' => null,
                    'next_billing_date' => null,
                    'can_perform_stripe_actions' => false,
                    'message' => 'No active subscriptions found in Stripe. Please select a plan first.',
                    'stripe_customer_created' => $user->stripe_id ? true : false,
                    'stripe_customer_id' => $stripeCustomer->id,
                    'user_data' => $userData
                ]);
            }

            // Find the most recent active subscription
            $activeSubscription = null;
            foreach ($stripeSubscriptions as $subscription) {
                if (in_array($subscription->status, ['active', 'trialing'])) {
                    if (!$activeSubscription || $subscription->created > $activeSubscription->created) {
                        $activeSubscription = $subscription;
                    }
                }
            }

            if (!$activeSubscription) {
                return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User has no active subscription', [
                    'has_active_plan' => false,
                    'plan_id' => null,
                    'plan_name' => null,
                    'next_billing_date' => null,
                    'can_perform_stripe_actions' => false,
                    'message' => 'No active subscriptions found. Please select a plan first.',
                    'stripe_customer_created' => $user->stripe_id ? true : false,
                    'stripe_customer_id' => $stripeCustomer->id,
                    'user_data' => $userData
                ]);
            }

            // Get plan details from Stripe
            $stripePrice = $stripeService->getPrice($activeSubscription->items->data[0]->price->id);
            $stripeProduct = $stripeService->getProduct($stripePrice->product);

            if (!$stripePrice || !$stripeProduct) {
                return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User has no active subscription', [
                    'has_active_plan' => false,
                    'plan_id' => null,
                    'plan_name' => null,
                    'next_billing_date' => null,
                    'can_perform_stripe_actions' => false,
                    'message' => 'Plan details not found in Stripe. Please contact support.',
                    'stripe_customer_created' => $user->stripe_id ? true : false,
                    'stripe_customer_id' => $stripeCustomer->id,
                    'user_data' => $userData
                ]);
            }

            // Calculate next billing date
            $nextBillingDate = null;
            if ($activeSubscription->current_period_end) {
                $nextBillingDate = date('Y-m-d', $activeSubscription->current_period_end);
            }

            // Case 1: User has an active plan
            $subscriptionData = [
                'has_active_plan' => true,
                'plan_id' => $stripePrice->id,
                'plan_name' => $stripeProduct->name,
                'next_billing_date' => $nextBillingDate,
                'can_perform_stripe_actions' => true,
                'subscription_details' => [
                    'id' => $activeSubscription->id,
                    'stripe_subscription_id' => $activeSubscription->id,
                    'status' => $activeSubscription->status,
                    'current_period_start' => $activeSubscription->current_period_start,
                    'current_period_end' => $activeSubscription->current_period_end,
                    'trial_start' => $activeSubscription->trial_start,
                    'trial_end' => $activeSubscription->trial_end,
                    'canceled_at' => $activeSubscription->canceled_at,
                    'cancel_at_period_end' => $activeSubscription->cancel_at_period_end,
                    'billing_interval' => $stripePrice->recurring->interval,
                    'amount' => $stripePrice->unit_amount / 100, // Convert from cents
                    'currency' => $stripePrice->currency,
                    'plan' => [
                        'id' => $stripeProduct->id,
                        'name' => $stripeProduct->name,
                        'stripe_price_id' => $stripePrice->id,
                        'billing_interval' => $stripePrice->recurring->interval,
                        'price_monthly' => $stripePrice->recurring->interval === 'month' ? ($stripePrice->unit_amount / 100) : null,
                        'price_yearly' => $stripePrice->recurring->interval === 'year' ? ($stripePrice->unit_amount / 100) : null,
                        'currency' => $stripePrice->currency,
                        'trial_period_days' => $activeSubscription->trial_end ? (($activeSubscription->trial_end - $activeSubscription->trial_start) / 86400) : 0,
                        'features' => $stripeProduct->metadata->features ?? [],
                    ],
                    'stripe_customer' => [
                        'id' => $stripeCustomer->id,
                        'email' => $stripeCustomer->email,
                        'name' => $stripeCustomer->name,
                        'created' => $stripeCustomer->created,
                    ]
                ],
                'stripe_customer_created' => $user->stripe_id ? true : false
            ];

            Yii::info("User has active subscription from Stripe: " . $stripeProduct->name);
            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Current subscription details retrieved successfully from Stripe', $subscriptionData);
        } catch (\Exception $e) {
            Yii::error("Failed to get current subscription from Stripe: " . $e->getMessage());
            return ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Failed to get current subscription from Stripe', [], [], $e);
        }
    }

    /**
     * Get upcoming invoice for subscription
     */
    public function actionUpcomingInvoice()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;
       
        try {
            
            $request = Yii::$app->request;
            $subscriptionId = $request->get('subscription_id');
            $couponId = $request->get('coupon_id');

            if (!$subscriptionId) {
                return ApiResponse::getJson(false, 'Subscription ID is required', 400);
            }

            // Get current user
            $user = $this->getCurrentUser();
            if (!$user) {
                return ApiResponse::getJson(false, 'User not authenticated', 401);
            }

            // Get upcoming invoice from Stripe
            $stripeService = new StripeService();
            $invoice = $stripeService->getUpcomingInvoice($subscriptionId, $couponId);

            // Format invoice details
            $invoiceData = [
                'id' => $invoice->id,
                'amount_due' => $invoice->amount_due / 100,
                'amount_paid' => $invoice->amount_paid / 100,
                'currency' => $invoice->currency,
                'status' => $invoice->status,
                'created' => $invoice->created,
                'due_date' => $invoice->due_date,
                'lines' => [],
            ];

            // Add line items
            foreach ($invoice->lines->data as $line) {
                $invoiceData['lines'][] = [
                    'description' => $line->description,
                    'amount' => $line->amount / 100,
                    'currency' => $line->currency,
                    'quantity' => $line->quantity,
                    'period' => [
                        'start' => $line->period->start,
                        'end' => $line->period->end,
                    ],
                ];
            }

            return ApiResponse::getJson(true, 'Upcoming invoice retrieved successfully', 200, $invoiceData);
        } catch (\Exception $e) {
            Yii::error("Failed to get upcoming invoice: " . $e->getMessage());
            return ApiResponse::getJson(false, 'Failed to get upcoming invoice: ' . $e->getMessage(), 500);
        }
    }

    /**
     * Handle subscription created event
     */
    private function handleSubscriptionCreated($subscription)
    {
        Yii::info('Subscription created: ' . $subscription->id);

        try {
            $customerId = $subscription->customer;
            $status = $subscription->status;
            $planId = $subscription->items->data[0]->price->id ?? 'unknown';
            $trialEnd = $subscription->trial_end;

            Yii::info("New subscription created: {$subscription->id}, customer: {$customerId}, status: {$status}, plan: {$planId}");

            // Update user's stripe_id if not already set
            $this->updateUserStripeId($customerId, $subscription->id);

            // Get user details
            $user = $this->getUserByStripeCustomerId($customerId);
            if (!$user) {
                Yii::error("User not found for customer ID: {$customerId}");
                return;
            }

            // Save subscription to database
            $this->saveSubscriptionToDatabase($subscription, $user, $planId);

            // Update user's stripe_status in main users table
            $mappedStatus = $this->mapStripeStatus($subscription->status);
            Yii::info("Updating user {$user->id} stripe_status from '{$subscription->status}' to '{$mappedStatus}'");
            
            $result = Yii::$app->db->createCommand()
                ->update('users', [
                    'stripe_status' => $mappedStatus,
                    'updated_at' => time()
                ], ['id' => $user->id])
                ->execute();
                
            Yii::info("Update result: {$result} rows affected");

            // Get plan details
            $plan = SubscriptionPlan::findOne(['stripe_price_id' => $planId]);
            $planName = $plan ? $plan->name : 'Unknown Plan';

            // Send welcome email
            $this->sendSubscriptionWelcomeEmail($user, $subscription, $planName);

            // Send trial welcome email if applicable
            if ($trialEnd) {
                $trialDays = ceil(($trialEnd - time()) / 86400);
                Yii::info("Trial period: {$trialDays} days for subscription: {$subscription->id}");

                $this->sendTrialWelcomeEmail($user, $subscription, $planName, $trialDays);

                // Schedule trial ending reminder (3 days before)
                $reminderTime = $trialEnd - (3 * 24 * 60 * 60);
                if ($reminderTime > time()) {
                    $this->scheduleTrialEndingReminder($user, $subscription, $reminderTime);
                }
            }

            // Send notification to admin/support team
            $this->notifyAdminNewSubscription($user, $subscription, $planName);

            // Update user permissions and initialize features
            $this->initializeUserFeatures($user, $planName);

            Yii::info("Subscription created handling completed for user: {$user->id}");
        } catch (\Exception $e) {
            Yii::error("Error handling subscription created: " . $e->getMessage());
        }
    }

    /**
     * Handle subscription updated event
     */
    private function handleSubscriptionUpdated($subscription)
    {
        Yii::info('Subscription updated: ' . $subscription->id);

        try {
            $customerId = $subscription->customer;
            $status = $subscription->status;
            $planId = $subscription->items->data[0]->price->id ?? 'unknown';
            $cancelAtPeriodEnd = $subscription->cancel_at_period_end;
            $currentPeriodEnd = date('Y-m-d', $subscription->current_period_end);

            Yii::info("Subscription updated: {$subscription->id}, customer: {$customerId}, status: {$status}, plan: {$planId}");

            // Handle plan changes
            if ($status === 'active') {
                // Plan was upgraded/downgraded
                Yii::info("Plan changed to: {$planId} for subscription: {$subscription->id}");

                // You can add logic here:
                // - Update user permissions
                // - Send plan change confirmation email
                // - Update billing information
                // - Log plan change activity
                // - Update user dashboard
            }

            // Handle cancellation status
            if ($cancelAtPeriodEnd) {
                Yii::info("Subscription will cancel at period end: {$currentPeriodEnd} for subscription: {$subscription->id}");

                // You can add logic here:
                // - Send cancellation confirmation email
                // - Show retention offers
                // - Update user dashboard
                // - Notify support team
            }

            // Update user's stripe_status in main users table
            $user = $this->getUserByStripeCustomerId($customerId);
            if ($user) {
                $mappedStatus = $this->mapStripeStatus($subscription->status);
                Yii::$app->db->createCommand()
                    ->update('users', [
                        'stripe_status' => $mappedStatus,
                        'updated_at' => time()
                    ], ['id' => $user->id])
                    ->execute();
            }

            // Handle status changes
            switch ($status) {
                case 'past_due':
                    Yii::info("Subscription past due: {$subscription->id}");
                    // Send payment reminder
                    // Update user access
                    break;

                case 'unpaid':
                    Yii::info("Subscription unpaid: {$subscription->id}");
                    // Restrict user access
                    // Send urgent payment notice
                    break;

                case 'canceled':
                    Yii::info("Subscription canceled: {$subscription->id}");
                    // Revoke user access
                    // Send cancellation email
                    // Archive user data
                    break;
            }
        } catch (\Exception $e) {
            Yii::error("Error handling subscription updated: " . $e->getMessage());
        }
    }

    /**
     * Handle subscription deleted event
     */
    private function handleSubscriptionDeleted($subscription)
    {
        Yii::info('Subscription deleted: ' . $subscription->id);

        try {
            $customerId = $subscription->customer;
            $canceledAt = $subscription->canceled_at ? date('Y-m-d H:i:s', $subscription->canceled_at) : 'unknown';

            Yii::info("Subscription deleted: {$subscription->id}, customer: {$customerId}, canceled at: {$canceledAt}");

            // You can add logic here:
            // - Revoke user access immediately
            // - Send cancellation confirmation email
            // - Archive user data and settings
            // - Update user status to 'cancelled'
            // - Send feedback survey
            // - Notify support team
            // - Update analytics and churn metrics
            // - Clean up temporary data

            // Example: Update user status
            // $this->updateUserSubscriptionStatus($customerId, 'cancelled');

            // Example: Send cancellation email
            // $this->sendCancellationEmail($customerId, $subscription);

            // Example: Archive user data
            // $this->archiveUserData($customerId);

            // Update user's stripe_status to 'canceled' in main users table
            $user = $this->getUserByStripeCustomerId($customerId);
            if ($user) {
                Yii::$app->db->createCommand()
                    ->update('users', [
                        'stripe_status' => 'canceled',
                        'updated_at' => time()
                    ], ['id' => $user->id])
                    ->execute();
            }

        } catch (\Exception $e) {
            Yii::error("Error handling subscription deleted: " . $e->getMessage());
        }
    }

    /**
     * Handle payment succeeded event
     */
    private function handlePaymentSucceeded($invoice)
    {
        Yii::info('Payment succeeded for invoice: ' . $invoice->id);

        try {
            $subscriptionId = $invoice->subscription;
            $customerId = $invoice->customer;
            $amount = $invoice->amount_paid / 100;  
            $currency = strtoupper($invoice->currency);
            $invoiceNumber = $invoice->number;

            Yii::info("Payment succeeded: Invoice {$invoiceNumber}, subscription: {$subscriptionId}, customer: {$customerId}, amount: {$amount} {$currency}");

            // You can add logic here:
            // - Send payment confirmation email
            // - Update subscription status to active
            // - Grant user access to features
            // - Update billing records
            // - Log successful payment
            // - Update analytics and revenue metrics
            // - Send receipt to customer
            // - Update user dashboard

            // Example: Send payment confirmation
            // $this->sendPaymentConfirmation($customerId, $invoice);

            // Example: Update subscription status
            // $this->updateSubscriptionStatus($subscriptionId, 'active');

            // Example: Log payment activity
            // $this->logPaymentActivity($customerId, $amount, $currency, 'success');

            // Handle subscription reactivation if it was past due
            if ($subscriptionId) {
                // Check if subscription was reactivated from past_due status
                // $this->handleSubscriptionReactivation($subscriptionId);
            }
        } catch (\Exception $e) {
            Yii::error("Error handling payment succeeded: " . $e->getMessage());
        }
    }

    /**
     * Handle payment failed event
     */
    private function handlePaymentFailed($invoice)
    {
        Yii::info('Payment failed for invoice: ' . $invoice->id);

        try {
            $subscriptionId = $invoice->subscription;
            $customerId = $invoice->customer;
            $amount = $invoice->amount_due / 100;
            $currency = strtoupper($invoice->currency);
            $attemptCount = $invoice->attempt_count;
            $nextPaymentAttempt = $invoice->next_payment_attempt ? date('Y-m-d H:i:s', $invoice->next_payment_attempt) : 'none';

            Yii::info("Payment failed: Invoice {$invoice->id}, subscription: {$subscriptionId}, customer: {$customerId}, amount: {$amount} {$currency}, attempt: {$attemptCount}");

            // You can add logic here:
            // - Send payment failure notification
            // - Update subscription status to past_due
            // - Restrict user access if needed
            // - Update billing records
            // - Log failed payment attempt
            // - Send retry instructions
            // - Notify support team
            // - Update user dashboard

            // Handle different failure scenarios
            if ($attemptCount >= 3) {
                Yii::warning("Payment failed after {$attemptCount} attempts for subscription: {$subscriptionId}");

                // Final failure - take action
                // - Send urgent payment notice
                // - Restrict user access
                // - Schedule subscription cancellation
                // - Notify support team
            } else {
                Yii::info("Next payment attempt scheduled for: {$nextPaymentAttempt}");

                // Retry scheduled - send reminder
                // - Send payment retry notification
                // - Update payment method if needed
                // - Show payment method update prompt
            }

            // Example: Send payment failure notification
            // $this->sendPaymentFailureNotification($customerId, $invoice, $attemptCount);

            // Example: Update subscription status
            // $this->updateSubscriptionStatus($subscriptionId, 'past_due');

            // Example: Log failed payment
            // $this->logPaymentActivity($customerId, $amount, $currency, 'failed', $attemptCount);

        } catch (\Exception $e) {
            Yii::error("Error handling payment failed: " . $e->getMessage());
        }
    }

    /**
     * Handle checkout session completed
     */
    private function handleCheckoutCompleted($session)
    {
        Yii::info('Checkout completed for session: ' . $session->id);

        try {
            // Get customer and subscription details
            $customerId = $session->customer;
            $subscriptionId = $session->subscription;
            $customerEmail = $session->customer_details->email ?? null;
            $customerName = $session->customer_details->name ?? null;
            $paymentStatus = $session->payment_status;
            $status = $session->status;

            Yii::info("Checkout details - Customer: {$customerId}, Subscription: {$subscriptionId}, Email: {$customerEmail}, Payment: {$paymentStatus}, Status: {$status}");

            if ($customerId && $subscriptionId) {
                // Update user's stripe_id in database
                $this->updateUserStripeId($customerId, $subscriptionId);

                // Get user details to save subscription
                $user = $this->getUserByStripeCustomerId($customerId);
                if (!$user && $customerEmail) {
                    // Try to find user by email if not found by stripe_id
                    $user = $this->getUserByEmail($customerEmail);
                }

                if ($user) {
                    // Get subscription details from Stripe to save to database
                    $stripeService = new StripeService();
                    $stripeSubscription = $stripeService->getSubscription($subscriptionId);
                    
                    if ($stripeSubscription) {
                        // Get plan ID from subscription
                        $planId = $stripeSubscription->items->data[0]->price->id ?? 'unknown';
                        
                        // Save subscription to database
                        $this->saveSubscriptionToDatabase($stripeSubscription, $user, $planId);
                        
                        Yii::info("Subscription saved to database for user: {$user->id}, plan: {$planId}");
                    }
                }

                // Log successful subscription creation
                Yii::info("New subscription created via checkout: {$subscriptionId} for customer: {$customerId}");

                // You can add additional logic here:
                // - Send welcome email
                // - Update user permissions
                // - Create user onboarding flow
                // - Send notification to admin
            }
        } catch (\Exception $e) {
            Yii::error("Error handling checkout completed: " . $e->getMessage());
            Yii::error("Stack trace: " . $e->getTraceAsString());
        }
    }

    /**
     * Handle checkout session expired
     */
    private function handleCheckoutExpired($session)
    {
        Yii::info('Checkout expired for session: ' . $session->id);

        try {
            // Log expired checkout session
            Yii::info("Checkout session expired: {$session->id}");

            // You can add logic here:
            // - Send reminder email to user
            // - Update analytics
            // - Clean up temporary data
        } catch (\Exception $e) {
            Yii::error("Error handling checkout expired: " . $e->getMessage());
        }
    }

    /**
     * Handle subscription paused
     */
    private function handleSubscriptionPaused($subscription)
    {
        Yii::info('Subscription paused: ' . $subscription->id);

        try {
            // Log subscription pause
            Yii::info("Subscription paused: {$subscription->id}");

            // You can add logic here:
            // - Update user access permissions
            // - Send pause notification email
            // - Update billing status
            // - Notify support team
        } catch (\Exception $e) {
            Yii::error("Error handling subscription paused: " . $e->getMessage());
        }
    }

    /**
     * Handle subscription resumed
     */
    private function handleSubscriptionResumed($subscription)
    {
        Yii::info('Subscription resumed: ' . $subscription->id);

        try {
            // Log subscription resume
            Yii::info("Subscription resumed: {$subscription->id}");

            // You can add logic here:
            // - Restore user access permissions
            // - Send resume confirmation email
            // - Update billing status
            // - Log resumption activity
        } catch (\Exception $e) {
            Yii::error("Error handling subscription resumed: " . $e->getMessage());
        }
    }

    /**
     * Handle trial will end
     */
    private function handleTrialWillEnd($subscription)
    {
        Yii::info('Trial will end for subscription: ' . $subscription->id);

        try {
            // Calculate days until trial ends
            $trialEnd = $subscription->trial_end;
            $daysUntilEnd = ceil(($trialEnd - time()) / 86400);

            Yii::info("Trial ending in {$daysUntilEnd} days for subscription: {$subscription->id}");

            // You can add logic here:
            // - Send trial ending reminder email
            // - Update user dashboard
            // - Show upgrade prompts
            // - Prepare for billing
        } catch (\Exception $e) {
            Yii::error("Error handling trial will end: " . $e->getMessage());
        }
    }

    /**
     * Handle payment action required
     */
    private function handlePaymentActionRequired($invoice)
    {
        Yii::info('Payment action required for invoice: ' . $invoice->id);

        try {
            $subscriptionId = $invoice->subscription;
            $customerId = $invoice->customer;

            Yii::info("Payment action required for subscription: {$subscriptionId}, customer: {$customerId}");

            // You can add logic here:
            // - Send payment action required email
            // - Update subscription status
            // - Show payment method update prompt
            // - Notify support team
        } catch (\Exception $e) {
            Yii::error("Error handling payment action required: " . $e->getMessage());
        }
    }

    /**
     * Handle invoice finalized
     */
    private function handleInvoiceFinalized($invoice)
    {
        Yii::info('Invoice finalized: ' . $invoice->id);

        try {
            $subscriptionId = $invoice->subscription;
            $amount = $invoice->amount_due / 100;
            $currency = strtoupper($invoice->currency);

            Yii::info("Invoice finalized: {$invoice->id} for subscription: {$subscriptionId}, amount: {$amount} {$currency}");

            // You can add logic here:
            // - Send invoice to customer
            // - Update accounting records
            // - Log billing activity
            // - Update subscription metrics
        } catch (\Exception $e) {
            Yii::error("Error handling invoice finalized: " . $e->getMessage());
        }
    }

    /**
     * Handle invoice upcoming
     */
    private function handleInvoiceUpcoming($invoice)
    {
        Yii::info('Invoice upcoming: ' . $invoice->id);

        try {
            $subscriptionId = $invoice->subscription;
            $amount = $invoice->amount_due / 100;
            $currency = strtoupper($invoice->currency);
            $dueDate = date('Y-m-d', $invoice->due_date);

            Yii::info("Upcoming invoice: {$invoice->id} for subscription: {$subscriptionId}, amount: {$amount} {$currency}, due: {$dueDate}");

            // You can add logic here:
            // - Send upcoming invoice notification
            // - Update user dashboard
            // - Show payment method status
            // - Prepare for billing
        } catch (\Exception $e) {
            Yii::error("Error handling invoice upcoming: " . $e->getMessage());
        }
    }

    /**
     * Handle customer created
     */
    private function handleCustomerCreated($customer)
    {
        Yii::info('Customer created: ' . $customer->id);

        try {
            $email = $customer->email;
            $name = $customer->name;

            Yii::info("New customer created: {$customer->id}, email: {$email}, name: {$name}");

            // You can add logic here:
            // - Send welcome email
            // - Create user profile
            // - Initialize user preferences
            // - Log customer creation
        } catch (\Exception $e) {
            Yii::error("Error handling customer created: " . $e->getMessage());
        }
    }

    /**
     * Handle customer updated
     */
    private function handleCustomerUpdated($customer)
    {
        Yii::info('Customer updated: ' . $customer->id);

        try {
            $email = $customer->email;
            $name = $customer->name;

            Yii::info("Customer updated: {$customer->id}, email: {$email}, name: {$name}");

            // You can add logic here:
            // - Update user profile
            // - Sync customer data
            // - Log changes
            // - Update related records
        } catch (\Exception $e) {
            Yii::error("Error handling customer updated: " . $e->getMessage());
        }
    }

    /**
     * Handle customer deleted
     */
    private function handleCustomerDeleted($customer)
    {
        Yii::info('Customer deleted: ' . $customer->id);

        try {
            Yii::info("Customer deleted: {$customer->id}");

            // You can add logic here:
            // - Update user status
            // - Archive user data
            // - Clean up related records
            // - Log deletion
        } catch (\Exception $e) {
            Yii::error("Error handling customer deleted: " . $e->getMessage());
        }
    }

    /**
     * Handle payment method attached
     */
    private function handlePaymentMethodAttached($paymentMethod)
    {
        Yii::info('Payment method attached: ' . $paymentMethod->id);

        try {
            $customerId = $paymentMethod->customer;
            $type = $paymentMethod->type;

            Yii::info("Payment method attached: {$paymentMethod->id}, type: {$type}, customer: {$customerId}");

            // You can add logic here:
            // - Update payment method status
            // - Send confirmation email
            // - Update user dashboard
            // - Log payment method addition
        } catch (\Exception $e) {
            Yii::error("Error handling payment method attached: " . $e->getMessage());
        }
    }

    /**
     * Handle payment method detached
     */
    private function handlePaymentMethodDetached($paymentMethod)
    {
        Yii::info('Payment method detached: ' . $paymentMethod->id);

        try {
            $customerId = $paymentMethod->customer;
            $type = $paymentMethod->type;

            Yii::info("Payment method detached: {$paymentMethod->id}, type: {$type}, customer: {$customerId}");

            // You can add logic here:
            // - Update payment method status
            // - Send notification email
            // - Update user dashboard
            // - Log payment method removal
        } catch (\Exception $e) {
            Yii::error("Error handling payment method detached: " . $e->getMessage());
        }
    }

    /**
     * Handle payment method updated
     */
    private function handlePaymentMethodUpdated($paymentMethod)
    {
        Yii::info('Payment method updated: ' . $paymentMethod->id);

        try {
            $customerId = $paymentMethod->customer;
            $type = $paymentMethod->type;

            Yii::info("Payment method updated: {$paymentMethod->id}, type: {$type}, customer: {$customerId}");

            // You can add logic here:
            // - Update payment method details
            // - Send update confirmation
            // - Update user dashboard
            // - Log payment method changes
        } catch (\Exception $e) {
            Yii::error("Error handling payment method updated: " . $e->getMessage());
        }
    }

    /**
     * Test endpoint to verify status mapping
     */
    public function actionTestStatusMapping()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;
        
        $testStatuses = ['incomplete', 'past_due', 'active', 'unpaid', 'canceled', 'trialing', 'unknown'];
        $results = [];
        
        foreach ($testStatuses as $status) {
            $mapped = $this->mapStripeStatus($status);
            $results[$status] = $mapped;
        }
        
        return ApiResponse::getJson(true, 'Status mapping test results', 200, $results);
    }

    /**
     * Map Stripe subscription status to custom status
     */
    private function mapStripeStatus($stripeStatus)
    {
        Yii::info("Mapping Stripe status: '{$stripeStatus}' to custom status");
        
        switch ($stripeStatus) {
            case 'trialing':
                Yii::info("Mapped '{$stripeStatus}' to 'trialing'");
                return 'trialing';
            case 'incomplete':
            case 'incomplete_expired':
            case 'past_due':
            case 'active':
                Yii::info("Mapped '{$stripeStatus}' to 'active'");
                return 'active';
            case 'unpaid':
            case 'canceled':
                Yii::info("Mapped '{$stripeStatus}' to 'canceled'");
                return 'canceled';
            default:
                Yii::info("Mapped unknown status '{$stripeStatus}' to 'active' (default)");
                return 'active'; // Default to active for unknown statuses
        }
    }

    /**
     * Map custom status to appropriate display status
     * This handles the 'canceling' status that we use internally
     */
    private function mapCustomStatus($customStatus)
    {
        Yii::info("Mapping custom status: '{$customStatus}' to display status");
        
        switch ($customStatus) {
            case 'trialing':
                return 'trialing';
            case 'active':
                return 'active';
            case 'canceling':
                return 'canceling';
            case 'canceled':
                return 'canceled';
            default:
                Yii::info("Mapped unknown custom status '{$customStatus}' to 'active' (default)");
                return 'active';
        }
    }

    /**
     * Ensure stripe_id column exists in users table
     */
    private function ensureStripeIdColumnExists($user)
    {
        try {
            // Get the user's database connection
            $dbHelper = new \app\components\DbHelper();
            $dbConnection = $dbHelper->getDynamicDbConnection($user->db_name, $user);

            // Check if stripe_id column exists
            $schema = $dbConnection->getSchema();
            $tableSchema = $schema->getTableSchema('users');

            if ($tableSchema && !$tableSchema->getColumn('stripe_id')) {
                // Add stripe_id column if it doesn't exist
                $dbConnection->createCommand("ALTER TABLE `users` ADD `stripe_id` varchar(100) NULL DEFAULT NULL COMMENT 'Stripe customer ID'")->execute();
                Yii::info("Added stripe_id column to users table for user: " . $user->id);
            }
        } catch (\Exception $e) {
            Yii::warning("Could not ensure stripe_id column exists: " . $e->getMessage());
            // Continue without the column - the subscription will still work
        }
    }

    /**
     * Update user's stripe_id in database
     */
    private function updateUserStripeId($customerId, $subscriptionId)
    {
        try {
            // For webhook calls, we need to find the user by customer ID first
            // Since we don't have an authenticated user context
            $dbConnection = Yii::$app->db; // Use default connection
            
            // First, try to find the user by stripe_id (if they already have one)
            $user = $dbConnection->createCommand("SELECT * FROM users WHERE stripe_id = :stripe_id LIMIT 1")
                ->bindParam(':stripe_id', $customerId)
                ->queryOne();
                
            if ($user) {
                Yii::info("User already has stripe_id: {$customerId} for subscription: {$subscriptionId}");
                return;
            }
            
            // If no user found by stripe_id, try to find by email from Stripe customer
            // This is a fallback for when users don't have stripe_id set yet
            try {
                $stripeService = new StripeService();
                $stripeCustomer = $stripeService->getCustomer($customerId);
                
                if ($stripeCustomer && $stripeCustomer->email) {
                    // Try to find user by email
                    $user = $dbConnection->createCommand("SELECT * FROM users WHERE email = :email LIMIT 1")
                        ->bindParam(':email', $stripeCustomer->email)
                        ->queryOne();
                        
                    if ($user) {
                        // Update this user's stripe_id
                        $updated = $dbConnection->createCommand()
                            ->update('users', ['stripe_id' => $customerId], 'id = :user_id')
                            ->bindParam(':user_id', $user['id'])
                            ->execute();
                            
                        if ($updated > 0) {
                            Yii::info("Updated user {$user['id']} stripe_id to: {$customerId} for subscription: {$subscriptionId}");
                        }
                    } else {
                        Yii::warning("No user found with email: {$stripeCustomer->email} for customer: {$customerId}");
                    }
                }
            } catch (\Exception $stripeError) {
                Yii::warning("Could not fetch Stripe customer details: " . $stripeError->getMessage());
            }
            
        } catch (\Exception $e) {
            Yii::error("Error updating user stripe_id: " . $e->getMessage());
        }
    }

    /**
     * Create subscription_plans table in the user's database
     */
    private function createSubscriptionPlansTable($dbConnection)
    {
        try {
            // Create table
            $dbConnection->createCommand("
                CREATE TABLE `subscription_plans` (
                    `id` int(11) NOT NULL AUTO_INCREMENT,
                    `name` varchar(100) NOT NULL COMMENT 'Plan name',
                    `stripe_price_id` varchar(100) NOT NULL UNIQUE COMMENT 'Stripe Price ID',
                    `stripe_product_id` varchar(100) NOT NULL COMMENT 'Stripe Product ID',
                    `description` text COMMENT 'Plan description',
                    `price_monthly` decimal(10,2) DEFAULT 0 COMMENT 'Monthly price',
                    `price_yearly` decimal(10,2) DEFAULT 0 COMMENT 'Yearly price',
                    `currency` varchar(3) DEFAULT 'USD' COMMENT 'Currency code',
                    `billing_interval` enum('month','year') DEFAULT 'month' COMMENT 'Billing interval',
                    `trial_period_days` int(11) DEFAULT 0 COMMENT 'Free trial days',
                    `features` json COMMENT 'Plan features and limits',
                    `is_active` tinyint(1) DEFAULT 1 COMMENT 'Plan is active',
                    `sort_order` int(11) DEFAULT 0 COMMENT 'Display order',
                    `created_at` int(11) NOT NULL,
                    `updated_at` int(11) NOT NULL,
                    PRIMARY KEY (`id`),
                    UNIQUE KEY `idx_stripe_price_id` (`stripe_price_id`)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8 COMMENT='Subscription plans'
            ")->execute();

            Yii::info("Created subscription_plans table");
        } catch (\Exception $e) {
            Yii::error("Error ensuring subscription_plans table exists: " . $e->getMessage());
        }
    }

    /**
     * Update existing plan with latest Stripe data
     */
    private function updateExistingPlan($existingPlan, $product, $price)
    {
        try {
            $existingPlan->name = $product->name;
            $existingPlan->stripe_product_id = $product->id;
            $existingPlan->description = $product->description ?? '';
            $existingPlan->is_active = $product->active ? 1 : 0;
            $existingPlan->updated_at = time();

            // Update pricing based on billing interval
            if ($price->recurring->interval === 'month') {
                $existingPlan->price_monthly = $price->unit_amount / 100;
                $existingPlan->billing_interval = 'month';
            } elseif ($price->recurring->interval === 'year') {
                $existingPlan->price_yearly = $price->unit_amount / 100;
                $existingPlan->billing_interval = 'year';
            }

            // Update features from product metadata
            if ($product->metadata && isset($product->metadata->features)) {
                $existingPlan->features = json_decode($product->metadata->features, true);
            }

            if ($existingPlan->save()) {
                Yii::info("Updated existing plan: " . $existingPlan->name);
            } else {
                Yii::error("Failed to update plan: " . json_encode($existingPlan->errors));
            }
        } catch (\Exception $e) {
            Yii::error("Error updating existing plan: " . $e->getMessage());
        }
    }

    /**
     * Create new plan from Stripe data
     */
    private function createNewPlan($product, $price)
    {
        try {
            $newPlan = new SubscriptionPlan();
            $newPlan->name = $product->name;
            $newPlan->stripe_price_id = $price->id;
            $newPlan->stripe_product_id = $product->id;
            $newPlan->description = $product->description ?? '';
            $newPlan->is_active = $product->active ? 1 : 0;
            $newPlan->sort_order = 0;
            $newPlan->created_at = time();
            $newPlan->updated_at = time();

            // Set pricing based on billing interval
            if ($price->recurring->interval === 'month') {
                $newPlan->price_monthly = $price->unit_amount / 100;
                $newPlan->price_yearly = 0;
                $newPlan->billing_interval = 'month';
            } elseif ($price->recurring->interval === 'year') {
                $newPlan->price_monthly = 0;
                $newPlan->price_yearly = $price->unit_amount / 100;
                $newPlan->billing_interval = 'year';
            }

            // Set currency
            $newPlan->currency = strtoupper($price->currency);

            // Set features from product metadata
            if ($product->metadata && isset($product->metadata->features)) {
                $newPlan->features = json_decode($product->metadata->features, true);
            }

            if ($newPlan->save()) {
                Yii::info("Created new plan: " . $newPlan->name);
            } else {
                Yii::error("Failed to create new plan: " . json_encode($newPlan->errors));
            }
        } catch (\Exception $e) {
            Yii::error("Error creating new plan: " . $e->getMessage());
        }
    }

    /**
     * Get billing interval description from billing interval
     */
    private function getBillingIntervalDescription($billingInterval)
    {
        switch ($billingInterval) {
            case 'month':
                return 'Monthly';
            case 'year':
                return 'Yearly';
            default:
                return 'Monthly';
        }
    }

    /**
     * Get features from JSON string or array
     */
    private function getFeaturesFromArray($features)
    {
        if (is_string($features)) {
            $decoded = json_decode($features, true);
            return is_array($decoded) ? $decoded : [];
        }
        return is_array($features) ? $features : [];
    }

    /**
     * Save subscription data to local database
     */
    private function saveSubscriptionToDatabase($stripeSubscription, $user, $planId)
    {
       
        try {
            // Get plan details from local subscription_plans table
            $plan = (new \yii\db\Query())
                ->from('subscription_plans')
                ->where(['stripe_price_id' => $planId])
                ->one();
            
            if (!$plan) {
                Yii::error("Plan not found for stripe_price_id: " . $planId);
                return false;
            }

            // Get user's database connection
            $dbHelper = new DbHelper();
            $db = $dbHelper->getDynamicDbConnection($user->db_name, $user);
            
            // Ensure stripe_subscriptions table exists in user's database
            $this->ensureStripeSubscriptionsTableExists($db);
          
            // Check if subscription already exists
            $existingSubscription = (new \yii\db\Query())
                ->from('stripe_subscriptions')
                ->where(['stripe_subscription_id' => $stripeSubscription->id])
                ->one($db);
            if ($existingSubscription) {
                // Update existing subscription
                $db->createCommand()
                    ->update('stripe_subscriptions', [
                        'stripe_customer_id' => $stripeSubscription->customer,
                        'stripe_price_id' => $stripeSubscription->items->data[0]->price->id,
                        'stripe_product_id' => $stripeSubscription->items->data[0]->price->product,
                        'plan_name' => $plan['name'],
                        'plan_id' => $plan['plan_id'] ?? $planId,
                        'billing_interval' => $stripeSubscription->items->data[0]->price->recurring->interval,
                        'amount' => $stripeSubscription->items->data[0]->price->unit_amount / 100, // Convert from cents
                        'currency' => strtoupper($stripeSubscription->items->data[0]->price->currency),
                        'status' => $this->mapStripeStatus($stripeSubscription->status),
                        'current_period_start' => $stripeSubscription->current_period_start,
                        'current_period_end' => $stripeSubscription->current_period_end,
                        'trial_start' => $stripeSubscription->trial_start,
                        'trial_end' => $stripeSubscription->trial_end,
                        'canceled_at' => $stripeSubscription->canceled_at,
                        'ended_at' => $stripeSubscription->ended_at,
                        'cancel_at_period_end' => $stripeSubscription->cancel_at_period_end,
                        'metadata' => json_encode($stripeSubscription->metadata->toArray()),
                        'updated_at' => time(),
                    ], ['stripe_subscription_id' => $stripeSubscription->id])
                    ->execute();
            } else {
                // Create new subscription record
                $db->createCommand()
                    ->insert('stripe_subscriptions', [
                        'user_id' => $user->id,
                        'stripe_subscription_id' => $stripeSubscription->id,
                        'stripe_customer_id' => $stripeSubscription->customer,
                        'stripe_price_id' => $stripeSubscription->items->data[0]->price->id,
                        'stripe_product_id' => $stripeSubscription->items->data[0]->price->product,
                        'plan_name' => $plan['name'],
                        'plan_id' => $plan['plan_id'] ?? $planId,
                        'billing_interval' => $stripeSubscription->items->data[0]->price->recurring->interval,
                        'amount' => $stripeSubscription->items->data[0]->price->unit_amount / 100, // Convert from cents
                        'currency' => strtoupper($stripeSubscription->items->data[0]->price->currency),
                        'status' => $this->mapStripeStatus($stripeSubscription->status),
                        'current_period_start' => $stripeSubscription->current_period_start,
                        'current_period_end' => $stripeSubscription->current_period_end,
                        'trial_start' => $stripeSubscription->trial_start,
                        'trial_end' => $stripeSubscription->trial_end,
                        'canceled_at' => $stripeSubscription->canceled_at,
                        'ended_at' => $stripeSubscription->ended_at,
                        'cancel_at_period_end' => $stripeSubscription->cancel_at_period_end,
                        'metadata' => json_encode($stripeSubscription->metadata->toArray()),
                        'created_at' => time(),
                        'updated_at' => time(),
                    ])
                    ->execute();
            }

            // Update user's stripe_status in the main users table
            $mappedStatus = $this->mapStripeStatus($stripeSubscription->status);
            Yii::info("SaveSubscriptionToDatabase: Updating user {$user->id} stripe_status from '{$stripeSubscription->status}' to '{$mappedStatus}'");
            
            $result = Yii::$app->db->createCommand()
                ->update('users', [
                    'stripe_status' => $mappedStatus,
                    'updated_at' => time()
                ], ['id' => $user->id])
                ->execute();
                
            Yii::info("SaveSubscriptionToDatabase: Update result: {$result} rows affected");

            Yii::info("Subscription data saved to database for user: " . $user->id);
            return true;
        } catch (\Exception $e) {
            Yii::error("Error saving subscription to database: " . $e->getMessage());
            return false;
        }
    }



    // ========================================
    // STEP-BY-STEP SUBSCRIPTION SYSTEM
    // ========================================

    /**
     * Step 2: Plan Selection and Checkout
     * 
     * Purpose: Allow users to select a plan and initiate Stripe checkout
     * 
     * Logic:
     * - User selects a plan (monthly/yearly)
     * - Create Stripe checkout session
     * - Redirect user to Stripe payment page
     */
    public function actionSelectPlan()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;

        try {
            $request = Yii::$app->request;

            // Debug: Log all request data
            Yii::info("Starting actionSelectPlan");
            Yii::info("Request method: " . $request->method);
            Yii::info("Request body: " . $request->rawBody);
            Yii::info("POST data: " . json_encode($request->post()));
            Yii::info("GET data: " . json_encode($request->get()));

            // Handle both JSON and form data
            $planId = null;
            $customerId = null;
            $billingInterval = 'month';
            $successUrl = null;
            $cancelUrl = null;
            $trialDays = 0;

            // Try to get data from JSON body first
            if ($request->rawBody) {
                $jsonData = json_decode($request->rawBody, true);
                if ($jsonData) {
                    $planId = $jsonData['plan_id'] ?? null;
                    // $customerId = $jsonData['customer_id'] ?? null;
                    $billingInterval = $jsonData['billing_interval'] ?? 'month';
                    $successUrl = $jsonData['success_url'] ?? null;
                    $cancelUrl = $jsonData['cancel_url'] ?? null;
                    $trialDays = $jsonData['trial_days'] ?? 0;
                    Yii::info("Data extracted from JSON: " . json_encode($jsonData));
                }
            }

            // Fallback to POST data if JSON parsing failed
            if (!$planId) {
                $planId = $request->post('plan_id');
                // $customerId = $request->post('customer_id');
                $billingInterval = $request->post('billing_interval', 'month');
                $successUrl = $request->post('success_url');
                $cancelUrl = $request->post('cancel_url');
                $trialDays = $request->post('trial_days', 0);
                Yii::info("Data extracted from POST: " . json_encode($request->post()));
            }
            
            // Get plan details to check for default trial period
            $plan = (new \yii\db\Query())
                ->from('subscription_plans')
                ->where(['stripe_price_id' => $planId])
                ->one();

            // Use plan's default trial period if not specified in request
            if ($trialDays == 0 && $plan && isset($plan['trial_period_days'])) {
                $trialDays = (int)$plan['trial_period_days'];
                Yii::info("Using plan's default trial period: {$trialDays} days for plan: {$planId}");
            }
            
            $user = $this->getCurrentUser();
            if (!$user) {
                return ApiResponse::getJson(ApiResponse::UNAUTHORIZED_CODE, false, 'User not authenticated', []);
            }

            $customerId = $this->getOrCreateStripeCustomer($user, $planId);
           

            if (!$customerId) {
                return ApiResponse::getJson(
                    ApiResponse::ERROR_CODE,
                    false,
                    'Failed to create Stripe customer. Please try again.',
                    []
                );
            }

            Yii::info("Final extracted plan_id: " . ($planId ?: 'NULL'));
            Yii::info("Final extracted customer_id: " . ($customerId ?: 'NULL'));

            // Validate required parameters
            if (!$planId) {
                return ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Plan ID is required', []);
            }

            if (!$customerId) {
                return ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Customer ID is required', []);
            }

            // Get current user

            // Set default URLs if not provided
            if (!$successUrl) {
                $successUrl = 'https://members.bidbison.com/subscription/checkout-success';
            }
            if (!$cancelUrl) {
                $cancelUrl = 'https://members.bidbison.com/subscription/checkout-cancel';
            }

            // Check if user already has an active subscription in Stripe
            if ($user->stripe_id) {
                $stripeService = new StripeService();
                $stripeSubscriptions = $stripeService->getCustomerSubscriptions($user->stripe_id);
                foreach ($stripeSubscriptions as $subscription) {
                    if (in_array($subscription->status, ['active', 'trialing'])) {
                        return ApiResponse::getJson(
                            ApiResponse::BAD_REQUEST_CODE,
                            false,
                            'User already has an active subscription. Use change-plan endpoint instead.',
                            ['subscription_id' => $subscription->id]
                        );
                    }
                }
            }
            
            // Ensure stripe_id column exists in users table
            $this->ensureStripeIdColumnExists($user);

            // Create or get Stripe customer
          

            // Create Stripe Checkout Session for payment collection
            $stripeService = new StripeService();
            $checkoutSession = $stripeService->createCheckoutSession(
                $customerId, 
                $planId, 
                $successUrl, 
                $cancelUrl, 
                $trialDays
            );

            if (!$checkoutSession) {
                return ApiResponse::getJson(
                    ApiResponse::ERROR_CODE,
                    false,
                    'Failed to create checkout session. Please try again.',
                    []
                );
            }

            Yii::info("Created checkout session for user: " . $user->id . " with plan: " . $planId);

            $message = $trialDays > 0 
                ? "Checkout session created successfully. Start your {$trialDays}-day free trial!"
                : 'Checkout session created successfully. Redirect user to payment.';

            return ApiResponse::getJson(
                ApiResponse::SUCCESS_CODE,
                true,
                $message,
                [
                    'checkout_session_id' => $checkoutSession->id,
                    'checkout_url' => $checkoutSession->url,
                    'customer_id' => $customerId,
                    'plan_id' => $planId,
                    'billing_interval' => $billingInterval,
                    'trial_days' => $trialDays,
                    'has_trial' => $trialDays > 0,
                    'trial_message' => $trialDays > 0 ? "Free for {$trialDays} days, then {$billingInterval}ly billing" : null,
                    'success_url' => $successUrl,
                    'cancel_url' => $cancelUrl
                ]
            );
        } catch (\Exception $e) {
            Yii::error('Error in actionSelectPlan: ' . $e->getMessage());
            Yii::error('Stack trace: ' . $e->getTraceAsString());
            return ApiResponse::getJson(
                ApiResponse::ERROR_CODE,
                false,
                'Failed to create subscription',
                [],
                [],
                $e
            );
        }
    }

    /**
     * Cancel a subscription
     */
    public function actionCancelSubscription()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;

        try {
            Yii::info("Starting actionCancelSubscription");

            $request = Yii::$app->request;

            // Debug: Log all request data
            Yii::info("Request method: " . $request->method);
            Yii::info("Request body: " . $request->rawBody);
            Yii::info("POST data: " . json_encode($request->post()));
            Yii::info("GET data: " . json_encode($request->get()));

            // Handle both JSON and form data
            $subscriptionId = null;
            $cancelAtPeriodEnd = true;
            $reason = '';

            // Try to get data from JSON body first
            if ($request->rawBody) {
                $jsonData = json_decode($request->rawBody, true);
                if ($jsonData) {
                    $subscriptionId = $jsonData['subscription_id'] ?? null;
                    $cancelAtPeriodEnd = $jsonData['cancel_at_period_end'] ?? true;
                    $reason = $jsonData['reason'] ?? '';
                    Yii::info("Data extracted from JSON: " . json_encode($jsonData));
                }
            }

            // Fallback to POST data if JSON parsing failed
            if (!$subscriptionId) {
                $subscriptionId = $request->post('subscription_id');
                $cancelAtPeriodEnd = $request->post('cancel_at_period_end', true);
                $reason = $request->post('reason', '');
                Yii::info("Data extracted from POST: " . json_encode($request->post()));
            }

            Yii::info("Final extracted subscription_id: " . ($subscriptionId ?: 'NULL'));
            Yii::info("Final extracted cancel_at_period_end: " . ($cancelAtPeriodEnd ? 'true' : 'false'));

            // Validate required parameters
            if (!$subscriptionId) {
                return ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Subscription ID is required', []);
            }

            // Get current user
            $user = $this->getCurrentUser();
            if (!$user) {
                return ApiResponse::getJson(ApiResponse::UNAUTHORIZED_CODE, false, 'User not authenticated', []);
            }

            // Check if user has a Stripe customer ID
            if (!$user->stripe_id) {
                return ApiResponse::getJson(
                    ApiResponse::BAD_REQUEST_CODE,
                    false,
                    'No Stripe customer found. Please select a plan first using the select-plan endpoint.',
                    ['next_step' => 'select-plan']
                );
            }

            // Verify the subscription belongs to the current user
            $stripeService = new StripeService();
            $subscription = $stripeService->getSubscription($subscriptionId);

            if (!$subscription) {
                return ApiResponse::getJson(
                    ApiResponse::BAD_REQUEST_CODE,
                    false,
                    'Subscription not found or access denied.',
                    []
                );
            }

            if ($subscription->customer !== $user->stripe_id) {
                return ApiResponse::getJson(
                    ApiResponse::BAD_REQUEST_CODE,
                    false,
                    'Access denied. This subscription does not belong to the current user.',
                    []
                );
            }

            // Check if subscription can be canceled
            if (in_array($subscription->status, ['canceled', 'unpaid', 'past_due'])) {
                return ApiResponse::getJson(
                    ApiResponse::BAD_REQUEST_CODE,
                    false,
                    'Subscription cannot be canceled. Current status: ' . $subscription->status,
                    ['current_status' => $subscription->status]
                );
            }

            // Cancel subscription in Stripe
            try {
                $canceledSubscription = $stripeService->cancelSubscription($subscriptionId, $cancelAtPeriodEnd);

                if ($canceledSubscription) {
                    // Get plan ID from the subscription for database update
                    $planId = $canceledSubscription->items->data[0]->price->id ?? null;

                    if ($planId) {
                        // Save updated subscription data to local database
                        $this->saveSubscriptionToDatabase($canceledSubscription, $user, $planId);
                    }

                    $message = $cancelAtPeriodEnd
                        ? 'Subscription will be canceled at the end of the current billing period.'
                        : 'Subscription has been canceled immediately.';

                    Yii::info("Subscription canceled successfully for user: " . $user->id . " with subscription ID: " . $subscriptionId);

                    return ApiResponse::getJson(
                        ApiResponse::SUCCESS_CODE,
                        true,
                        $message,
                        [
                            'subscription_id' => $subscriptionId,
                            'cancel_at_period_end' => $cancelAtPeriodEnd,
                            'current_period_start' => $canceledSubscription->current_period_start,
                            'current_period_end' => $canceledSubscription->current_period_end,
                            'canceled_at' => $canceledSubscription->canceled_at,
                            'status' => $canceledSubscription->status,
                            'reason' => $reason,
                            'note' => $cancelAtPeriodEnd
                                ? 'You can reactivate this subscription before the current period ends using the reactivate endpoint.'
                                : 'This subscription has been canceled immediately and cannot be reactivated.'
                        ]
                    );
                } else {
                    return ApiResponse::getJson(
                        ApiResponse::ERROR_CODE,
                        false,
                        'Failed to cancel subscription in Stripe. Please try again.',
                        []
                    );
                }
            } catch (\Exception $stripeError) {
                Yii::error("Stripe error canceling subscription: " . $stripeError->getMessage());
                return ApiResponse::getJson(
                    ApiResponse::ERROR_CODE,
                    false,
                    'Failed to cancel subscription in Stripe: ' . $stripeError->getMessage(),
                    []
                );
            }
        } catch (\Exception $e) {
            Yii::error('Error in actionCancelSubscription: ' . $e->getMessage());
            Yii::error('Stack trace: ' . $e->getTraceAsString());

            return ApiResponse::getJson(
                ApiResponse::ERROR_CODE,
                false,
                'Failed to cancel subscription',
                [],
                [],
                $e
            );
        }
    }

    /**
     * Step 5: Payment Method Update
     * 
     * Purpose: Allow users to update their payment method
     * 
     * Logic:
     * - Verify user has active subscription
     * - Create Stripe billing portal session
     * - Redirect user to Stripe billing portal
     */
    public function actionUpdatePaymentMethod()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;

        try {
            Yii::info("Starting actionUpdatePaymentMethod - Step 5: Payment Method Update");

            // Get current user
            $user = $this->getCurrentUser();
            if (!$user) {
                return ApiResponse::getJson(ApiResponse::UNAUTHORIZED_CODE, false, 'User not authenticated');
            }
          

            // Check if user has active subscription
            $currentSubscription = $this->getUserActiveSubscription($user);
            if (!$currentSubscription) {
                return ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'No active subscription found. Please subscribe to a plan first.');
            }

            // Create billing portal session
            $stripeService = new StripeService();
            $returnUrl = Yii::$app->request->post('return_url', Yii::$app->homeUrl . '/subscription/manage');

            $billingSession = $stripeService->createBillingPortalSession(
                $user->stripe_id,
                $returnUrl
            );

            Yii::info("Billing portal session created for user: " . $user->id);

            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Billing portal session created successfully', [
                'url' => $billingSession->url
            ]);
        } catch (\Exception $e) {
            Yii::error("Failed to create billing portal session: " . $e->getMessage());
            return ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Failed to create billing portal session', [], [], $e);
        }
    }

    /**
     * Get user data for response (similar to actionSwitchUser)
     */
    private function getUserDataForResponse($user)
    {
        try {
            $userData = $user->getAttributes(null, ['password', 'password_reset_token', 'access_token', 'auth_key']);
            
            // Manually add login_source since it's not a database field
            $userData['login_source'] = 'subscription_api';
            
            $serverData = ($user->serverCredential) ? $user->serverCredential : null;
            $rdsData = ($user->rdsCredential) ? $user->rdsCredential : null;

            $userObj = new \app\models\User();
            $checkUserCredential = $userObj->getUserCredentials($user->id);
            $userData['is_user_credential'] = $checkUserCredential;
            $userData['db_name'] = null;
            $photo = $userObj->getUserImage($user);
            $userData['photo'] = $photo;
            $userData['campaign_filter'] = null;
            $userData['amazon_advertising_client_id'] = null;
            $userData['amazon_advertising_client_secret'] = null;
            $userData['amazon_advertising_return_url'] = null;
            $userData['amazon_advertising_response'] = null;
            $userData['amazon_advertising_access_token'] = null;
            $userData['amazon_advertising_refresh_token'] = null;
            $userData['amazon_advertising_access_token_expiry'] = null;
            $userData['amazon_advertising_token_type'] = null;
            $userData['sub_user'] = null;
            
            if($userData['user_type'] == \app\models\User::ROLE_USER) {
                $sellerMappingData = \app\models\AgencySellerMapping::find()->andWhere(['agency_id' => $userData['id']])->asArray()->one();
                $sellerId = isset($sellerMappingData['seller_id']) ? $sellerMappingData['seller_id'] : 0;
                $subUser = \app\models\User::find()->select(['id','name','email','seller_name','company_name','created_at','updated_at'])
                    ->andWhere(['id' => $sellerId])->andWhere(['deleted_at' => null])->one();
                if(!empty($subUser)) {
                    $jwtTokenSub = \Yii::$app->jwtService->generateToken($subUser->id);
                    $userData['sub_user']['id'] = $subUser->id;
                    $userData['sub_user']['name'] = $subUser->name;
                    $userData['sub_user']['email'] = $subUser->email;
                    $userData['sub_user']['seller_name'] = $subUser->seller_name;
                    $userData['sub_user']['company_name'] = $subUser->company_name;
                    $userData['sub_user']['created_at'] = $subUser->created_at;
                    $userData['sub_user']['updated_at'] = $subUser->updated_at;
                    $userData['sub_user']['auth_token'] = $jwtTokenSub;
                    $userData['sub_user']['login_source'] = 'subscription_api';
                }
            }
            
            return $userData;
        } catch (\Exception $e) {
            Yii::error("Error getting user data for response: " . $e->getMessage());
            return [];
        }
    }

    /**
     * Helper method: Get user's active subscription
     */
    private function getUserActiveSubscription($user)
    {
        try {
            // Get user's sub-database connection
            $dbHelper = new \app\components\DbHelper();
            $userDbConnection = $dbHelper->getDynamicDbConnection($user->db_name, $user);

            // Check if stripe_subscriptions table exists
            $tableExists = $userDbConnection->createCommand("SHOW TABLES LIKE 'stripe_subscriptions'")->queryScalar();
            if (!$tableExists) {
                return null;
            }
            // Get active subscription
            $subscription = $userDbConnection->createCommand("
                SELECT us.*, sp.name as plan_name 
                FROM stripe_subscriptions us
                LEFT JOIN subscription_plans sp ON us.plan_id = sp.id
                WHERE us.user_id = :user_id AND us.status IN ('active', 'trialing')
                ORDER BY us.created_at DESC 
                LIMIT 1
            ")->bindParam(':user_id', $user->id)->queryOne();

            return $subscription;
        } catch (\Exception $e) {
            Yii::error("Error getting user active subscription: " . $e->getMessage());
            return null;
        }
    }

    /**
     * Helper method: Update local subscription status
     */
    private function updateLocalSubscriptionStatus($user, $stripeSubscription)
    {
        try {
            // Get user's sub-database connection
            $dbHelper = new \app\components\DbHelper();
            $userDbConnection = $dbHelper->getDynamicDbConnection($user->db_name, $user);

            // Check if user_subscriptions table exists
            $tableExists = $userDbConnection->createCommand("SHOW TABLES LIKE 'user_subscriptions'")->queryScalar();
            if (!$tableExists) {
                return false;
            }

            // Update subscription status
            $mappedStatus = $this->mapStripeStatus($stripeSubscription->status);
            $userDbConnection->createCommand("
                UPDATE user_subscriptions 
                SET status = :status, 
                    updated_at = :updated_at,
                    canceled_at = :canceled_at,
                    cancel_at_period_end = :cancel_at_period_end
                WHERE stripe_subscription_id = :stripe_subscription_id
            ")->bindParam(':status', $mappedStatus)
                ->bindParam(':updated_at', time())
                ->bindParam(':canceled_at', $stripeSubscription->canceled_at)
                ->bindParam(':cancel_at_period_end', $stripeSubscription->cancel_at_period_end ? 1 : 0)
                ->bindParam(':stripe_subscription_id', $stripeSubscription->id)
                ->execute();

            return true;
        } catch (\Exception $e) {
            Yii::error("Error updating local subscription status: " . $e->getMessage());
            return false;
        }
    }

    // ========================================
    // EMAIL NOTIFICATION METHODS
    // ========================================

    /**
     * Send subscription welcome email
     */
    private function sendSubscriptionWelcomeEmail($user, $subscription, $planName)
    {
        try {
            $mailHelper = new \app\components\MailHelper();

            $subject = "Welcome to {$planName} Plan! 🎉";
            $data = [
                'user_name' => $user->name,
                'plan_name' => $planName,
                'subscription_id' => $subscription->id,
                'status' => $subscription->status,
                'current_period_start' => date('Y-m-d', $subscription->current_period_start),
                'current_period_end' => date('Y-m-d', $subscription->current_period_end),
                'amount' => $subscription->items->data[0]->price->unit_amount / 100,
                'currency' => strtoupper($subscription->items->data[0]->price->currency),
                'billing_interval' => $subscription->items->data[0]->price->recurring->interval,
            ];

            $mailHelper->sendEmail(
                $user->email,
                $subject,
                'subscription-welcome',
                $data
            );

            Yii::info("Welcome email sent to user: {$user->id} for plan: {$planName}");
        } catch (\Exception $e) {
            Yii::error("Error sending welcome email: " . $e->getMessage());
        }
    }

    /**
     * Send trial welcome email
     */
    private function sendTrialWelcomeEmail($user, $subscription, $planName, $trialDays)
    {
        try {
            $mailHelper = new \app\components\MailHelper();

            $subject = "🎯 Your {$planName} Trial Has Started!";
            $data = [
                'user_name' => $user->name,
                'plan_name' => $planName,
                'trial_days' => $trialDays,
                'trial_end' => date('Y-m-d', $subscription->trial_end),
                'subscription_id' => $subscription->id,
                'features' => $this->getPlanFeatures($planName),
            ];

            $mailHelper->sendEmail(
                $user->email,
                $subject,
                'subscription-trial-welcome',
                $data
            );

            Yii::info("Trial welcome email sent to user: {$user->id}");
        } catch (\Exception $e) {
            Yii::error("Error sending trial welcome email: " . $e->getMessage());
        }
    }

    /**
     * Send trial ending reminder
     */
    private function sendTrialEndingReminder($user, $subscription, $planName)
    {
        try {
            $mailHelper = new \app\components\MailHelper();

            $subject = "⚠️ Your {$planName} Trial Ends Soon!";
            $data = [
                'user_name' => $user->name,
                'plan_name' => $planName,
                'trial_end' => date('Y-m-d', $subscription->trial_end),
                'subscription_id' => $subscription->id,
                'upgrade_url' => Yii::$app->homeUrl . '/subscription/plans',
            ];

            $mailHelper->sendEmail(
                $user->email,
                $subject,
                'subscription-trial-ending',
                $data
            );

            Yii::info("Trial ending reminder sent to user: {$user->id}");
        } catch (\Exception $e) {
            Yii::error("Error sending trial ending reminder: " . $e->getMessage());
        }
    }

    /**
     * Send subscription renewal confirmation
     */
    private function sendRenewalConfirmation($user, $subscription, $planName)
    {
        try {
            $mailHelper = new \app\components\MailHelper();

            $subject = "✅ Your {$planName} Subscription Has Been Renewed";
            $data = [
                'user_name' => $user->name,
                'plan_name' => $planName,
                'subscription_id' => $subscription->id,
                'next_billing_date' => date('Y-m-d', $subscription->current_period_end),
                'amount' => $subscription->items->data[0]->price->unit_amount / 100,
                'currency' => strtoupper($subscription->items->data[0]->price->currency),
            ];

            $mailHelper->sendEmail(
                $user->email,
                $subject,
                'subscription-renewed',
                $data
            );

            Yii::info("Renewal confirmation sent to user: {$user->id}");
        } catch (\Exception $e) {
            Yii::error("Error sending renewal confirmation: " . $e->getMessage());
        }
    }

    /**
     * Send subscription cancellation confirmation
     */
    private function sendCancellationConfirmation($user, $subscription, $planName)
    {
        try {
            $mailHelper = new \app\components\MailHelper();

            $subject = "❌ Your {$planName} Subscription Has Been Cancelled";
            $data = [
                'user_name' => $user->name,
                'plan_name' => $planName,
                'subscription_id' => $subscription->id,
                'canceled_at' => date('Y-m-d', $subscription->canceled_at),
                'access_until' => date('Y-m-d', $subscription->current_period_end),
                'reactivate_url' => Yii::$app->homeUrl . '/subscription/reactivate',
            ];

            $mailHelper->sendEmail(
                $user->email,
                $subject,
                'subscription-cancelled',
                $data
            );

            Yii::info("Cancellation confirmation sent to user: {$user->id}");
        } catch (\Exception $e) {
            Yii::error("Error sending cancellation confirmation: " . $e->getMessage());
        }
    }

    /**
     * Send payment failed notification
     */
    private function sendPaymentFailedNotification($user, $subscription, $planName, $invoice)
    {
        try {
            $mailHelper = new \app\components\MailHelper();

            $subject = "💳 Payment Failed - Action Required";
            $data = [
                'user_name' => $user->name,
                'plan_name' => $planName,
                'subscription_id' => $subscription->id,
                'invoice_id' => $invoice->id,
                'amount_due' => $invoice->amount_due / 100,
                'currency' => strtoupper($invoice->currency),
                'due_date' => date('Y-m-d', $invoice->due_date),
                'update_payment_url' => Yii::$app->homeUrl . '/subscription/update-payment',
            ];

            $mailHelper->sendEmail(
                $user->email,
                $subject,
                'subscription-payment-failed',
                $data
            );

            Yii::info("Payment failed notification sent to user: {$user->id}");
        } catch (\Exception $e) {
            Yii::error("Error sending payment failed notification: " . $e->getMessage());
        }
    }

    /**
     * Send subscription expiring reminder
     */
    private function sendExpiringReminder($user, $subscription, $planName, $daysUntilExpiry)
    {
        try {
            $mailHelper = new \app\components\MailHelper();

            $subject = "⏰ Your {$planName} Subscription Expires in {$daysUntilExpiry} Days";
            $data = [
                'user_name' => $user->name,
                'plan_name' => $planName,
                'subscription_id' => $subscription->id,
                'expiry_date' => date('Y-m-d', $subscription->current_period_end),
                'days_until_expiry' => $daysUntilExpiry,
                'renew_url' => Yii::$app->homeUrl . '/subscription/renew',
            ];

            $mailHelper->sendEmail(
                $user->email,
                $subject,
                'subscription-expiring',
                $data
            );

            Yii::info("Expiring reminder sent to user: {$user->id}");
        } catch (\Exception $e) {
            Yii::error("Error sending expiring reminder: " . $e->getMessage());
        }
    }

    /**
     * Send plan upgrade confirmation
     */
    private function sendPlanUpgradeConfirmation($user, $subscription, $planName, $oldPlanName)
    {
        try {
            $mailHelper = new \app\components\MailHelper();

            $subject = "🚀 Your Plan Has Been Upgraded to {$planName}!";
            $data = [
                'user_name' => $user->name,
                'old_plan_name' => $oldPlanName,
                'new_plan_name' => $planName,
                'subscription_id' => $subscription->id,
                'new_features' => $this->getPlanFeatures($planName),
                'billing_date' => date('Y-m-d', $subscription->current_period_end),
            ];

            $mailHelper->sendEmail(
                $user->email,
                $subject,
                'subscription-upgraded',
                $data
            );

            Yii::info("Plan upgrade confirmation sent to user: {$user->id}");
        } catch (\Exception $e) {
            Yii::error("Error sending plan upgrade confirmation: " . $e->getMessage());
        }
    }

    /**
     * Send plan downgrade confirmation
     */
    private function sendPlanDowngradeConfirmation($user, $subscription, $planName, $oldPlanName)
    {
        try {
            $mailHelper = new \app\components\MailHelper();

            $subject = "📉 Your Plan Has Been Changed to {$planName}";
            $data = [
                'user_name' => $user->name,
                'old_plan_name' => $oldPlanName,
                'new_plan_name' => $planName,
                'subscription_id' => $subscription->id,
                'effective_date' => date('Y-m-d', $subscription->current_period_end),
                'upgrade_url' => Yii::$app->homeUrl . '/subscription/plans',
            ];

            $mailHelper->sendEmail(
                $user->email,
                $subject,
                'subscription-downgraded',
                $data
            );

            Yii::info("Plan downgrade confirmation sent to user: {$user->id}");
        } catch (\Exception $e) {
            Yii::error("Error sending plan downgrade confirmation: " . $e->getMessage());
        }
    }

    /**
     * Notify admin about new subscription
     */
    private function notifyAdminNewSubscription($user, $subscription, $planName)
    {
        try {
            $mailHelper = new \app\components\MailHelper();

            $subject = "🆕 New Subscription: {$user->name} - {$planName}";
            $data = [
                'user_name' => $user->name,
                'user_email' => $user->email,
                'plan_name' => $planName,
                'subscription_id' => $subscription->id,
                'amount' => $subscription->items->data[0]->price->unit_amount / 100,
                'currency' => strtoupper($subscription->items->data[0]->price->currency),
                'created_at' => date('Y-m-d H:i:s', $subscription->created),
            ];

            $mailHelper->sendEmail(
                Yii::$app->params['admin_email'] ?? 'admin@example.com',
                $subject,
                'subscription-upgraded',
                $data
            );

            Yii::info("Admin notification sent for new subscription: {$subscription->id}");
        } catch (\Exception $e) {
            Yii::error("Error sending admin notification: " . $e->getMessage());
        }
    }

    // ========================================
    // HELPER METHODS
    // ========================================

    /**
     * Get user by Stripe customer ID
     */
    private function getUserByStripeCustomerId($customerId)
    {
        return User::findOne(['stripe_id' => $customerId]);
    }

    /**
     * Get user by email address
     */
    private function getUserByEmail($email)
    {
        return User::findOne(['email' => $email]);
    }

    /**
     * Get plan features for email templates
     */
    private function getPlanFeatures($planName)
    {
        $features = [
            'Basic' => ['Basic Analytics', 'Email Support', 'Up to 3 Users', 'Up to 10 Projects'],
            'Pro' => ['Advanced Analytics', 'API Access', 'Priority Support', 'Up to 10 Users', 'Up to 50 Projects', 'Day Parting', 'Targeting'],
            'Enterprise' => ['Custom Analytics', 'White Label', 'Custom Integrations', 'Unlimited Users', 'Unlimited Projects', 'SLA Guarantee', 'Dedicated Support']
        ];

        return $features[$planName] ?? [];
    }

    /**
     * Schedule trial ending reminder
     */
    private function scheduleTrialEndingReminder($user, $subscription, $reminderTime)
    {
        try {
            // This would typically integrate with a job queue system
            // For now, we'll just log it
            Yii::info("Trial ending reminder scheduled for user: {$user->id} at: " . date('Y-m-d H:i:s', $reminderTime));

            // In production, you would add this to a job queue:
            // JobQueue::add('sendTrialEndingReminder', [
            //     'user_id' => $user->id,
            //     'subscription_id' => $subscription->id,
            //     'execute_at' => $reminderTime
            // ]);

        } catch (\Exception $e) {
            Yii::error("Error scheduling trial ending reminder: " . $e->getMessage());
        }
    }

    /**
     * Initialize user features based on plan
     */
    private function initializeUserFeatures($user, $planName)
    {
        try {
            // Initialize user-specific features based on their plan
            // This could include setting up default settings, creating initial data, etc.

            Yii::info("Initializing features for user: {$user->id} with plan: {$planName}");

            // Example: Set up default user preferences
            // $this->setupDefaultPreferences($user, $planName);

            // Example: Create initial project structure
            // $this->createInitialProjects($user, $planName);

            // Example: Set up usage tracking
            // $this->initializeUsageTracking($user, $planName);

        } catch (\Exception $e) {
            Yii::error("Error initializing user features: " . $e->getMessage());
        }
    }

    /**
     * Test endpoint without authentication
     */
    public function actionTest()
    {
        // Debug: Log authentication bypass attempt
        Yii::info('=== TEST ENDPOINT CALLED ===');
        Yii::info('Request method: ' . Yii::$app->request->method);
        Yii::info('Request URL: ' . Yii::$app->request->url);
        Yii::info('User agent: ' . Yii::$app->request->userAgent);
        Yii::info('Headers: ' . json_encode(Yii::$app->request->headers->toArray()));
        Yii::info('Authentication bypassed: ' . (in_array($this->action->id, ['checkout-success', 'checkout-cancel', 'webhook', 'test', 'test-webhook', 'plans']) ? 'YES' : 'NO'));
        
        Yii::$app->response->format = Response::FORMAT_JSON;

        return [
            'status' => 'success',
            'message' => 'API is working!',
            'timestamp' => time(),
            'endpoint' => 'test',
            'auth_bypassed' => in_array($this->action->id, ['checkout-success', 'checkout-cancel', 'webhook', 'test', 'test-webhook', 'plans']),
            'debug_info' => [
                'request_method' => Yii::$app->request->method,
                'request_url' => Yii::$app->request->url,
                'user_agent' => Yii::$app->request->userAgent,
                'headers' => Yii::$app->request->headers->toArray(),
                'action_id' => $this->action->id,
                'controller_id' => $this->id
            ]
        ];
    }

    /**
     * Create Stripe subscription directly
     */
    private function createStripeSubscription($stripeCustomerId, $planId, $trialDays = 0)
    {
        try {
            $stripeService = new StripeService();

            // Create subscription directly in Stripe
            $subscriptionData = [
                'customer' => $stripeCustomerId,
                'items' => [
                    [
                        'price' => $planId,
                    ],
                ],
                'payment_behavior' => 'default_incomplete',
                'payment_settings' => [
                    'save_default_payment_method' => 'on_subscription',
                ],
                'expand' => ['latest_invoice.payment_intent'],
            ];

            if ($trialDays > 0) {
                $subscriptionData['trial_period_days'] = $trialDays;
            }

            $subscription = \Stripe\Subscription::create($subscriptionData);

            Yii::info("Created Stripe subscription: " . $subscription->id . " for customer: " . $stripeCustomerId);

            return $subscription;
        } catch (\Exception $e) {
            Yii::error("Error creating Stripe subscription: " . $e->getMessage());
            return false;
        }
    }

    /**
     * Get or create Stripe customer for the user
     */
    private function getOrCreateStripeCustomer($user, $planId)
    {
        try {
           
            // Check if user already has a stripe_id
            if ($user->stripe_id) {
                Yii::info("User already has Stripe customer ID: " . $user->stripe_id);
                return $user->stripe_id;
            }

            // Create new Stripe customer
            $stripeService = new StripeService();
            $stripeCustomer = $stripeService->createCustomer(
                $user->email,
                $user->name ?? 'User',
                [
                    'user_id' => (string)$user->id,
                    'plan_id' => $planId,
                    'db_name' => $user->db_name ?? 'main'
                ]
            );

            if ($stripeCustomer && $stripeCustomer->id) {
                // Save stripe_id to user table
                $user->stripe_id = $stripeCustomer->id;
                if ($user->save()) {
                    Yii::info("Created and saved Stripe customer ID: " . $stripeCustomer->id . " for user: " . $user->id);
                    return $stripeCustomer->id;
                } else {
                    Yii::error("Failed to save stripe_id to user table: " . json_encode($user->errors));
                    // Continue anyway, the customer was created in Stripe
                    return $stripeCustomer->id;
                }
            }

            return false;
        } catch (\Exception $e) {
            Yii::error("Error creating Stripe customer: " . $e->getMessage());
            return false;
        }
    }

    /**
     * Select a subscription plan and create checkout session
     */

    /**
     * Sync plans from Stripe to local database
     */
    private function syncPlansFromStripe()
    {
        try {
            // Get current user for validation
            $user = $this->getCurrentUser();
            
            if ($user) {
                // Check if there are any active subscriptions with plan_id in stripe_subscriptions table
                $dbHelper = new DbHelper();
                $db = $dbHelper->getDynamicDbConnection($user->db_name, $user);
                
                if ($db) {
                    // Ensure stripe_subscriptions table exists
                    $this->ensureStripeSubscriptionsTableExists($db);
                    
                    $activeSubscriptionsWithPlanId = (new \yii\db\Query())
                        ->from('stripe_subscriptions')
                        ->where(['status' => 'active'])
                        ->andWhere(['is not', 'plan_id', null])
                        ->andWhere(['!=', 'plan_id', ''])
                        ->all($db);

                    if (!empty($activeSubscriptionsWithPlanId)) {
                        Yii::info("Found " . count($activeSubscriptionsWithPlanId) . " active subscriptions with plan_id, skipping sync from Stripe");
                        return;
                    }
                    
                    Yii::info("No active subscriptions with plan_id found, proceeding with sync from Stripe");
                }
            }

            $stripeService = new StripeService();

            // Get all products from Stripe
            $stripeProducts = $stripeService->getAllProducts();

            if (!$stripeProducts || $stripeProducts->data === null || empty($stripeProducts->data)) {
                Yii::info("No products found in Stripe");
                return;
            }

            // Get all prices from Stripe
            $stripePrices = $stripeService->getAllPrices();

            if (!$stripePrices || $stripePrices->data === null || empty($stripePrices->data)) {
                Yii::info("No prices found in Stripe");
                return;
            }

            // Ensure subscription_plans table exists
            $this->ensureSubscriptionPlansTableExists();

            foreach ($stripeProducts->data as $product) {
                // Skip products that are not active
                if (!$product->active) {
                    continue;
                }

                // Find prices for this product
                $productPrices = array_filter($stripePrices->data, function ($price) use ($product) {
                    return $price->product === $product->id;
                });

                foreach ($productPrices as $price) {
                    // Check if plan already exists in local database
                    $existingPlan = SubscriptionPlan::find()
                        ->where(['stripe_price_id' => $price->id])
                        ->one();

                    if ($existingPlan) {
                        // Update existing plan
                        $this->updateExistingPlan($existingPlan, $product, $price);
                    } else {
                        // Create new plan
                        $this->createNewPlan($product, $price);
                    }
                }
            }

            Yii::info("Successfully synced plans from Stripe");
        } catch (\Exception $e) {
            Yii::error("Error syncing plans from Stripe: " . $e->getMessage());
        }
    }

    /**
     * Ensure subscription_plans table exists
     */
    private function ensureSubscriptionPlansTableExists()
    {
        try {
            $db = Yii::$app->db;
            $tableExists = $db->createCommand("SHOW TABLES LIKE 'subscription_plans'")->queryScalar();

            if (!$tableExists) {
                // Create the table
                $db->createCommand("
                    CREATE TABLE `subscription_plans` (
                        `id` int(11) NOT NULL AUTO_INCREMENT,
                        `name` varchar(100) NOT NULL COMMENT 'Plan name',
                        `stripe_price_id` varchar(100) NOT NULL UNIQUE COMMENT 'Stripe Price ID',
                        `stripe_product_id` varchar(100) NOT NULL COMMENT 'Stripe Product ID',
                        `description` text COMMENT 'Plan description',
                        `price_monthly` decimal(10,2) DEFAULT 0 COMMENT 'Monthly price',
                        `price_yearly` decimal(10,2) DEFAULT 0 COMMENT 'Yearly price',
                        `currency` varchar(3) DEFAULT 'USD' COMMENT 'Currency code',
                        `billing_interval` enum('month','year') DEFAULT 'month' COMMENT 'Billing interval',
                        `trial_period_days` int(11) DEFAULT 0 COMMENT 'Free trial days',
                        `features` json COMMENT 'Plan features and limits',
                        `is_active` tinyint(1) DEFAULT 1 COMMENT 'Plan is active',
                        `sort_order` int(11) DEFAULT 0 COMMENT 'Display order',
                        `created_at` int(11) NOT NULL,
                        `updated_at` int(11) NOT NULL,
                        PRIMARY KEY (`id`),
                        UNIQUE KEY `idx_stripe_price_id` (`stripe_price_id`)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8 COMMENT='Subscription plans'
                ")->execute();

                Yii::info("Created subscription_plans table");
            }
        } catch (\Exception $e) {
            Yii::error("Error ensuring subscription_plans table exists: " . $e->getMessage());
        }
    }

    /**
     * Ensure stripe_subscriptions table exists in user's database
     */
    private function ensureStripeSubscriptionsTableExists($db)
    {
        try {
            $tableExists = $db->createCommand("SHOW TABLES LIKE 'stripe_subscriptions'")->queryScalar();

            if (!$tableExists) {
                // Create the table
                $db->createCommand("
                    CREATE TABLE `stripe_subscriptions` (
                        `id` int(11) NOT NULL AUTO_INCREMENT,
                        `user_id` int(11) NOT NULL COMMENT 'User ID',
                        `stripe_subscription_id` varchar(100) NOT NULL UNIQUE COMMENT 'Stripe Subscription ID',
                        `stripe_customer_id` varchar(100) NOT NULL COMMENT 'Stripe Customer ID',
                        `stripe_price_id` varchar(100) NOT NULL COMMENT 'Stripe Price ID',
                        `stripe_product_id` varchar(100) NOT NULL COMMENT 'Stripe Product ID',
                        `plan_name` varchar(100) NOT NULL COMMENT 'Plan name',
                        `plan_id` varchar(100) DEFAULT NULL COMMENT 'Plan ID',
                        `billing_interval` enum('month','year') DEFAULT 'month' COMMENT 'Billing interval',
                        `amount` decimal(10,2) DEFAULT 0 COMMENT 'Subscription amount',
                        `currency` varchar(3) DEFAULT 'USD' COMMENT 'Currency code',
                        `status` enum('active','canceled','past_due','unpaid','incomplete','incomplete_expired','trialing') DEFAULT 'active' COMMENT 'Subscription status',
                        `current_period_start` int(11) DEFAULT NULL COMMENT 'Current period start timestamp',
                        `current_period_end` int(11) DEFAULT NULL COMMENT 'Current period end timestamp',
                        `trial_start` int(11) DEFAULT NULL COMMENT 'Trial start timestamp',
                        `trial_end` int(11) DEFAULT NULL COMMENT 'Trial end timestamp',
                        `canceled_at` int(11) DEFAULT NULL COMMENT 'Canceled timestamp',
                        `ended_at` int(11) DEFAULT NULL COMMENT 'Ended timestamp',
                        `cancel_at_period_end` tinyint(1) DEFAULT 0 COMMENT 'Cancel at period end',
                        `metadata` json DEFAULT NULL COMMENT 'Stripe metadata',
                        `created_at` int(11) NOT NULL,
                        `updated_at` int(11) NOT NULL,
                        PRIMARY KEY (`id`),
                        UNIQUE KEY `idx_stripe_subscription_id` (`stripe_subscription_id`),
                        KEY `idx_user_id` (`user_id`),
                        KEY `idx_stripe_customer_id` (`stripe_customer_id`),
                        KEY `idx_status` (`status`)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8 COMMENT='Stripe subscriptions'
                ")->execute();

                Yii::info("Created stripe_subscriptions table in user database");
            }
        } catch (\Exception $e) {
            Yii::error("Error ensuring stripe_subscriptions table exists: " . $e->getMessage());
        }
    }

    /**
     * Handle successful Stripe checkout completion
     * This is called when user returns from Stripe checkout
     */
    public function actionCheckoutSuccess()
    {
        // Debug: Log authentication bypass attempt
        Yii::info('=== CHECKOUT SUCCESS ENDPOINT CALLED ===');
        Yii::info('Request method: ' . Yii::$app->request->method);
        Yii::info('Request URL: ' . Yii::$app->request->url);
        Yii::info('User agent: ' . Yii::$app->request->userAgent);
        Yii::info('Headers: ' . json_encode(Yii::$app->request->headers->toArray()));
        
        Yii::$app->response->format = Response::FORMAT_JSON;
        
        
        try {
            // Log that this endpoint was called (for debugging)
            Yii::info('Checkout success endpoint called');
            
            $request = Yii::$app->request;
        //     echo "<pre>";
        //     print_r($request);
        // exit;
            
            // if (!$sessionId) {
            //     return ApiResponse::getJson(
            //         ApiResponse::BAD_REQUEST_CODE,
            //         false,
            //         'Session ID is required',
            //         []
            //     );
            // }

            // Note: This endpoint is called by Stripe, so we don't require user authentication
            // Since this is called from webhook context, we return a simple success message
            // The actual webhook processing happens in the webhook handler
            
            return ApiResponse::getJson(
                ApiResponse::SUCCESS_CODE,
                true,
                'Checkout success endpoint reached. Webhook processing will handle subscription creation.',
                [
                    'message' => 'This endpoint is called by Stripe webhooks',
                    'webhook_processed' => true,
                    'timestamp' => time()
                ]
            );

        } catch (\Exception $e) {
            Yii::error('Error in checkout success: ' . $e->getMessage());
            return ApiResponse::getJson(
                ApiResponse::ERROR_CODE,
                false,
                'Error processing checkout success',
                []
            );
        }
    }

    /**
     * Handle cancelled Stripe checkout
     * This is called when user cancels Stripe checkout
     */
    public function actionCheckoutCancel()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;
        
        try {
            $request = Yii::$app->request;
            // $sessionId = $request->get('session_id');
            
            // return ApiResponse::getJson(
            //     ApiResponse::SUCCESS_CODE,
            //     true,
            //     'Checkout was cancelled. You can try again anytime.',
            //     [
            //         'session_id' => $sessionId,
            //         'message' => 'Checkout cancelled by user'
            //     ]
            // );
            return ApiResponse::getJson(
                ApiResponse::SUCCESS_CODE,
                true,
                'Checkout Cancel endpoint reached. Webhook processing will handle subscription creation.',
                [
                    'message' => 'This endpoint is called by Stripe webhooks',
                    'webhook_processed' => true,
                    'timestamp' => time()
                ]
            );

        } catch (\Exception $e) {
            Yii::error('Error in checkout cancel: ' . $e->getMessage());
            return ApiResponse::getJson(
                ApiResponse::ERROR_CODE,
                false,
                'Error processing checkout cancellation',
                []
            );
        }
    }

    /**
     * Create billing portal session for customer
     */
    public function actionBillingPortal()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;

        try {
            // Get current user
            $user = $this->getCurrentUser();
            if (!$user) {
                return ApiResponse::getJson(ApiResponse::UNAUTHORIZED_CODE, false, 'User not authenticated');
            }

            // Check if user has a Stripe customer ID
            if (!$user->stripe_id) {
                return ApiResponse::getJson(
                    ApiResponse::BAD_REQUEST_CODE,
                    false,
                    'No Stripe customer found. Please select a plan first using the select-plan endpoint.',
                    ['next_step' => 'select-plan']
                );
            }

            // Create billing portal session
            $stripeService = new StripeService();
            $returnUrl = Yii::$app->request->post('return_url', Yii::$app->params['stripe']['billing_portal']['return_url'] ?? 'http://localhost:8080/settings');

            $billingSession = $stripeService->createBillingPortalSession(
                $user->stripe_id,
                $returnUrl
            );

            Yii::info("Billing portal session created for user: " . $user->id);

            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Billing portal session created successfully', [
                'url' => $billingSession->url
            ]);
        } catch (\Exception $e) {
            Yii::error("Failed to create billing portal session: " . $e->getMessage());
            return ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Failed to create billing portal session', [], [], $e);
        }
    }

    /**
     * Add plan_id with inactive status
     * API: /api/v1/subscription/add-plan
     * Method: POST
     * 
     * @return array
     */
    public function actionAddPlan()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;

        try {
            // Get current user
            $user = $this->getCurrentUser();
            if (!$user) {
                return ApiResponse::getJson(ApiResponse::UNAUTHORIZED_CODE, false, 'User not authenticated', []);
            }

            // Get request data
            $request = Yii::$app->request;
            $planId = $request->post('plan_id');

            // Validate required parameters
            if (empty($planId)) {
                return ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'plan_id is required', []);
            }

            Yii::info("Adding plan_id with inactive status - User: {$user->id}, Plan ID: {$planId}");

            // Ensure stripe_id column exists in users table
            $this->ensureStripeIdColumnExists($user);

            // Get user's database connection
            $dbHelper = new DbHelper();
            $db = $dbHelper->getDynamicDbConnection($user->db_name, $user);

            if (!$db) {
                Yii::info("Failed to get database connection for user: {$user->id}");
                return ApiResponse::getJson(ApiResponse::INTERNAL_SERVER_ERROR_CODE, false, 'Database connection failed', []);
            }

            // Ensure stripe_subscriptions table exists
            $this->ensureStripeSubscriptionsTableExists($db);

            // Create new subscription record with plan_id and inactive status, rest null
            $insertData = [
                'user_id' => $user->id,
                'stripe_subscription_id' => null,
                'stripe_customer_id' => null,
                'stripe_price_id' => null,
                'stripe_product_id' => null,
                'plan_name' => null,
                'plan_id' => $planId,
                'billing_interval' => null,
                'amount' => null,
                'currency' => null,
                'status' => 'inactive',
                'current_period_start' => null,
                'current_period_end' => null,
                'trial_start' => null,
                'trial_end' => null,
                'canceled_at' => null,
                'ended_at' => null,
                'cancel_at_period_end' => null,
                'metadata' => null,
                'created_at' => time(),
                'updated_at' => time(),
            ];

            $insertResult = $db->createCommand()
                ->insert('stripe_subscriptions', $insertData)
                ->execute();

            if ($insertResult > 0) {
                Yii::info("Successfully added plan_id with inactive status: {$planId}");
                
                // Get the inserted record
                $insertedId = $db->getLastInsertID();
                $newSubscription = (new \yii\db\Query())
                    ->from('stripe_subscriptions')
                    ->where(['id' => $insertedId])
                    ->one($db);

                return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Plan ID added successfully with inactive status', [
                    'plan_id' => $planId,
                    'status' => 'inactive',
                    'record_id' => $insertedId,
                    'subscription' => $newSubscription
                ]);
            } else {
                Yii::info("Failed to insert plan_id: {$planId}");
                return ApiResponse::getJson(ApiResponse::INTERNAL_SERVER_ERROR_CODE, false, 'Failed to insert plan_id', [
                    'plan_id' => $planId
                ]);
            }

        } catch (\Exception $e) {
            Yii::info("Error adding plan_id: " . $e->getMessage());
            return ApiResponse::getJson(ApiResponse::INTERNAL_SERVER_ERROR_CODE, false, 'Error adding plan_id: ' . $e->getMessage(), [
                'error_details' => $e->getTraceAsString()
            ]);
        }
    }

    /**
     * Check if plan_id exists in stripe_subscriptions table
     * API: /api/v1/subscription/check-plan-id
     * Method: GET
     * 
     * @return array
     */
    public function actionCheckPlanId()
    {
        Yii::$app->response->format = Response::FORMAT_JSON;

        try {
            // Get current user
            $user = $this->getCurrentUser();
            if (!$user) {
                return ApiResponse::getJson(ApiResponse::UNAUTHORIZED_CODE, false, 'User not authenticated', []);
            }

            // Get request parameters
            $request = Yii::$app->request;
            $stripeSubscriptionId = $request->get('stripe_subscription_id');
            $planId = $request->get('plan_id');

            // Validate required parameters
            if (empty($stripeSubscriptionId)) {
                return ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'stripe_subscription_id is required', []);
            }

            Yii::info("Checking plan_id in stripe_subscriptions - User: {$user->id}, Subscription: {$stripeSubscriptionId}");

            // Ensure stripe_id column exists in users table
            $this->ensureStripeIdColumnExists($user);

            // Get user's database connection
            $dbHelper = new DbHelper();
            $db = $dbHelper->getDynamicDbConnection($user->db_name, $user);

            if (!$db) {
                Yii::info("Failed to get database connection for user: {$user->id}");
                return ApiResponse::getJson(ApiResponse::INTERNAL_SERVER_ERROR_CODE, false, 'Database connection failed', []);
            }

            // Ensure stripe_subscriptions table exists
            $this->ensureStripeSubscriptionsTableExists($db);

            // Check if plan_id exists in subscription_plans table (if plan_id is provided)
            if (!empty($planId)) {
                $planExists = (new \yii\db\Query())
                    ->from('subscription_plans')
                    ->where(['stripe_price_id' => $planId])
                    ->exists();

                if (!$planExists) {
                    Yii::info("Plan ID does not exist in subscription_plans table: {$planId}");
                    return ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, 'Plan ID does not exist in subscription_plans table', [
                        'plan_id' => $planId
                    ]);
                }
            }

            // Check if subscription exists
            $subscription = (new \yii\db\Query())
                ->from('stripe_subscriptions')
                ->where(['stripe_subscription_id' => $stripeSubscriptionId])
                ->one($db);

            if (!$subscription) {
                Yii::info("Subscription not found: {$stripeSubscriptionId}");
                return ApiResponse::getJson(ApiResponse::NOT_FOUND_CODE, false, 'Subscription not found', [
                    'stripe_subscription_id' => $stripeSubscriptionId
                ]);
            }

            $hasPlanId = !empty($subscription['plan_id']);
            $currentPlanId = $subscription['plan_id'] ?? null;

            // If specific plan_id is provided, check if it matches
            $planIdMatches = false;
            if (!empty($planId)) {
                $planIdMatches = ($currentPlanId === $planId);
            }

            Yii::info("Plan ID check completed - Has Plan ID: " . ($hasPlanId ? 'Yes' : 'No') . 
                      ($currentPlanId ? " (Current: {$currentPlanId})" : '') . 
                      ($planId ? " (Requested: {$planId}, Matches: " . ($planIdMatches ? 'Yes' : 'No') . ')' : ''));

            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Plan ID check completed', [
                'stripe_subscription_id' => $stripeSubscriptionId,
                'has_plan_id' => $hasPlanId,
                'current_plan_id' => $currentPlanId,
                'plan_id_matches' => $planIdMatches,
                'subscription' => $subscription
            ]);

        } catch (\Exception $e) {
            Yii::info("Error checking plan_id: " . $e->getMessage());
            return ApiResponse::getJson(ApiResponse::INTERNAL_SERVER_ERROR_CODE, false, 'Error checking plan_id: ' . $e->getMessage(), [
                'error_details' => $e->getTraceAsString()
            ]);
        }
    }
}
