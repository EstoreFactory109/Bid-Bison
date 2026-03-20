<?php

namespace app\components;

use Stripe\Stripe;
use Stripe\Customer;
use Stripe\Subscription;
use Stripe\Checkout\Session;
use Stripe\BillingPortal\Session as BillingPortalSession;
use Stripe\Exception\ApiErrorException;
use Yii;

/**
 * Dev Stripe Service for handling subscription operations with test credentials
 */
class DevStripeService
{
    private $secretKey;
    private $publishableKey;
    private $webhookSecret;

    public function __construct()
    {
        // Force use of test credentials for dev environment
        $this->secretKey = Yii::$app->params['stripe']['test']['secret_key'] ?? null;
        $this->publishableKey = Yii::$app->params['stripe']['test']['publishable_key'] ?? null;
        $this->webhookSecret = Yii::$app->params['stripe']['test']['webhook_secret'] ?? null;

        if ($this->secretKey) {
            Stripe::setApiKey($this->secretKey);
        }
    }

    /**
     * Create a Stripe customer
     */
    public function createCustomer($email, $name = null, $metadata = [])
    {
        try {
            $customerData = [
                'email' => $email,
                'metadata' => $metadata
            ];

            if ($name) {
                $customerData['name'] = $name;
            }

            return Customer::create($customerData);
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe customer creation failed: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Create a checkout session for subscription
     */
    public function createCheckoutSession($customerId, $priceId, $successUrl, $cancelUrl, $trialDays = 0)
    {
        try {
            $sessionData = [
                'customer' => $customerId,
                'payment_method_types' => ['card'],
                'line_items' => [
                    [
                        'price' => $priceId,
                        'quantity' => 1,
                    ],
                ],
                'mode' => 'subscription',
                'success_url' => $successUrl,
                'cancel_url' => $cancelUrl,
                'allow_promotion_codes' => true,
            ];

            if ($trialDays > 0) {
                $sessionData['subscription_data'] = [
                    'trial_period_days' => $trialDays
                ];
            }

            return Session::create($sessionData);
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe checkout session creation failed: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Create a billing portal session
     */
    public function createBillingPortalSession($customerId, $returnUrl)
    {
        try {
            return BillingPortalSession::create([
                'customer' => $customerId,
                'return_url' => $returnUrl,
            ]);
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe billing portal session creation failed: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Get a specific subscription by ID
     */
    public function getSubscription($subscriptionId)
    {
        try {
            return Subscription::retrieve($subscriptionId);
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe subscription retrieval failed: ' . $e->getMessage());
            return null;
        }
    }

    /**
     * Cancel a subscription
     */
    public function cancelSubscription($subscriptionId, $atPeriodEnd = true)
    {
        try {
            Yii::info("DevStripeService: Retrieving subscription with ID: " . $subscriptionId);
            $subscription = Subscription::retrieve($subscriptionId);
            Yii::info("DevStripeService: Retrieved subscription with ID: " . $subscription->id);

            if ($atPeriodEnd) {
                // For canceling at period end, we need to set the flag
                Yii::info("DevStripeService: Setting cancel_at_period_end = true for subscription: " . $subscription->id);
                $subscription->cancel_at_period_end = true;
                $result = $subscription->save();
                Yii::info("DevStripeService: Save completed, returning subscription with ID: " . $result->id);
                return $result;
            } else {
                // For immediate cancellation
                Yii::info("DevStripeService: Canceling subscription immediately: " . $subscription->id);
                $result = $subscription->cancel();
                Yii::info("DevStripeService: Cancel completed, returning subscription with ID: " . $result->id);
                return $result;
            }
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe subscription cancellation failed: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Update subscription quantity
     */
    public function updateSubscriptionQuantity($subscriptionId, $quantity)
    {
        try {
            $subscription = Subscription::retrieve($subscriptionId);
            $subscription->quantity = $quantity;
            return $subscription->save();
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe subscription quantity update failed: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Update subscription plan and other properties
     */
    public function updateSubscription($subscriptionId, $updateData)
    {
        try {
            $subscription = Subscription::retrieve($subscriptionId);

            // Update subscription with provided data
            foreach ($updateData as $key => $value) {
                if ($key === 'items') {
                    // Handle items update specially
                    $subscription->items = $value;
                } else {
                    $subscription->$key = $value;
                }
            }

            return $subscription->save();
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe subscription update failed: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Reactivate a cancelled subscription
     */
    public function reactivateSubscription($subscriptionId)
    {
        try {
            $subscription = Subscription::retrieve($subscriptionId);

            // Reactivate by removing the cancel_at_period_end flag
            $updatedSubscription = Subscription::update($subscriptionId, [
                'cancel_at_period_end' => false,
            ]);

            return $updatedSubscription;
        } catch (ApiErrorException $e) {
            Yii::error("Dev failed to reactivate subscription: " . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Get all subscriptions for a customer
     */
    public function getCustomerSubscriptions($customerId)
    {
        try {
            return Subscription::all([
                'customer' => $customerId,
                'limit' => 100,
                'status' => 'all'
            ]);
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe customer subscriptions retrieval failed: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Retrieve a Stripe customer by ID
     */
    public function getCustomer($customerId)
    {
        try {
            return Customer::retrieve($customerId);
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe customer retrieval failed: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Retrieve a Stripe price by ID
     */
    public function getPrice($priceId)
    {
        try {
            return \Stripe\Price::retrieve($priceId);
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe price retrieval failed: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Retrieve a Stripe product by ID
     */
    public function getProduct($productId)
    {
        try {
            return \Stripe\Product::retrieve($productId);
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe product retrieval failed: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Get all products from Stripe
     */
    public function getAllProducts()
    {
        try {
            return \Stripe\Product::all([
                'limit' => 100,
                'active' => true
            ]);
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe products retrieval failed: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Get all prices from Stripe
     */
    public function getAllPrices()
    {
        try {
            return \Stripe\Price::all([
                'limit' => 100,
                'active' => true
            ]);
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe prices retrieval failed: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Get upcoming invoice for subscription
     */
    public function getUpcomingInvoice($subscriptionId, $couponId = null)
    {
        try {
            $params = [
                'subscription' => $subscriptionId,
            ];

            if ($couponId) {
                $params['coupon'] = $couponId;
            }

            $invoice = \Stripe\Invoice::upcoming($params);

            return $invoice;
        } catch (ApiErrorException $e) {
            Yii::error("Dev failed to get upcoming invoice: " . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Get subscription with expanded data
     */
    public function getSubscriptionWithDetails($subscriptionId)
    {
        try {
            $subscription = Subscription::retrieve([
                'id' => $subscriptionId,
                'expand' => ['customer', 'latest_invoice', 'items.data.price.product'],
            ]);

            return $subscription;
        } catch (ApiErrorException $e) {
            Yii::error("Dev failed to get subscription details: " . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Verify webhook signature
     */
    public function verifyWebhookSignature($payload, $signature)
    {
        try {
            return \Stripe\Webhook::constructEvent(
                $payload,
                $signature,
                $this->webhookSecret
            );
        } catch (\Exception $e) {
            Yii::error('Dev webhook signature verification failed: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Get publishable key
     */
    public function getPublishableKey()
    {
        return $this->publishableKey;
    }

    /**
     * Get webhook secret
     */
    public function getWebhookSecret()
    {
        return $this->webhookSecret;
    }

    /**
     * Upgrade or downgrade subscription to a new plan
     */
    public function changeSubscriptionPlan($subscriptionId, $newPriceId, $prorationBehavior = 'create_prorations')
    {
        try {
            $subscription = Subscription::retrieve($subscriptionId);

            // Get the current subscription item
            $subscriptionItem = $subscription->items->data[0];

            // Update the subscription with the new price
            $updatedSubscription = Subscription::update($subscriptionId, [
                'items' => [
                    [
                        'id' => $subscriptionItem->id,
                        'price' => $newPriceId,
                    ],
                ],
                'proration_behavior' => $prorationBehavior,
            ]);

            return $updatedSubscription;
        } catch (ApiErrorException $e) {
            Yii::error("Dev failed to change subscription plan: " . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Retrieve a Stripe checkout session by ID
     */
    public function getCheckoutSession($sessionId)
    {
        try {
            return \Stripe\Checkout\Session::retrieve($sessionId);
        } catch (ApiErrorException $e) {
            Yii::error('Dev Stripe checkout session retrieval failed: ' . $e->getMessage());
            throw $e;
        }
    }
}
